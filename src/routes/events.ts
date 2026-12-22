import { Router, Request, Response, NextFunction } from "express";
import { validateEventId } from "../middleware/validateEventId";
import { eventsListLimiter, notifyLimiter } from "../middleware/rateLimiter";
import { uploadImage, formatUploadImageError } from "../middleware/uploadImage";
import { verifyOrganizer } from "../middleware/verifyOrganizer";
import { verifyTicketOwner } from "../middleware/verifyTicketOwner";
import { isValidStellarAddress, isValidEmail, isValidU32Id } from "../lib/validation";
import {
  getEventById,
  getEventOrganizerById,
  getEventStatusById,
  getTiersByEventId,
  getTicketCountByEventId,
  getTicketById,
  getSponsorshipsByEventId,
  getPayoutsByEventId,
  getSponsorShare,
  getOrganizerEventsByStatus,
  getOrganizerEvents,
  getTierAvailability,
  getEventSummaryById,
  getAllEvents,
  getIndexedEvents,
  EventsUnavailableError,
} from "../services/eventsService";
import {
  uploadEventImage,
  ImageValidationError,
} from "../services/imageService";
import { sendTicketPurchaseConfirmation } from "../services/notificationService";
import { logger } from "../lib/logger";
import { withIdempotencyKey } from "../lib/idempotency";
import {
  registerWebhook,
  WebhookUrlValidationError,
  getWebhook,
  deleteWebhook,
  deliverWebhook,
} from "../services/webhookService";

const router = Router();

/** Mirrors the contract's EventStatus enum (src/lib.rs). */
const VALID_EVENT_STATUSES = ["Active", "Ended", "Cancelled"] as const;

/**
 * Index entries older than this threshold are considered stale and cause the
 * handler to fall back to live RPC rather than serve stale cached data.
 * Defaults to 3× INDEX_SYNC_INTERVAL_MS (i.e. 3 missed poll cycles).
 */
const INDEX_STALE_MS =
  Number(process.env.INDEX_STALE_MS) ||
  3 * (Number(process.env.INDEX_SYNC_INTERVAL_MS) || 30_000);

const EVENTS_DEFAULT_LIMIT = 20;
const EVENTS_MAX_LIMIT = 100;

router.get("/", eventsListLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const organizer =
      typeof req.query.organizer === "string" ? req.query.organizer : undefined;
    if (organizer !== undefined && !isValidStellarAddress(organizer)) {
      res.status(400).json({ error: "Invalid organizer address" });
      return;
    }
    const statusQuery =
      typeof req.query.status === "string" ? req.query.status : undefined;
    const status = statusQuery
      ? VALID_EVENT_STATUSES.find((s) => s.toLowerCase() === statusQuery.toLowerCase())
      : undefined;
    if (statusQuery !== undefined && status === undefined) {
      res.status(400).json({
        error: `Invalid status: must be one of ${VALID_EVENT_STATUSES.join(", ")}`,
      });
      return;
    }

    // --- #92: limit/offset pagination ---
    const limitRaw = req.query.limit;
    const offsetRaw = req.query.offset;

    let limit = EVENTS_DEFAULT_LIMIT;
    let offset = 0;

    if (limitRaw !== undefined) {
      if (typeof limitRaw !== "string" || !/^\d+$/.test(limitRaw)) {
        res.status(400).json({ error: "limit must be a non-negative integer" });
        return;
      }
      limit = Number(limitRaw);
      if (limit > EVENTS_MAX_LIMIT) {
        res.status(400).json({ error: `limit must not exceed ${EVENTS_MAX_LIMIT}` });
        return;
      }
    }

    if (offsetRaw !== undefined) {
      if (typeof offsetRaw !== "string" || !/^\d+$/.test(offsetRaw)) {
        res.status(400).json({ error: "offset must be a non-negative integer" });
        return;
      }
      offset = Number(offsetRaw);
    }

    // --- #93: updated_since cursor ---
    const updatedSinceRaw = req.query.updated_since;
    let updatedSince: number | undefined;
    if (updatedSinceRaw !== undefined) {
      if (typeof updatedSinceRaw !== "string" || !/^\d+$/.test(updatedSinceRaw)) {
        res.status(400).json({ error: "updated_since must be a valid non-negative integer Unix millisecond timestamp" });
        return;
      }
      updatedSince = Number(updatedSinceRaw);
    }

    // Try to serve from the SQLite index; fall back to live RPC if the index
    // is empty or stale (newer than INDEX_STALE_MS from the most recent entry).
    let events: Array<Record<string, unknown>>;
    try {
      // Push organizer/status filters into SQL when both are queryable columns
      const indexFilters: { organizer?: string; status?: string } = {};
      if (organizer !== undefined) indexFilters.organizer = organizer;
      if (status !== undefined) indexFilters.status = status;

      const { events: indexedEvents, newestUpdatedAt } = getIndexedEvents(
        Object.keys(indexFilters).length > 0 ? indexFilters : undefined
      );
      const isStale =
        newestUpdatedAt === null ||
        Date.now() - newestUpdatedAt > INDEX_STALE_MS;

      if (isStale) {
        // Index is empty or stale — fall back to live contract queries
        events = await getAllEvents();
      } else {
        // SQL already applied the organizer/status filters; only the
        // updated_since cursor still needs a pass over the raw rows so it can
        // read updated_at before toEventSummary() maps them.
        let filteredEvents = indexedEvents;
        if (updatedSince !== undefined) {
          filteredEvents = filteredEvents.filter((event) => {
            const ua = (event as Record<string, unknown>).updated_at;
            return typeof ua === "number" && ua > updatedSince!;
          });
        }
        const summaries = filteredEvents.map(toEventSummary);
        const total = summaries.length;
        const page = summaries.slice(offset, offset + limit);
        res.json(serializeBigInt({ events: page, total }));
        return;
      }
    } catch {
      // If reading the index fails for any reason, fall back to live RPC
      events = await getAllEvents();
    }

    const filtered = events.filter((raw) => {
      const e = raw as Record<string, unknown>;
      if (organizer !== undefined && e.organizer !== organizer) return false;
      if (status !== undefined && normalizeStatus(e.status) !== status) return false;
      return true;
    });

    // #93: updated_since filter against getAllEvents() path
    // TODO: switch to events_index.updated_at once the indexed-cache read path exists
    const afterCursor = updatedSince !== undefined
      ? filtered.filter((e) => {
          const ua = (e as Record<string, unknown>).updated_at;
          return typeof ua === "number" && ua > updatedSince!;
        })
      : filtered;

    const summaries = afterCursor.map(toEventSummary);
    const total = summaries.length;
    const page = summaries.slice(offset, offset + limit);
    res.json(serializeBigInt({ events: page, total }));
  } catch (err) {
    if (err instanceof EventsUnavailableError) {
      // err.message embeds the raw RPC failure, so log it rather than return it.
      logger.error({ err: { message: err.message, stack: err.stack } }, "Events list unavailable");
      res.status(503).json({ error: "Events index is currently unavailable" });
      return;
    }
    next(err);
  }
});

router.get(
  "/:id",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const [event, tiers, sponsorships] = await Promise.all([
        getEventById(id),
        getTiersByEventId(id),
        getSponsorshipsByEventId(id),
      ]);
      res.json(
        serializeBigInt(
          toEventDetail(
            id,
            event as Record<string, unknown>,
            tiers as Array<Record<string, unknown>>,
            sponsorships as Array<{ sponsor: unknown; amount: unknown }>
          )
        )
      );
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/:id/organizer",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const organizer = await getEventOrganizerById(id);
      res.json(serializeBigInt(organizer));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/:id/status",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const status = await getEventStatusById(id);
      res.json(serializeBigInt(status));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/:id/tiers",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const tiers = await getTiersByEventId(id);
      res.json(serializeBigInt(tiers));
    } catch (err) {
      next(err);
    }
  }
);

router.get("/:id/tiers/:tierIndex/availability", validateEventId, async (req: Request, res: Response, next: NextFunction) => {
  if (!isValidU32Id(String(req.params.tierIndex))) {
    res.status(400).json({ error: "tier index must be a non-negative integer" });
    return;
  }
  const tierIndex = Number(req.params.tierIndex);
  try {
    const id = Number(req.params.id);
    const availability = await getTierAvailability(id, tierIndex);
    res.json({ event_id: id, tier_index: tierIndex, availability });
  } catch (err) {
    next(err);
  }
});

router.get(
  "/:id/ticket-count",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const result = await getTicketCountByEventId(id);
      res.json(serializeBigInt(result));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/:id/sponsorships",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const sponsorships = await getSponsorshipsByEventId(id);
      res.json(serializeBigInt(sponsorships));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/:id/payouts",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const payouts = await getPayoutsByEventId(id);
      res.json(serializeBigInt(payouts));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/:id/summary",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const summary = await getEventSummaryById(id);
      res.json(serializeBigInt(summary));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/:id/sponsors/:address/share",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    const address = String(req.params.address);
    if (!isValidStellarAddress(address)) {
      res.status(400).json({ error: "sponsor address is not a valid Stellar address" });
      return;
    }
    try {
      const id = Number(req.params.id);
      const shareBps = await getSponsorShare(id, address);
      res.json({ event_id: id, sponsor: address, share_bps: shareBps });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/:id/tickets/:ticketId",
  validateEventId,
  async (req: Request, res: Response, next: NextFunction) => {
    if (!isValidU32Id(String(req.params.ticketId))) {
      res
        .status(400)
        .json({ error: "ticket id must be a non-negative integer" });
      return;
    }
    const ticketId = Number(req.params.ticketId);
    try {
      const id = Number(req.params.id);
      const ticket = await getTicketById(id, ticketId);
      res.json(serializeBigInt(ticket));
    } catch (err) {
      next(err);
    }
  }
);

/**
 * POST /api/events/:id/tickets/:ticketId/notify
 *
 * Sends a ticket-purchase confirmation email. Meant to be called by the
 * client right after its on-chain purchase transaction confirms.
 *
 * Body: { "email": string }
 *
 * Requires proof that the caller controls the ticket's on-chain owner
 * wallet — see verifyTicketOwner for the required headers.
 *
 * Always responds 202 once the ticket is confirmed to exist — email
 * delivery is best-effort and its failure must never surface as an error
 * for the (already-succeeded) on-chain purchase it's confirming.
 *
 * Supports an optional `Idempotency-Key` header (#98). If a request with
 * the same key for the same (event_id, ticket_id) was already processed
 * within 24 h, the original response is returned without re-sending the email.
 */
router.post(
  "/:id/tickets/:ticketId/notify",
  notifyLimiter,
  validateEventId,
  verifyTicketOwner,
  async (req: Request, res: Response, next: NextFunction) => {
    if (!isValidU32Id(String(req.params.ticketId))) {
      res
        .status(400)
        .json({ error: "ticket id must be a non-negative integer" });
      return;
    }
    const ticketId = Number(req.params.ticketId);

    const email = req.body?.email;
    if (typeof email !== "string" || !isValidEmail(email)) {
      res.status(400).json({ error: "a valid email address is required" });
      return;
    }

    const idempotencyKey =
      typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"]
        : undefined;

    try {
      const id = Number(req.params.id);

      // #98/#129: claim the key atomically before sending so overlapping
      // retries share one send instead of racing through check-then-store.
      let performedSend = false;
      const sendConfirmation = () => {
        performedSend = true;
        return sendTicketPurchaseConfirmation(id, ticketId, email);
      };
      const result = idempotencyKey
        ? await withIdempotencyKey(idempotencyKey, id, ticketId, sendConfirmation)
        : await sendConfirmation();

      // #97: best-effort webhook delivery — fires and forgets; must never
      // affect the 202 response or the email flow. Cached idempotent retries
      // don't re-trigger it, just like they don't re-send the email.
      if (performedSend) {
        const ownerAddress =
          typeof req.headers["x-owner-address"] === "string"
            ? req.headers["x-owner-address"]
            : "";
        deliverWebhook(id, {
          event_id: id,
          ticket_id: ticketId,
          buyer_address: ownerAddress,
          timestamp: Date.now(),
        }).catch(() => {
          /* already logged inside deliverWebhook */
        });
      }

      res.status(202).json(result);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * POST /api/events/:id/webhook
 *
 * Register (or replace) a webhook URL for ticket-purchase notifications (#97).
 * Requires the caller to prove they control the event's on-chain organizer
 * wallet via the same verifyOrganizer headers used by the image endpoint.
 *
 * Body: { "url": string }
 *
 * Returns: { "secret": string } — the HMAC-SHA256 signing secret.
 * Store this securely; it cannot be retrieved after registration.
 */
router.post(
  "/:id/webhook",
  validateEventId,
  verifyOrganizer,
  async (req: Request, res: Response, next: NextFunction) => {
    const url = req.body?.url;
    if (typeof url !== "string") {
      res
        .status(400)
        .json({ error: "a valid HTTPS URL is required in the 'url' field" });
      return;
    }
    try {
      const id = Number(req.params.id);
      const { secret } = await registerWebhook(id, url);
      res.status(201).json({ secret });
    } catch (err) {
      if (err instanceof WebhookUrlValidationError) {
        res.status(400).json({ error: err.message });
      } else {
        next(err);
      }
    }
  }
);

/**
 * GET /api/events/:id/webhook
 *
 * Returns the registered webhook URL (not the secret) for an event.
 * Requires organizer authentication.
 */
router.get(
  "/:id/webhook",
  validateEventId,
  verifyOrganizer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      const webhook = getWebhook(id);
      if (!webhook) {
        res.status(404).json({ error: "No webhook registered for this event" });
        return;
      }
      res.json({ event_id: webhook.event_id, url: webhook.url });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * DELETE /api/events/:id/webhook
 *
 * Removes the registered webhook for an event.
 * Requires organizer authentication.
 */
router.delete(
  "/:id/webhook",
  validateEventId,
  verifyOrganizer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      deleteWebhook(id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

/**
 * POST /api/events/:id/image
 *
 * Upload a cover image for an event.
 * Expects a multipart/form-data body with a single "image" field.
 *
 * Accepted types : JPEG, PNG, WebP, GIF
 * Max size       : 5 MB
 *
 * Requires proof that the caller controls the event's on-chain organizer
 * wallet — see verifyOrganizer for the required headers.
 *
 * Returns: { url: string } — the public URL of the uploaded image.
 */
router.post(
  "/:id/image",
  validateEventId,
  verifyOrganizer,
  (req: Request, res: Response, next: NextFunction) => {
    // Run multer as a callback so we can forward its errors to errorHandler
    uploadImage(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: formatUploadImageError(err) });
        return;
      }
      next();
    });
  },
  async (req: Request, res: Response, next: NextFunction) => {
    if (!req.file) {
      res.status(400).json({ error: "No image file provided." });
      return;
    }
    try {
      const id = Number(req.params.id);
      const result = await uploadEventImage(id, req.file);
      res.status(201).json({ url: result.url });
    } catch (err) {
      if (err instanceof ImageValidationError) {
        res.status(400).json({ error: (err as Error).message });
        return;
      }
      next(err);
    }
  }
);

function normalizeStatus(status: unknown): string {
  if (Array.isArray(status) && typeof status[0] === "string") return status[0];
  return typeof status === "string" ? status : String(status);
}

/**
 * Returns undefined for a date JavaScript can't represent. create_event
 * accepts any future u64, and toISOString() throws past ~year 275760,
 * which would otherwise 500 the whole events list over one event.
 */
function toDateIso(dateUnix: unknown): string | undefined {
  const date = new Date(Number(dateUnix) * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Maps a raw on-chain event (as returned by getAllEvents, keyed by the
 * contract's own field names) to the summary view the events list and
 * organizer dashboard expect.
 */
function toEventSummary(raw: unknown): Record<string, unknown> {
  const event = raw as Record<string, unknown>;
  const tiers = (event.tiers as Array<{ tickets_sold?: number }>) ?? [];
  return {
    id: event.id,
    name: event.name,
    venue: event.venue,
    date: toDateIso(event.date_unix),
    funding_goal: event.funding_goal,
    current_balance: event.balance,
    tier_count: tiers.length,
    tickets_sold: tiers.reduce((sum, t) => sum + (t.tickets_sold ?? 0), 0),
    organizer: event.organizer,
    status: normalizeStatus(event.status),
    ...(event.updated_at !== undefined ? { updated_at: event.updated_at } : {}),
  };
}

/**
 * Maps a raw on-chain event + tiers + sponsorships to the detail view the
 * event detail page expects.
 */
function toEventDetail(
  id: number,
  event: Record<string, unknown>,
  tiers: Array<Record<string, unknown>>,
  sponsorships: Array<{ sponsor: unknown; amount: unknown }>
): Record<string, unknown> {
  return {
    id,
    name: event.name,
    description: event.description,
    venue: event.venue,
    date: toDateIso(event.date_unix),
    organizer_address: event.organizer,
    funding_goal: event.funding_goal,
    current_balance: event.balance,
    status: normalizeStatus(event.status),
    image_url: event.image_url,
    tiers: tiers.map((tier, i) => ({
      id: String(i),
      name: tier.name,
      price: tier.price,
      supply_cap: tier.supply_cap,
      tickets_sold: tier.tickets_sold,
    })),
    sponsorships: sponsorships.map((s) => ({
      sponsor_address: s.sponsor,
      amount: s.amount,
    })),
  };
}

function serializeBigInt(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializeBigInt);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        serializeBigInt(v),
      ])
    );
  }
  return value;
}

export const organizersRouter = Router();

// Returns raw event IDs matching the contract's get_organizer_events_by_status
// shape. `status` is an optional filter (#143): omitted, it merges the IDs for
// every status so a client can list all of an organizer's events in one call —
// the same optionality the main GET /api/events list already gives.
organizersRouter.get("/:address/events", eventsListLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const address = String(req.params.address);
    if (!isValidStellarAddress(address)) {
      res.status(400).json({ error: "Invalid organizer address" });
      return;
    }
    const statusQuery = typeof req.query.status === "string" ? req.query.status : undefined;
    const status = statusQuery ? VALID_EVENT_STATUSES.find((s) => s.toLowerCase() === statusQuery.toLowerCase()) : undefined;
    if (statusQuery !== undefined && status === undefined) {
      res.status(400).json({ error: `Invalid status: must be one of ${VALID_EVENT_STATUSES.join(", ")}` });
      return;
    }
    if (status !== undefined) {
      res.json({ organizer: address, status, event_ids: await getOrganizerEventsByStatus(address, status) });
      return;
    }
    res.json({ organizer: address, event_ids: await getOrganizerEvents(address) });
  } catch (err) {
    next(err);
  }
});

export default router;
