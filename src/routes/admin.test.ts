/**
 * Tests for the admin router:
 *   GET  /api/admin           — returns on-chain admin address (no auth required)
 *   POST /api/admin/reindex   — triggers runIndexOnce(); requires admin auth
 *
 * All external dependencies (stellar, indexer) are mocked so the test suite
 * stays hermetic with no real RPC or database calls.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { Keypair } from "@stellar/stellar-sdk";

vi.mock("../lib/stellar", () => ({ simulateContractCall: vi.fn() }));
vi.mock("../services/adminService", () => ({ getAdmin: vi.fn() }));
vi.mock("../services/indexer", () => ({
  runIndexOnce: vi.fn(),
  getLastSyncedAt: vi.fn(),
}));
vi.mock("../lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

import { getAdmin } from "../services/adminService";
import { runIndexOnce } from "../services/indexer";
import adminRouter, { buildReindexChallengeMessage } from "./admin";

const mockGetAdmin = vi.mocked(getAdmin);
const mockRunIndexOnce = vi.mocked(runIndexOnce);

// A deterministic test keypair (not a real admin key)
const ADMIN_KEYPAIR = Keypair.random();
const ADMIN_ADDRESS = ADMIN_KEYPAIR.publicKey();

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/admin", adminRouter);
  return app;
}

/** Build valid admin auth headers for the reindex endpoint. */
let timestampOffset = 0;

function adminHeaders(timestamp = Date.now() + timestampOffset++) {
  const message = buildReindexChallengeMessage(timestamp);
  const signature = ADMIN_KEYPAIR.sign(Buffer.from(message)).toString("base64");
  return {
    "x-admin-address": ADMIN_ADDRESS,
    "x-admin-timestamp": String(timestamp),
    "x-admin-signature": signature,
  };
}

describe("GET /api/admin", () => {
  beforeEach(() => {
    mockGetAdmin.mockReset();
  });

  it("returns the on-chain admin address", async () => {
    mockGetAdmin.mockResolvedValue(ADMIN_ADDRESS);

    const res = await request(buildApp()).get("/api/admin");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ admin: ADMIN_ADDRESS });
  });

  it("propagates errors from getAdmin() to the error handler", async () => {
    mockGetAdmin.mockRejectedValue(new Error("RPC down"));

    const app = buildApp();
    // Attach a simple error handler so the test app doesn't crash
    app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: "Internal server error" });
    });

    const res = await request(app).get("/api/admin");
    expect(res.status).toBe(500);
  });
});

describe("POST /api/admin/reindex", () => {
  beforeEach(() => {
    mockGetAdmin.mockReset();
    mockRunIndexOnce.mockReset();
  });

  it("returns 401 when auth headers are missing", async () => {
    const res = await request(buildApp()).post("/api/admin/reindex");

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/missing admin authentication headers/i);
  });

  it("returns 401 when the timestamp is expired", async () => {
    const expiredTimestamp = Date.now() - 10 * 60 * 1000; // 10 min ago
    const headers = adminHeaders(expiredTimestamp);

    const res = await request(buildApp())
      .post("/api/admin/reindex")
      .set(headers);

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/expired/i);
  });

  it("returns 403 when the address does not match the on-chain admin", async () => {
    mockGetAdmin.mockResolvedValue("GDIFFERENT" + "A".repeat(46)); // different admin
    const headers = adminHeaders();

    const res = await request(buildApp())
      .post("/api/admin/reindex")
      .set(headers);

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/not the on-chain admin/i);
  });

  it("returns 403 when the signature is invalid", async () => {
    mockGetAdmin.mockResolvedValue(ADMIN_ADDRESS);
    const timestamp = Date.now();

    const res = await request(buildApp())
      .post("/api/admin/reindex")
      .set({
        "x-admin-address": ADMIN_ADDRESS,
        "x-admin-timestamp": String(timestamp),
        "x-admin-signature": Buffer.from("badsig").toString("base64"),
      });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/invalid admin signature/i);
  });

  it("calls runIndexOnce() and responds 200 with { reindexed: true } on success", async () => {
    mockGetAdmin.mockResolvedValue(ADMIN_ADDRESS);
    mockRunIndexOnce.mockResolvedValue(undefined);

    const res = await request(buildApp())
      .post("/api/admin/reindex")
      .set(adminHeaders());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reindexed: true });
    expect(mockRunIndexOnce).toHaveBeenCalledOnce();
  });

  it("propagates runIndexOnce() errors to the error handler", async () => {
    mockGetAdmin.mockResolvedValue(ADMIN_ADDRESS);
    mockRunIndexOnce.mockRejectedValue(new Error("RPC error during reindex"));

    const app = buildApp();
    app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: "Internal server error" });
    });

    const res = await request(app)
      .post("/api/admin/reindex")
      .set(adminHeaders());

    expect(res.status).toBe(500);
    expect(mockRunIndexOnce).toHaveBeenCalledOnce();
  });
});
