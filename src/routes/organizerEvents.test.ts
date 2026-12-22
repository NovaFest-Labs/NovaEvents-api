/**
 * Tests for GET /api/organizers/:address/events (issue #143).
 *
 * `status` is optional: supplied, the handler filters via
 * getOrganizerEventsByStatus exactly as before; omitted, it fans out across
 * all statuses and returns the merged IDs so a client can list every event an
 * organizer owns in one call. Mounted on a minimal Express app so the tests
 * stay hermetic.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

const { passThroughLimiter } = vi.hoisted(() => ({
  passThroughLimiter: (...args: unknown[]) => {
    const next = args[2];
    if (typeof next === "function") next();
  },
}));

vi.mock("../middleware/rateLimiter", () => ({
  eventsListLimiter: passThroughLimiter,
  notifyLimiter: passThroughLimiter,
}));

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
  getOrganizerEventsByStatus: vi.fn(),
  getOrganizerEvents: vi.fn(),
  EventsUnavailableError: class EventsUnavailableError extends Error {},
}));

vi.mock("../services/notificationService", () => ({
  sendTicketPurchaseConfirmation: vi.fn(),
}));

import {
  getOrganizerEventsByStatus,
  getOrganizerEvents,
} from "../services/eventsService";
import eventsRouter, { organizersRouter } from "./events";

const mockByStatus = vi.mocked(getOrganizerEventsByStatus);
const mockAllStatuses = vi.mocked(getOrganizerEvents);

const ORGANIZER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function buildApp() {
  const app = express();
  app.use("/api/events", eventsRouter);
  app.use("/api/organizers", organizersRouter);
  return app;
}

describe("GET /api/organizers/:address/events", () => {
  beforeEach(() => {
    mockByStatus.mockReset();
    mockAllStatuses.mockReset();
  });

  it("still filters by status when one is supplied", async () => {
    mockByStatus.mockResolvedValue([4, 5]);

    const res = await request(buildApp()).get(
      `/api/organizers/${ORGANIZER}/events?status=active`
    );

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ organizer: ORGANIZER, status: "Active", event_ids: [4, 5] });
    expect(mockByStatus).toHaveBeenCalledWith(ORGANIZER, "Active");
    expect(mockAllStatuses).not.toHaveBeenCalled();
  });

  it("returns all of an organizer's events when status is omitted (#143)", async () => {
    mockAllStatuses.mockResolvedValue([0, 1, 2]);

    const res = await request(buildApp()).get(
      `/api/organizers/${ORGANIZER}/events`
    );

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ organizer: ORGANIZER, event_ids: [0, 1, 2] });
    expect(mockAllStatuses).toHaveBeenCalledWith(ORGANIZER);
    expect(mockByStatus).not.toHaveBeenCalled();
  });

  it("still 400s for an unrecognized status value", async () => {
    const res = await request(buildApp()).get(
      `/api/organizers/${ORGANIZER}/events?status=Deleted`
    );

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid status/);
  });

  it("still 400s for a malformed organizer address", async () => {
    const res = await request(buildApp()).get("/api/organizers/not-an-address/events");

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid organizer address");
  });
});
