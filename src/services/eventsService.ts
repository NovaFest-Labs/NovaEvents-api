import { Address, xdr } from "@stellar/stellar-sdk";
import { simulateContractCall } from "../lib/stellar";
import { getDb } from "../lib/db";
import { getEventImageUrl } from "../lib/imageStore";
import { isValidStellarAddress } from "../lib/validation";

export class InvalidSponsorAddressError extends Error {
  status = 400;
  constructor(public readonly sponsorAddress: string) {
    super(`"${sponsorAddress}" is not a valid Stellar address`);
    this.name = "InvalidSponsorAddressError";
  }
}

export class EventNotFoundError extends Error {
  constructor(public readonly eventId: number) {
    super(`event ${eventId} not found`);
    this.name = "EventNotFoundError";
  }
}

export class EventsUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      `failed to fetch events: ${cause instanceof Error ? cause.message : String(cause)}`
    );
    this.name = "EventsUnavailableError";
  }
}

export class TicketNotFoundError extends Error {
  constructor(public readonly eventId: number, public readonly ticketId: number) {
    super(`ticket ${ticketId} not found for event ${eventId}`);
    this.name = "TicketNotFoundError";
  }
}

export class TierNotFoundError extends Error {
  status = 404;
  constructor(public readonly eventId: number, public readonly tierIndex: number) {
    super(`tier ${tierIndex} not found for event ${eventId}`);
    this.name = "TierNotFoundError";
  }
}

/** Merges in the event's stored cover image URL, omitting the field when none has been uploaded. */
function withImageUrl(event: unknown, eventId: number): unknown {
  const imageUrl = getEventImageUrl(eventId);
  if (!imageUrl) return event;
  return { ...(event as object), image_url: imageUrl };
}

export async function getEventById(eventId: number): Promise<unknown> {
  try {
    const event = await simulateContractCall("get_event", xdr.ScVal.scvU32(eventId));
    return withImageUrl(event, eventId);
  } catch (err) {
    if (err instanceof Error && err.message.includes("event not found")) {
      throw new EventNotFoundError(eventId);
    }
    throw err;
  }
}

export async function getEventOrganizerById(eventId: number): Promise<{ event_id: number; organizer: unknown }> {
  try {
    const event = await simulateContractCall("get_event", xdr.ScVal.scvU32(eventId));
    const eventObj = event as Record<string, unknown>;
    return {
      event_id: eventId,
      organizer: eventObj.organizer,
    };
  } catch (err) {
    if (err instanceof Error && err.message.includes("event not found")) {
      throw new EventNotFoundError(eventId);
    }
    throw err;
  }
}

export async function getEventStatusById(
  eventId: number
): Promise<{ event_id: number; status: unknown }> {
  const event = (await getEventById(eventId)) as Record<string, unknown>;
  return {
    event_id: eventId,
    status: event.status,
  };
}

export async function getTiersByEventId(eventId: number): Promise<unknown> {
  try {
    return await simulateContractCall("get_tiers", xdr.ScVal.scvU32(eventId));
  } catch (err) {
    if (err instanceof Error && err.message.includes("event not found")) {
      throw new EventNotFoundError(eventId);
    }
    throw err;
  }
}

export async function getTicketById(eventId: number, ticketId: number): Promise<unknown> {
  try {
    return await simulateContractCall(
      "get_ticket",
      xdr.ScVal.scvU32(eventId),
      xdr.ScVal.scvU32(ticketId)
    );
  } catch (err) {
    if (err instanceof Error && err.message.includes("ticket not found")) {
      throw new TicketNotFoundError(eventId, ticketId);
    }
    throw err;
  }
}

/** Returns the contract's audited financial summary for an event. */
export async function getEventSummaryById(eventId: number): Promise<unknown> {
  try {
    return await simulateContractCall("get_event_summary", xdr.ScVal.scvU32(eventId));
  } catch (err) {
    if (err instanceof Error && err.message.includes("event not found")) {
      throw new EventNotFoundError(eventId);
    }
    throw err;
  }
}

interface IndexedEventRow {
  id: number;
  payload: string;
  updated_at: number;
}

/**
 * Reads events from the local SQLite index (events_index), optionally
 * filtering by organizer and/or status via SQL WHERE clauses (issue #91).
 * Returns the matching events plus the newest updated_at seen across *all*
 * rows (not just the filtered ones) so the caller can check staleness.
 */
export function getIndexedEvents(filters?: {
  organizer?: string;
  status?: string;
}): {
  events: Array<Record<string, unknown>>;
  newestUpdatedAt: number | null;
} {
  const db = getDb();

  // The staleness check always uses the global max updated_at, not just the
  // filtered subset, to avoid a false "fresh" result when filters happen to
  // return only recently-indexed rows while the broader table is stale.
  const newestRow = db
    .prepare("SELECT MAX(updated_at) AS ts FROM events_index")
    .get() as { ts: number | null };
  const newestUpdatedAt = newestRow?.ts ?? null;

  // Build the filtered query
  const conditions: string[] = [];
  const params: (string | null)[] = [];

  if (filters?.organizer !== undefined) {
    conditions.push("organizer = ?");
    params.push(filters.organizer);
  }
  if (filters?.status !== undefined) {
    conditions.push("status = ?");
    params.push(filters.status);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT id, payload, updated_at FROM events_index ${where} ORDER BY id ASC`)
    .all(...params) as IndexedEventRow[];

  const events = rows.map((row) => {
    const parsed = JSON.parse(row.payload) as Record<string, unknown>;
    return withImageUrl({ ...parsed, updated_at: row.updated_at }, row.id) as Record<
      string,
      unknown
    >;
  });

  return { events, newestUpdatedAt };
}

export async function getAllEvents(): Promise<Array<Record<string, unknown>>> {
  try {
    const count = (await simulateContractCall("event_count")) as number;
    const events = await Promise.all(
      Array.from({ length: count }, async (_, id) => {
        const [event, tiers] = await Promise.all([
          simulateContractCall("get_event", xdr.ScVal.scvU32(id)),
          simulateContractCall("get_tiers", xdr.ScVal.scvU32(id)),
        ]);
        const merged = { id, ...(event as object), tiers };
        return withImageUrl(merged, id) as Record<string, unknown>;
      })
    );
    return events;
  } catch (err) {
    throw new EventsUnavailableError(err);
  }
}

interface Sponsorship {
  sponsor: unknown;
  amount: bigint;
}

export async function getSponsorshipsByEventId(eventId: number): Promise<Sponsorship[]> {
  // get_sponsorships never errors for a nonexistent event (the contract returns an
  // empty list), so existence has to be checked separately via get_event.
  await getEventById(eventId);

  const sponsorships = (await simulateContractCall(
    "get_sponsorships",
    xdr.ScVal.scvU32(eventId)
  )) as Sponsorship[];

  return [...sponsorships].sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0));
}

interface Payout {
  recipient: unknown;
  amount: bigint;
}

export async function getPayoutsByEventId(eventId: number): Promise<Payout[]> {
  // get_payouts never errors for a nonexistent event (the contract returns an
  // empty list), so existence has to be checked separately via get_event.
  await getEventById(eventId);

  return (await simulateContractCall(
    "get_payouts",
    xdr.ScVal.scvU32(eventId)
  )) as Payout[];
}

interface TicketTier {
  tickets_sold: number;
}

/** Returns the total number of tickets sold across all tiers of an event. */
export async function getTicketCountByEventId(
  eventId: number
): Promise<{ event_id: number; ticket_count: number }> {
  const tiers = (await getTiersByEventId(eventId)) as TicketTier[];
  const ticket_count = tiers.reduce((sum, tier) => sum + tier.tickets_sold, 0);
  return { event_id: eventId, ticket_count };
}

/** Returns a sponsor's share of an event's total sponsorship, in basis points. */
export async function getSponsorShare(
  eventId: number,
  sponsorAddress: string
): Promise<number> {
  if (!isValidStellarAddress(sponsorAddress)) {
    throw new InvalidSponsorAddressError(sponsorAddress);
  }

  await getEventById(eventId);

  return (await simulateContractCall(
    "get_sponsor_share",
    xdr.ScVal.scvU32(eventId),
    Address.fromString(sponsorAddress).toScVal()
  )) as number;
}

/** Returns event IDs for an organizer filtered by status. */
export async function getOrganizerEventsByStatus(
  organizer: string,
  status: string
): Promise<number[]> {
  return (await simulateContractCall(
    "get_organizer_events_by_status",
    Address.fromString(organizer).toScVal(),
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(status)])
  )) as number[];
}

/**
 * Returns every event ID an organizer owns across all statuses (issue #143).
 *
 * The contract only exposes get_organizer_events_by_status, so an unfiltered
 * listing fans out to one call per status and merges (and dedupes) the
 * results, mirroring how the main events list treats status as optional.
 */
export async function getOrganizerEvents(
  organizer: string
): Promise<number[]> {
  const perStatus = await Promise.all(
    (["Active", "Ended", "Cancelled"] as const).map((status) =>
      getOrganizerEventsByStatus(organizer, status)
    )
  );
  return [...new Set(perStatus.flat())].sort((a, b) => a - b);
}
/** Returns remaining ticket availability for a specific event tier. */
export async function getTierAvailability(eventId: number, tierIndex: number): Promise<number> {
  await getEventById(eventId);
  try {
    return (await simulateContractCall("get_tier_availability", xdr.ScVal.scvU32(eventId), xdr.ScVal.scvU32(tierIndex))) as number;
  } catch (err) {
    if (err instanceof Error && /InvalidTier|TiersNotFound/.test(err.message)) throw new TierNotFoundError(eventId, tierIndex);
    throw err;
  }
}


