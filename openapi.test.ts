/**
 * Guards against the OpenAPI spec drifting from what the API actually does.
 * This spec is served live at /api/docs (see src/routes/docs.ts), so a wrong
 * example here isn't just a comment — it's what a real API consumer reads.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
import { parse } from "yaml";
import express from "express";
import request from "supertest";
import { Request, Response } from "express";
import { eventsListLimiter } from "./src/middleware/rateLimiter";

// verifyOrganizer.ts imports eventsService.ts, which imports lib/stellar,
// which constructs a real Soroban RPC client at module load time — mock it
// the same way every other test touching that chain does.
vi.mock("./src/lib/stellar", () => ({ simulateContractCall: vi.fn() }));
import { verifyOrganizer } from "./src/middleware/verifyOrganizer";
import { getAdmin } from "./src/services/adminService";
import { simulateContractCall } from "./src/lib/stellar";

vi.mock("./src/services/eventsService", () => ({
  getAllEvents: vi.fn(),
  getIndexedEvents: vi.fn().mockReturnValue({ events: [], newestUpdatedAt: Date.now() }),
  getEventById: vi.fn(),
  getTiersByEventId: vi.fn(),
  getSponsorshipsByEventId: vi.fn(),
  getEventOrganizerById: vi.fn(),
  getEventStatusById: vi.fn(),
  getTicketCountByEventId: vi.fn(),
  getTicketById: vi.fn(),
  getPayoutsByEventId: vi.fn(),
  getSponsorShare: vi.fn(),
  getEventSummaryById: vi.fn(),
  getOrganizerEventsByStatus: vi.fn(),
  getOrganizerEvents: vi.fn(),
  EventsUnavailableError: class EventsUnavailableError extends Error {},
}));
vi.mock("./src/services/notificationService", () => ({
  sendTicketPurchaseConfirmation: vi.fn(),
}));
import {
  getAllEvents,
  getEventById,
  getTiersByEventId,
  getSponsorshipsByEventId,
  getIndexedEvents,
} from "./src/services/eventsService";
import eventsRouter from "./src/routes/events";

const spec = parse(fs.readFileSync(path.join(__dirname, "openapi.yaml"), "utf-8")) as Record<
  string,
  unknown
>;

function get(obj: unknown, pathStr: string): unknown {
  return pathStr
    .split(".")
    .reduce((acc: unknown, key) => (acc as Record<string, unknown>)?.[key], obj);
}

describe("openapi.yaml matches validateEventId's actual behavior", () => {
  // event_id is a u32 and validateEventId (src/middleware/validateEventId.ts)
  // accepts 0 — see "calls next() for a plain zero" in validateEventId.test.ts.
  it("documents the EventId path parameter as non-negative, not positive", () => {
    expect(get(spec, "components.parameters.EventId.schema.minimum")).toBe(0);
    expect(get(spec, "components.parameters.EventId.description")).toMatch(
      /non-negative integer/
    );
  });

  it("documents the shared InvalidEventId response with the real error message", () => {
    expect(get(spec, "components.responses.InvalidEventId.description")).toMatch(
      /non-negative integer/
    );
    expect(get(spec, "components.responses.InvalidEventId.content.application/json.example.error")).toBe(
      "event id must be a non-negative integer"
    );
  });

  it("documents the inline invalidEventId examples with the real error message", () => {
    const paths = spec.paths as Record<string, Record<string, unknown>>;

    for (const [routePath, route] of Object.entries(paths)) {
      const invalidEventIdExample = get(
        route,
        "get.responses.400.content.application/json.examples.invalidEventId.value.error"
      );
      if (invalidEventIdExample !== undefined) {
        expect(invalidEventIdExample, `in ${routePath}`).toBe(
          "event id must be a non-negative integer"
        );
      }
    }
  });
});

describe("openapi.yaml documents GET /api/admin's actual response shape", () => {
  it("matches getAdmin() returning a plain address string, not an object", async () => {
    vi.mocked(simulateContractCall).mockResolvedValue(
      "GABC1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF1234"
    );

    const admin = await getAdmin();
    expect(typeof admin).toBe("string");

    expect(get(spec, "paths./api/admin.get.responses.200.content.application/json.schema.properties.admin.type")).toBe(
      "string"
    );
  });
});

describe("openapi.yaml's Event schema matches what GET /api/events and GET /api/events/{id} actually return", () => {
  function buildApp() {
    const app = express();
    app.use("/api/events", eventsRouter);
    return app;
  }

  const RAW_EVENT = {
    id: 42,
    name: "Stellar Summit 2025",
    description: "Annual Stellar developer conference",
    venue: "San Francisco, CA",
    date_unix: 1751234567,
    funding_goal: 500000000000n,
    balance: 125000000000n,
    organizer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    status: ["Active"],
    image_url: "https://cdn.example.com/events/42/cover.jpg",
    tiers: [{ name: "General", price: 50000000n, supply_cap: 100, tickets_sold: 40 }],
  };

  it("GET /api/events returns date as an ISO string, not the integer the spec claims", async () => {
    vi.mocked(getIndexedEvents).mockReturnValue({ events: [], newestUpdatedAt: null });
    vi.mocked(getAllEvents).mockResolvedValue([RAW_EVENT]);

    const res = await request(buildApp()).get("/api/events");

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(typeof res.body.events[0].date).toBe("string");
    expect(get(spec, "components.schemas.EventSummary.properties.date.type")).toBe("string");
  });

  it("GET /api/events returns venue, not the spec's 'location' field", async () => {
    vi.mocked(getIndexedEvents).mockReturnValue({ events: [], newestUpdatedAt: null });
    vi.mocked(getAllEvents).mockResolvedValue([RAW_EVENT]);

    const res = await request(buildApp()).get("/api/events");

    expect(res.body.events[0].venue).toBe("San Francisco, CA");
    expect(get(spec, "components.schemas.EventSummary.properties.location")).toBeUndefined();
    expect(get(spec, "components.schemas.EventSummary.properties.venue")).toBeDefined();
  });

  it("GET /api/events/{id} returns organizer_address, not the spec's 'organizer' field", async () => {
    vi.mocked(getEventById).mockResolvedValue(RAW_EVENT);
    vi.mocked(getTiersByEventId).mockResolvedValue(RAW_EVENT.tiers);
    vi.mocked(getSponsorshipsByEventId).mockResolvedValue([
      { sponsor: "GSPONSOR1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF", amount: 1000000n },
    ]);

    const res = await request(buildApp()).get("/api/events/42");

    expect(res.body.organizer_address).toBe(RAW_EVENT.organizer);
    expect(res.body.organizer).toBeUndefined();
    expect(
      get(spec, "components.schemas.EventDetail.properties.organizer_address")
    ).toBeDefined();
    expect(get(spec, "components.schemas.EventDetail.properties.organizer")).toBeUndefined();
  });

  it("GET /api/events includes status, and the spec documents the status query param", async () => {
    vi.mocked(getIndexedEvents).mockReturnValue({ events: [], newestUpdatedAt: null });
    vi.mocked(getAllEvents).mockResolvedValue([RAW_EVENT]);

    const res = await request(buildApp()).get("/api/events");

    expect(res.body.events[0].status).toBe("Active");
    expect(get(spec, "components.schemas.EventSummary.properties.status")).toBeDefined();

    const params = (
      (
        (spec.paths as Record<string, Record<string, unknown>>)["/api/events"].get as Record<
          string,
          unknown
        >
      ).parameters as Array<Record<string, unknown>>
    );
    expect(params.find((p) => p.name === "status")).toBeDefined();
  });

  it("GET /api/events?status= rejects anything not Active/Ended/Cancelled, documented as a 400", async () => {
    const res = await request(buildApp()).get("/api/events?status=Deleted");

    expect(res.status).toBe(400);
    expect(get(spec, "paths./api/events.get.responses.400")).toBeDefined();
  });
});

describe("openapi.yaml documents GET /api/events's actual rate-limit response", () => {
  it("matches the real 429 body from eventsListLimiter", async () => {
    const app = express();
    app.get("/events", eventsListLimiter, (_req, res) => res.json([]));

    const requests = Array.from({ length: 21 }, () => request(app).get("/events"));
    const results = await Promise.all(requests);
    const throttled = results.find((r) => r.status === 429);

    expect(throttled, "none of the 21 requests were throttled").toBeDefined();
    expect(throttled!.body.error).toBe(
      get(spec, "paths./api/events.get.responses.429.content.application/json.example.error")
    );
  });
});

describe("openapi.yaml documents GET /api/events's organizer validation", () => {
  // src/routes/events.ts now rejects a malformed organizer with 400
  // (fixes #84); the spec still described the old "silently returns []"
  // behavior.
  it("no longer claims the organizer param is unvalidated", () => {
    expect(get(spec, "paths./api/events.get.parameters")).toBeDefined();
    const params = spec.paths as Record<string, Record<string, unknown>>;
    const organizerParam = (
      (params["/api/events"] as Record<string, unknown>).get as Record<
        string,
        unknown
      >
    ).parameters as Array<Record<string, unknown>>;
    const organizer = organizerParam.find((p) => p.name === "organizer");
    expect(organizer?.description).not.toMatch(/not validated/i);
    expect(organizer?.description).not.toMatch(/returns an empty array rather than an error/i);
  });

  it("documents the 400 response for a malformed organizer", () => {
    expect(
      get(
        spec,
        "paths./api/events.get.responses.400.content.application/json.examples.invalidOrganizer.value.error"
      )
    ).toBe("Invalid organizer address");
  });
});

describe("openapi.yaml documents POST /api/events/{id}/webhook's 400 as a validation error (#146)", () => {
  it("no longer points the 400 response at the InternalError component", () => {
    expect(
      get(spec, "paths./api/events/{id}/webhook.post.responses.400.$ref")
    ).toBeUndefined();
    expect(
      get(spec, "paths./api/events/{id}/webhook.post.responses.400.content.application/json.example.error")
    ).toBe("a valid HTTPS URL is required in the 'url' field");
  });
});

describe("openapi.yaml documents POST /api/events/{id}/image's 404 response", () => {
  // verifyOrganizer (src/middleware/verifyOrganizer.ts) looks up the event's
  // organizer before the upload even starts, and throws EventNotFoundError
  // for a nonexistent event id — which errorHandler.ts turns into a real
  // 404. imageService's own getEventById call is a second line of defense
  // for the same case. The spec never documented either path.
  it("has a 404 response, like the sibling notify endpoint does", () => {
    expect(
      get(spec, "paths./api/events/{id}/image.post.responses.404")
    ).toBeDefined();
  });
});

describe("openapi.yaml files the expired-timestamp example under verifyOrganizer's real status code", () => {
  it("verifyOrganizer actually returns 401, not 403, for an expired timestamp", async () => {
    // The check happens before any contract lookup, so no service mocking
    // beyond lib/stellar (above) is needed.
    const req = {
      params: { id: "1" },
      header(name: string) {
        const headers: Record<string, string> = {
          "x-organizer-address": "GA".padEnd(56, "A"),
          "x-organizer-signature": "deadbeef",
          "x-organizer-timestamp": String(Date.now() - 10 * 60 * 1000), // 10 min old
        };
        return headers[name.toLowerCase()];
      },
    } as unknown as Request;
    const res = {
      statusCode: 0,
      body: undefined as unknown,
      status(code: number) {
        res.statusCode = code;
        return res;
      },
      json(payload: unknown) {
        res.body = payload;
        return res;
      },
    } as unknown as Response & { statusCode: number; body: unknown };

    await verifyOrganizer(req, res, vi.fn());

    expect(res.statusCode).toBe(401);
    expect(
      get(
        spec,
        "paths./api/events/{id}/image.post.responses.401.content.application/json.examples.expired.value.error"
      )
    ).toBe((res.body as { error: string }).error);
    // And NOT filed under 403, where this example used to incorrectly live.
    expect(
      get(
        spec,
        "paths./api/events/{id}/image.post.responses.403.content.application/json.examples.expired"
      )
    ).toBeUndefined();
  });
});
