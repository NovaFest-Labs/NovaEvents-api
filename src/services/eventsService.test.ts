import { describe, it, expect, vi, beforeEach } from "vitest";
import { simulateContractCall } from "../lib/stellar";
import { getEventImageUrl } from "../lib/imageStore";
import { getDb } from "../lib/db";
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
  getAllEvents,
  getEventSummaryById,
  getOrganizerEvents,
  getIndexedEvents,
  EventNotFoundError,
  TicketNotFoundError,
  EventsUnavailableError,
  InvalidSponsorAddressError,
} from "./eventsService";

vi.mock("../lib/stellar", () => ({
  simulateContractCall: vi.fn(),
}));

vi.mock("../lib/imageStore", () => ({
  getEventImageUrl: vi.fn(),
}));

vi.mock("../lib/db", () => ({ getDb: vi.fn() }));

describe("getEventById", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
    vi.mocked(getEventImageUrl).mockReset();
  });

  it("returns the event when the contract call succeeds", async () => {
    const fakeEvent = { organizer: "GABC", name: "Stellar Summit" };
    vi.mocked(simulateContractCall).mockResolvedValue(fakeEvent);

    const result = await getEventById(0);

    expect(result).toEqual(fakeEvent);
    expect(simulateContractCall).toHaveBeenCalledWith("get_event", expect.anything());
  });

  it("throws EventNotFoundError when the contract reports the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("event not found"));

    await expect(getEventById(999)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockRejectedValue(rpcFailure);

    await expect(getEventById(0)).rejects.toBe(rpcFailure);
  });

  it("includes image_url when an image has been uploaded for the event", async () => {
    vi.mocked(simulateContractCall).mockResolvedValue({ organizer: "GABC" });
    vi.mocked(getEventImageUrl).mockReturnValue("https://cdn.example/cover.png");

    const result = await getEventById(0);

    expect(result).toEqual({ organizer: "GABC", image_url: "https://cdn.example/cover.png" });
  });

  it("omits image_url when no image has been uploaded for the event", async () => {
    vi.mocked(simulateContractCall).mockResolvedValue({ organizer: "GABC" });
    vi.mocked(getEventImageUrl).mockReturnValue(undefined);

    const result = await getEventById(0);

    expect(result).not.toHaveProperty("image_url");
  });
});

describe("getEventOrganizerById", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
  });

  it("returns event_id and organizer when the contract call succeeds", async () => {
    const fakeEvent = { organizer: "GABC", name: "Stellar Summit" };
    vi.mocked(simulateContractCall).mockResolvedValue(fakeEvent);

    const result = await getEventOrganizerById(42);

    expect(result).toEqual({ event_id: 42, organizer: "GABC" });
    expect(simulateContractCall).toHaveBeenCalledWith("get_event", expect.anything());
  });

  it("throws EventNotFoundError when the contract reports the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("event not found"));

    await expect(getEventOrganizerById(999)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockRejectedValue(rpcFailure);

    await expect(getEventOrganizerById(0)).rejects.toBe(rpcFailure);
  });
});

describe("getEventStatusById", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
  });

  it("returns event_id and status when the contract call succeeds", async () => {
    vi.mocked(simulateContractCall).mockResolvedValue({ organizer: "GABC", status: "Active" });

    const result = await getEventStatusById(42);

    expect(result).toEqual({ event_id: 42, status: "Active" });
    expect(simulateContractCall).toHaveBeenCalledWith("get_event", expect.anything());
  });

  it("throws EventNotFoundError when the contract reports the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("event not found"));

    await expect(getEventStatusById(999)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockRejectedValue(rpcFailure);

    await expect(getEventStatusById(0)).rejects.toBe(rpcFailure);
  });
});

describe("getTiersByEventId", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
  });

  it("returns the tiers when the contract call succeeds", async () => {
    const fakeTiers = [{ name: "General", price: 10_000_000n }];
    vi.mocked(simulateContractCall).mockResolvedValue(fakeTiers);

    const result = await getTiersByEventId(0);

    expect(result).toBe(fakeTiers);
    expect(simulateContractCall).toHaveBeenCalledWith("get_tiers", expect.anything());
  });

  it("throws EventNotFoundError when the contract reports the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("event not found"));

    await expect(getTiersByEventId(999)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockRejectedValue(rpcFailure);

    await expect(getTiersByEventId(0)).rejects.toBe(rpcFailure);
  });
});

describe("getTicketCountByEventId", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
  });

  it("returns the sum of tickets_sold across all tiers", async () => {
    vi.mocked(simulateContractCall).mockResolvedValue([
      { name: "General", tickets_sold: 3 },
      { name: "VIP", tickets_sold: 2 },
    ]);

    const result = await getTicketCountByEventId(0);

    expect(result).toEqual({ event_id: 0, ticket_count: 5 });
  });

  it("returns zero when the event has no tiers", async () => {
    vi.mocked(simulateContractCall).mockResolvedValue([]);

    await expect(getTicketCountByEventId(0)).resolves.toEqual({
      event_id: 0,
      ticket_count: 0,
    });
  });

  it("throws EventNotFoundError when the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("event not found"));

    await expect(getTicketCountByEventId(999)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockRejectedValue(rpcFailure);

    await expect(getTicketCountByEventId(0)).rejects.toBe(rpcFailure);
  });
});

describe("getTicketById", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
  });

  it("returns the ticket when the contract call succeeds", async () => {
    const fakeTicket = { owner: "GABC", redeemed: false };
    vi.mocked(simulateContractCall).mockResolvedValue(fakeTicket);

    const result = await getTicketById(0, 3);

    expect(result).toBe(fakeTicket);
    expect(simulateContractCall).toHaveBeenCalledWith(
      "get_ticket",
      expect.anything(),
      expect.anything()
    );
  });

  it("throws TicketNotFoundError when the contract reports the ticket does not exist", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("ticket not found"));

    await expect(getTicketById(0, 999)).rejects.toBeInstanceOf(TicketNotFoundError);
  });

  it("preserves the requested event and ticket ids on TicketNotFoundError", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("ticket not found"));

    await expect(getTicketById(5, 42)).rejects.toMatchObject({ eventId: 5, ticketId: 42 });
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockRejectedValue(rpcFailure);

    await expect(getTicketById(0, 0)).rejects.toBe(rpcFailure);
  });
});

describe("getSponsorshipsByEventId", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
    vi.mocked(getEventImageUrl).mockReset();
  });

  function mockContract(sponsorships: unknown[]) {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") return { organizer: "GABC" };
      if (funcName === "get_sponsorships") return sponsorships;
      throw new Error(`unexpected contract call: ${funcName}`);
    });
  }

  it("returns sponsorships sorted by amount descending", async () => {
    mockContract([
      { sponsor: "GA", amount: 100n },
      { sponsor: "GB", amount: 500n },
      { sponsor: "GC", amount: 300n },
    ]);

    const result = await getSponsorshipsByEventId(0);

    expect(result).toEqual([
      { sponsor: "GB", amount: 500n },
      { sponsor: "GC", amount: 300n },
      { sponsor: "GA", amount: 100n },
    ]);
  });

  it("returns an empty array (not an error) when the event has no sponsors", async () => {
    mockContract([]);

    await expect(getSponsorshipsByEventId(0)).resolves.toEqual([]);
  });

  it("throws EventNotFoundError when the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") throw new Error("event not found");
      throw new Error(`unexpected contract call: ${funcName}`);
    });

    await expect(getSponsorshipsByEventId(999)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") return { organizer: "GABC" };
      throw rpcFailure;
    });

    await expect(getSponsorshipsByEventId(0)).rejects.toBe(rpcFailure);
  });
});

describe("getAllEvents", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
    vi.mocked(getEventImageUrl).mockReset();
  });

  it("returns each event merged with its id and tiers", async () => {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string, ...args) => {
      if (funcName === "event_count") return 2;
      if (funcName === "get_event") return { name: `Event ${args[0]}` };
      if (funcName === "get_tiers") return [{ name: "General" }];
      throw new Error(`unexpected contract call: ${funcName}`);
    });

    const result = await getAllEvents();

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ id: 0, tiers: [{ name: "General" }] });
    expect(result[1]).toMatchObject({ id: 1, tiers: [{ name: "General" }] });
  });

  it("includes image_url only for events that have one uploaded", async () => {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string, ...args) => {
      if (funcName === "event_count") return 2;
      if (funcName === "get_event") return { name: `Event ${args[0]}` };
      if (funcName === "get_tiers") return [];
      throw new Error(`unexpected contract call: ${funcName}`);
    });
    vi.mocked(getEventImageUrl).mockImplementation((eventId: number) =>
      eventId === 1 ? "https://cdn.example/1.png" : undefined
    );

    const result = await getAllEvents();

    expect(result[0]).not.toHaveProperty("image_url");
    expect(result[1]).toMatchObject({ image_url: "https://cdn.example/1.png" });
  });

  it("returns an empty array when there are no events", async () => {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "event_count") return 0;
      throw new Error(`unexpected contract call: ${funcName}`);
    });

    await expect(getAllEvents()).resolves.toEqual([]);
  });

  it("throws EventsUnavailableError when the contract call fails", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("RPC request timed out"));

    await expect(getAllEvents()).rejects.toBeInstanceOf(EventsUnavailableError);
  });
});

describe("getPayoutsByEventId", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
    vi.mocked(getEventImageUrl).mockReset();
  });

  function mockContract(payouts: unknown[]) {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") return { organizer: "GABC" };
      if (funcName === "get_payouts") return payouts;
      throw new Error(`unexpected contract call: ${funcName}`);
    });
  }

  it("returns the payouts for an event", async () => {
    const fakePayouts = [{ recipient: "GA", amount: 500n }];
    mockContract(fakePayouts);

    await expect(getPayoutsByEventId(0)).resolves.toBe(fakePayouts);
  });

  it("returns an empty array (not an error) when the event has no payouts", async () => {
    mockContract([]);

    await expect(getPayoutsByEventId(0)).resolves.toEqual([]);
  });

  it("throws EventNotFoundError when the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") throw new Error("event not found");
      throw new Error(`unexpected contract call: ${funcName}`);
    });

    await expect(getPayoutsByEventId(999)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") return { organizer: "GABC" };
      throw rpcFailure;
    });

    await expect(getPayoutsByEventId(0)).rejects.toBe(rpcFailure);
  });
});

describe("getSponsorShare", () => {
  const SPONSOR = "GCVCPLU7JBIOIDZARACNU27LETDUJF4V4HN3KCFYE7T6KHD7SKF7IT5B";

  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
    vi.mocked(getEventImageUrl).mockReset();
  });

  it("returns the sponsor's share in basis points", async () => {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") return { organizer: "GABC" };
      if (funcName === "get_sponsor_share") return 3000;
      throw new Error(`unexpected contract call: ${funcName}`);
    });

    await expect(getSponsorShare(0, SPONSOR)).resolves.toBe(3000);
  });

  it("throws EventNotFoundError when the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") throw new Error("event not found");
      throw new Error(`unexpected contract call: ${funcName}`);
    });

    await expect(getSponsorShare(999, SPONSOR)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName === "get_event") return { organizer: "GABC" };
      throw rpcFailure;
    });

    await expect(getSponsorShare(0, SPONSOR)).rejects.toBe(rpcFailure);
  });

  it("throws InvalidSponsorAddressError for a malformed sponsor address instead of a raw SDK error", async () => {
    await expect(getSponsorShare(0, "not-a-real-address")).rejects.toBeInstanceOf(
      InvalidSponsorAddressError
    );
    expect(simulateContractCall).not.toHaveBeenCalled();
  });
});

describe("getEventSummaryById", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
    vi.mocked(getEventImageUrl).mockReset();
  });

  it("returns the contract's financial summary for the event", async () => {
    const fakeSummary = {
      ticket_revenue: 100n,
      sponsorship_total: 50n,
      total_collected: 150n,
      total_paid_out: 0n,
      balance: 150n,
      refunded_total: 0n,
      royalty_total: 0n,
    };
    vi.mocked(simulateContractCall).mockResolvedValue(fakeSummary);

    const result = await getEventSummaryById(0);

    expect(result).toEqual(fakeSummary);
    expect(simulateContractCall).toHaveBeenCalledWith("get_event_summary", expect.anything());
  });

  it("throws EventNotFoundError when the event does not exist", async () => {
    vi.mocked(simulateContractCall).mockRejectedValue(new Error("event not found"));

    await expect(getEventSummaryById(999)).rejects.toBeInstanceOf(EventNotFoundError);
  });

  it("rethrows unrelated errors instead of swallowing them", async () => {
    const rpcFailure = new Error("RPC request timed out");
    vi.mocked(simulateContractCall).mockRejectedValue(rpcFailure);

    await expect(getEventSummaryById(0)).rejects.toBe(rpcFailure);
  });
});

// Tests for getIndexedEvents (issues #87, #88, #91 — SQL-level organizer/status filtering with staleness)
describe("getIndexedEvents", () => {
  const mockGetDb = vi.mocked(getDb);

  beforeEach(() => {
    mockGetDb.mockReset();
    vi.mocked(getEventImageUrl).mockReset();
    vi.mocked(simulateContractCall).mockReset();
  });

  function makeDb(allRows: Array<{ id: number; payload: string; updated_at: number }>, filteredRows = allRows) {
    const preparedAll = { all: vi.fn().mockReturnValue(filteredRows) };
    const preparedMax = { get: vi.fn().mockReturnValue({ ts: allRows.length > 0 ? Math.max(...allRows.map((r) => r.updated_at)) : null }) };
    return {
      prepare: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes("MAX(updated_at)")) return preparedMax;
        return preparedAll;
      }),
    };
  }

  it("returns events parsed from the SQLite index", () => {
    const rows = [
      { id: 0, payload: JSON.stringify({ id: 0, name: "Event A", organizer: "GORG", status: "Active" }), updated_at: 1000 },
      { id: 1, payload: JSON.stringify({ id: 1, name: "Event B", organizer: "GORG2", status: "Ended" }), updated_at: 2000 },
    ];
    mockGetDb.mockReturnValue(makeDb(rows) as never);

    const { events, newestUpdatedAt } = getIndexedEvents();

    expect(events).toHaveLength(2);
    expect(events[0].name).toBe("Event A");
    expect(newestUpdatedAt).toBe(2000);
  });

  it("returns null newestUpdatedAt when the table is empty", () => {
    mockGetDb.mockReturnValue(makeDb([]) as never);

    const { events, newestUpdatedAt } = getIndexedEvents();

    expect(events).toHaveLength(0);
    expect(newestUpdatedAt).toBeNull();
  });

  it("passes organizer filter into the SQL query (not in-memory JS filter)", () => {
    const allRows = [
      { id: 0, payload: JSON.stringify({ id: 0, name: "Event A", organizer: "ORG1" }), updated_at: 1000 },
    ];
    const filteredRows = [allRows[0]];
    const db = makeDb(allRows, filteredRows);
    mockGetDb.mockReturnValue(db as never);

    getIndexedEvents({ organizer: "ORG1" });

    const prepareCall = vi.mocked(db.prepare).mock.calls.find(
      ([sql]) => typeof sql === "string" && sql.includes("organizer = ?")
    );
    expect(prepareCall, "organizer = ? not found in SQL prepare calls").toBeDefined();
  });

  it("passes status filter into the SQL query (not in-memory JS filter)", () => {
    const allRows = [
      { id: 0, payload: JSON.stringify({ id: 0, name: "Event A", status: "Active" }), updated_at: 1000 },
    ];
    const db = makeDb(allRows, allRows);
    mockGetDb.mockReturnValue(db as never);

    getIndexedEvents({ status: "Active" });

    const prepareCall = vi.mocked(db.prepare).mock.calls.find(
      ([sql]) => typeof sql === "string" && sql.includes("status = ?")
    );
    expect(prepareCall, "status = ? not found in SQL prepare calls").toBeDefined();
  });

  it("uses the global max updated_at for staleness (not filtered rows' max)", () => {
    const allRows = [
      { id: 0, payload: JSON.stringify({ id: 0, name: "Old", organizer: "ORG1" }), updated_at: 500 },
      { id: 1, payload: JSON.stringify({ id: 1, name: "New", organizer: "ORG2" }), updated_at: 9000 },
    ];
    const filteredRows = [allRows[0]];
    mockGetDb.mockReturnValue(makeDb(allRows, filteredRows) as never);

    const { newestUpdatedAt } = getIndexedEvents({ organizer: "ORG1" });

    expect(newestUpdatedAt).toBe(9000);
  });
});

// Tests for getOrganizerEvents (issue #143 — status-less organizer listing
// fans out to get_organizer_events_by_status for every status and merges).
describe("getOrganizerEvents", () => {
  beforeEach(() => {
    vi.mocked(simulateContractCall).mockReset();
  });

  const ORGANIZER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

  it("merges and dedupes event IDs across all statuses", async () => {
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName !== "get_organizer_events_by_status") {
        throw new Error(`unexpected contract call: ${funcName}`);
      }
      return [0, 2];
    });

    const ids = await getOrganizerEvents(ORGANIZER);

    expect(ids).toEqual([0, 2]);
    // One fan-out call per known status.
    expect(vi.mocked(simulateContractCall)).toHaveBeenCalledTimes(3);
  });

  it("dedupes IDs reported by more than one status", async () => {
    let call = 0;
    vi.mocked(simulateContractCall).mockImplementation(async (funcName: string) => {
      if (funcName !== "get_organizer_events_by_status") {
        throw new Error(`unexpected contract call: ${funcName}`);
      }
      call += 1;
      // First status reports an overlap with the other two statuses.
      return call === 1 ? [1, 2] : [2, 3];
    });

    const ids = await getOrganizerEvents(ORGANIZER);

    expect(ids).toEqual([1, 2, 3]);
    expect(call).toBe(3);
  });
});
