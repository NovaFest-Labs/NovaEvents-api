/**
 * Tests for GET /api/events, mounted on a minimal Express app so they stay
 * hermetic: no RPC, DB, or env-var setup required.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../services/eventsService", () => ({
  getAllEvents: vi.fn(),
  getIndexedEvents: vi.fn(),
  getTicketById: vi.fn(),
  getEventById: vi.fn(),
  getEventOrganizerById: vi.fn(),
  getEventStatusById: vi.fn(),
  getTiersByEventId: vi.fn(),
  getTicketCountByEventId: vi.fn(),
  getSponsorshipsByEventId: vi.fn(),
  getPayoutsByEventId: vi.fn(),
  getSponsorShare: vi.fn(),
  EventsUnavailableError: class EventsUnavailableError extends Error {},
}));

vi.mock("../services/notificationService", () => ({
  sendTicketPurchaseConfirmation: vi.fn(),
}));

import { getAllEvents, EventsUnavailableError } from "../services/eventsService";
import { getIndexedEvents } from "../services/eventsService";
import eventsRouter from "./events";

const mockGetAllEvents = vi.mocked(getAllEvents);
const mockGetIndexedEvents = vi.mocked(getIndexedEvents);

function buildApp() {
  const app = express();
  app.use("/api/events", eventsRouter);
  return app;
}

describe("GET /api/events", () => {
  beforeEach(() => {
    mockGetAllEvents.mockReset();
    mockGetIndexedEvents.mockReset();
    // Default: index is fresh with no events (overridden per test)
    mockGetIndexedEvents.mockReturnValue({ events: [], newestUpdatedAt: Date.now() });
  });

  it("returns a fixed 503 message without the underlying RPC error", async () => {
    // EventsUnavailableError's own message embeds the cause, e.g. raw
    // Soroban diagnostics or the RPC host it couldn't reach.
    // With a stale index, the route falls back to getAllEvents() which throws.
    mockGetIndexedEvents.mockReturnValue({ events: [], newestUpdatedAt: null });
    mockGetAllEvents.mockRejectedValue(
      new EventsUnavailableError(
        "failed to fetch events: Contract call failed: HostError: Error(WasmVm, InvalidAction)"
      )
    );

    const res = await request(buildApp()).get("/api/events");

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "Events index is currently unavailable" });
  });

  it("still lists every event when one has a date past what JavaScript can represent", async () => {
    // create_event accepts any future u64 date_unix; past ~year 275760,
    // new Date(...).toISOString() throws. One such event must not take
    // down the whole list for everyone.
    const event = (id: number, date_unix: bigint) => ({
      id,
      name: `Event ${id}`,
      venue: "Hall",
      date_unix,
      funding_goal: 100n,
      balance: 0n,
      organizer: "GORG",
      tiers: [],
    });
    const events = [
      event(0, 1_800_000_000n),
      event(1, 18_446_744_073_709_551_615n), // u64::MAX
    ];
    // Serve from fresh index
    mockGetIndexedEvents.mockReturnValue({ events, newestUpdatedAt: Date.now() });

    const res = await request(buildApp()).get("/api/events");

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].date).toBe("2027-01-15T08:00:00.000Z");
    expect(res.body[1].date).toBeUndefined();
  });

  it("returns 200 and the filtered list for a valid organizer address", async () => {
    mockGetIndexedEvents.mockReturnValue({ events: [], newestUpdatedAt: Date.now() });
    const res = await request(buildApp()).get(
      "/api/events?organizer=GCVCPLU7JBIOIDZARACNU27LETDUJF4V4HN3KCFYE7T6KHD7SKF7IT5B"
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("returns 400 for a malformed organizer address instead of silently returning []", async () => {
    const res = await request(buildApp()).get("/api/events?organizer=GCVCPLU7");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Invalid organizer address" });
    expect(mockGetAllEvents).not.toHaveBeenCalled();
  });

  it("returns 400 for an EVM-style address passed as organizer", async () => {
    const res = await request(buildApp()).get(
      "/api/events?organizer=0x71C7656EC7ab88b098defB751B7401B5f6d8976F"
    );

    expect(res.status).toBe(400);
  });

  it("includes status in the summary view", async () => {
    const events = [
      { id: 0, name: "Active Event", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: "GORG", status: ["Active"], tiers: [] },
    ];
    mockGetIndexedEvents.mockReturnValue({ events, newestUpdatedAt: Date.now() });

    const res = await request(buildApp()).get("/api/events");

    expect(res.body[0].status).toBe("Active");
  });

  it("filters to only events matching the status query param", async () => {
    const events = [
      { id: 0, name: "Active Event", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: "GORG", status: ["Active"], tiers: [] },
      { id: 1, name: "Ended Event", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: "GORG", status: ["Ended"], tiers: [] },
      { id: 2, name: "Cancelled Event", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: "GORG", status: ["Cancelled"], tiers: [] },
    ];
    mockGetIndexedEvents.mockReturnValue({ events, newestUpdatedAt: Date.now() });

    const res = await request(buildApp()).get("/api/events?status=Ended");

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe("Ended Event");
  });

  it("matches the status query param case-insensitively", async () => {
    const events = [
      { id: 0, name: "Active Event", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: "GORG", status: ["Active"], tiers: [] },
    ];
    mockGetIndexedEvents.mockReturnValue({ events, newestUpdatedAt: Date.now() });

    const res = await request(buildApp()).get("/api/events?status=active");

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });

  it("returns 400 for a status value that isn't one of Active, Ended, Cancelled", async () => {
    const res = await request(buildApp()).get("/api/events?status=Deleted");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Invalid status: must be one of Active, Ended, Cancelled" });
    expect(mockGetAllEvents).not.toHaveBeenCalled();
  });

  it("combines status and organizer filters", async () => {
    const ORG1 = "GCVCPLU7JBIOIDZARACNU27LETDUJF4V4HN3KCFYE7T6KHD7SKF7IT5B";
    const ORG2 = "GBWMCCC3NHSKLAOJDBKKYW7SSH2PFTTNVFKWKH6BDLSZRA4ZBXVQBBK";
    const events = [
      { id: 0, name: "Match", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: ORG1, status: ["Active"], tiers: [] },
      { id: 1, name: "Wrong organizer", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: ORG2, status: ["Active"], tiers: [] },
      { id: 2, name: "Wrong status", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: ORG1, status: ["Ended"], tiers: [] },
    ];
    mockGetIndexedEvents.mockReturnValue({ events, newestUpdatedAt: Date.now() });

    const res = await request(buildApp()).get(
      `/api/events?status=Active&organizer=${ORG1}`
    );

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe("Match");
  });
});

describe("GET /api/events — indexed cache (issue #88)", () => {
  beforeEach(() => {
    mockGetAllEvents.mockReset();
    mockGetIndexedEvents.mockReset();
  });

  it("serves from the index when it is fresh, never calling getAllEvents()", async () => {
    const events = [
      { id: 0, name: "Cached Event", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: "GORG", status: ["Active"], tiers: [] },
    ];
    mockGetIndexedEvents.mockReturnValue({ events, newestUpdatedAt: Date.now() });

    const app = express();
    app.use("/api/events", eventsRouter);
    const res = await request(app).get("/api/events");

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe("Cached Event");
    // Live service must not have been called — we served from cache
    expect(mockGetAllEvents).not.toHaveBeenCalled();
  });

  it("falls back to getAllEvents() when the index is stale (newestUpdatedAt is old)", async () => {
    // Simulate a very old index entry — well beyond INDEX_STALE_MS
    const staleTimestamp = Date.now() - 10 * 60 * 1000; // 10 min ago
    mockGetIndexedEvents.mockReturnValue({ events: [], newestUpdatedAt: staleTimestamp });
    mockGetAllEvents.mockResolvedValue([
      { id: 0, name: "Live Event", venue: "Hall", date_unix: 1_800_000_000n, funding_goal: 100n, balance: 0n, organizer: "GORG", status: ["Active"], tiers: [] },
    ]);

    const app = express();
    app.use("/api/events", eventsRouter);
    const res = await request(app).get("/api/events");

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe("Live Event");
    expect(mockGetAllEvents).toHaveBeenCalledOnce();
  });

  it("falls back to getAllEvents() when the index is empty (newestUpdatedAt is null)", async () => {
    mockGetIndexedEvents.mockReturnValue({ events: [], newestUpdatedAt: null });
    mockGetAllEvents.mockResolvedValue([]);

    const app = express();
    app.use("/api/events", eventsRouter);
    const res = await request(app).get("/api/events");

    expect(res.status).toBe(200);
    expect(mockGetAllEvents).toHaveBeenCalledOnce();
  });

  it("falls back to getAllEvents() when getIndexedEvents() throws", async () => {
    mockGetIndexedEvents.mockImplementation(() => { throw new Error("db error"); });
    mockGetAllEvents.mockResolvedValue([]);

    const app = express();
    app.use("/api/events", eventsRouter);
    const res = await request(app).get("/api/events");

    expect(res.status).toBe(200);
    expect(mockGetAllEvents).toHaveBeenCalledOnce();
  });
});
