/**
 * Tests for GET /api/events/:id/summary, mounted on a minimal Express app so
 * they stay hermetic: no RPC, DB, or env-var setup required.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../middleware/validateEventId", () => ({
  validateEventId: (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!/^\d+$/.test(String(req.params.id))) {
      res.status(400).json({ error: "event id must be a non-negative integer" });
      return;
    }
    next();
  },
}));

vi.mock("../services/eventsService", () => ({
  getAllEvents: vi.fn(),
  getTicketById: vi.fn(),
  getEventById: vi.fn(),
  getEventOrganizerById: vi.fn(),
  getEventStatusById: vi.fn(),
  getTiersByEventId: vi.fn(),
  getTicketCountByEventId: vi.fn(),
  getSponsorshipsByEventId: vi.fn(),
  getPayoutsByEventId: vi.fn(),
  getSponsorShare: vi.fn(),
  getEventSummaryById: vi.fn(),
  EventNotFoundError: class EventNotFoundError extends Error {
    constructor(public readonly eventId: number) {
      super(`event ${eventId} not found`);
    }
  },
  EventsUnavailableError: class EventsUnavailableError extends Error {},
}));

vi.mock("../services/notificationService", () => ({
  sendTicketPurchaseConfirmation: vi.fn(),
}));

import { getEventSummaryById, EventNotFoundError } from "../services/eventsService";
import eventsRouter from "./events";

const mockGetEventSummaryById = vi.mocked(getEventSummaryById);

function buildApp() {
  const app = express();
  app.use("/api/events", eventsRouter);
  app.use(
    (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (err instanceof EventNotFoundError) {
        res.status(404).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "internal error" });
    }
  );
  return app;
}

describe("GET /api/events/:id/summary", () => {
  beforeEach(() => {
    mockGetEventSummaryById.mockReset();
  });

  it("returns the contract's financial summary for the event", async () => {
    mockGetEventSummaryById.mockResolvedValue({
      ticket_revenue: 100n,
      sponsorship_total: 50n,
      total_collected: 150n,
      total_paid_out: 0n,
      balance: 150n,
      refunded_total: 0n,
      royalty_total: 0n,
    });

    const res = await request(buildApp()).get("/api/events/0/summary");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ticket_revenue: "100",
      sponsorship_total: "50",
      total_collected: "150",
      total_paid_out: "0",
      balance: "150",
      refunded_total: "0",
      royalty_total: "0",
    });
    expect(mockGetEventSummaryById).toHaveBeenCalledWith(0);
  });

  it("returns 404 when the event does not exist", async () => {
    mockGetEventSummaryById.mockRejectedValue(new EventNotFoundError(999));

    const res = await request(buildApp()).get("/api/events/999/summary");

    expect(res.status).toBe(404);
  });

  it("returns 400 for a malformed event id", async () => {
    const res = await request(buildApp()).get("/api/events/not-a-number/summary");

    expect(res.status).toBe(400);
    expect(mockGetEventSummaryById).not.toHaveBeenCalled();
  });
});
