/**
 * Tests that /health is exempt from the global rate limiter.
 *
 * Rather than importing src/index.ts (which calls process.exit when env vars
 * are absent), we spin up a minimal Express app that mirrors the exact
 * middleware ordering used in production:
 *
 *   app.get("/health", ...)        ← registered BEFORE globalLimiter
 *   app.use(globalLimiter)
 *   app.get("/api/other", ...)     ← subject to the limiter
 *
 * This lets us verify that /health always returns 200 even after the limit
 * has been exhausted, without touching process.env or the real DB/RPC.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import { globalLimiter } from "../middleware/rateLimiter";

vi.mock("../services/indexer", () => ({
  getLastSyncedAt: vi.fn(),
}));

import { getLastSyncedAt } from "../services/indexer";

function buildApp(lastSyncedAt: number | null = null) {
  vi.mocked(getLastSyncedAt).mockReturnValue(lastSyncedAt);

  const app = express();

  // /health comes BEFORE the global limiter — mirrors src/index.ts
  app.get("/health", async (_req, res) => {
    // Imported per-request so tests can stub env vars and vi.resetModules()
    // before the handler runs; mirrors src/index.ts reading config.*.
    const config = (await import("../lib/config")).default;
    const ts = getLastSyncedAt();
    res.json({
      status: "ok",
      indexer_last_synced_at: ts !== null ? new Date(ts).toISOString() : null,
      network: config.stellarRpcUrl,
      contractId: config.contractId,
    });
  });

  app.use(globalLimiter);

  // A regular API route subject to the limiter
  app.get("/api/other", (_req, res) => {
    res.json({ data: "some data" });
  });

  return app;
}

describe("GET /health — rate-limit exemption", () => {
  it("responds 200 after exceeding the global rate limit", async () => {
    const app = buildApp();

    // Exhaust the limit (100 req / 15 min) on the regular route
    const limitRequests = Array.from({ length: 101 }, () =>
      request(app).get("/api/other")
    );
    const limitResults = await Promise.all(limitRequests);

    // At least one request should have been throttled, confirming the limiter works
    expect(limitResults.some((r) => r.status === 429)).toBe(true);

    // /health must still respond 200 — it is not behind the limiter
    const healthRes = await request(app).get("/health");
    expect(healthRes.status).toBe(200);
    expect(healthRes.body).toMatchObject({ status: "ok" });
  });
});

describe("GET /health — indexer_last_synced_at field", () => {
  it("returns null for indexer_last_synced_at when the indexer has not run yet", async () => {
    const app = buildApp(null);
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("indexer_last_synced_at", null);
  });

  it("returns an ISO timestamp for indexer_last_synced_at after a successful index run", async () => {
    const now = Date.now();
    const app = buildApp(now);
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.indexer_last_synced_at).toBe(new Date(now).toISOString());
  });

  it("updates indexer_last_synced_at when getLastSyncedAt returns a new value", async () => {
    const t1 = 1700000000000;
    const t2 = 1700000060000;

    const app1 = buildApp(t1);
    const res1 = await request(app1).get("/health");
    expect(res1.body.indexer_last_synced_at).toBe(new Date(t1).toISOString());

    const app2 = buildApp(t2);
    const res2 = await request(app2).get("/health");
    expect(res2.body.indexer_last_synced_at).toBe(new Date(t2).toISOString());
  });
});

describe("GET /health — configured env fields", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reflects STELLAR_RPC_URL and NOVA_EVENTS_CONTRACT_ID via config", async () => {
    vi.stubEnv("STELLAR_RPC_URL", "https://soroban-testnet.stellar.org");
    vi.stubEnv(
      "NOVA_EVENTS_CONTRACT_ID",
      "CABTSQOXHOOAFFWBPDIXAPAL7KKV76WFL3WLGBUH6SLJ7R2BO5YNWKFU"
    );
    vi.resetModules();

    const app = buildApp();
    const res = await request(app).get("/health");

    expect(res.status).toBe(200);
    expect(res.body.network).toBe("https://soroban-testnet.stellar.org");
    expect(res.body.contractId).toBe(
      "CABTSQOXHOOAFFWBPDIXAPAL7KKV76WFL3WLGBUH6SLJ7R2BO5YNWKFU"
    );
  });
});
