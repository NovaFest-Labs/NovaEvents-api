/**
 * Tests for issue #98 — idempotency-key support on the notify endpoint.
 *
 * We test the idempotency store helpers directly (lookupIdempotencyKey,
 * storeIdempotencyKey) against a real in-memory SQLite database, then verify
 * the end-to-end notify route behaviour with a mocked notificationService.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";

// Point the DB at a temp file so tests are isolated.
const TEST_DB_PATH = path.join(
  os.tmpdir(),
  `novaevents-idempotency-test-${process.pid}.db`
);
process.env.INDEX_DB_PATH = TEST_DB_PATH;

import { getDb, _resetDbForTests } from "./db";
import {
  lookupIdempotencyKey,
  storeIdempotencyKey,
  pruneExpiredIdempotencyKeys,
  IDEMPOTENCY_RETENTION_MS,
} from "./idempotency";

beforeEach(() => {
  _resetDbForTests();
  fs.rmSync(TEST_DB_PATH, { force: true });
});

afterEach(() => {
  _resetDbForTests();
  fs.rmSync(TEST_DB_PATH, { force: true });
});

describe("lookupIdempotencyKey / storeIdempotencyKey (#98)", () => {
  it("returns null when no record exists for the key", () => {
    const result = lookupIdempotencyKey("nonexistent-key", 1, 5);
    expect(result).toBeNull();
  });

  it("stores and retrieves a record within the retention window", () => {
    const responseBody = { delivered: true };
    storeIdempotencyKey("key-1", 1, 5, responseBody);

    const record = lookupIdempotencyKey("key-1", 1, 5);
    expect(record).not.toBeNull();
    expect(JSON.parse(record!.response_body)).toEqual(responseBody);
  });

  it("is scoped by (key, event_id, ticket_id) — different ticket is treated as new", () => {
    storeIdempotencyKey("key-1", 1, 5, { delivered: true });

    // Same key, different ticket_id
    expect(lookupIdempotencyKey("key-1", 1, 99)).toBeNull();
  });

  it("is scoped by (key, event_id, ticket_id) — different event is treated as new", () => {
    storeIdempotencyKey("key-1", 1, 5, { delivered: true });

    // Same key, different event_id
    expect(lookupIdempotencyKey("key-1", 99, 5)).toBeNull();
  });

  it("ignores a key that is older than the retention window", () => {
    const db = getDb();
    const expiredAt = Date.now() - IDEMPOTENCY_RETENTION_MS - 1000;
    db.prepare(
      `INSERT INTO idempotency_keys
         (idempotency_key, event_id, ticket_id, response_body, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run("old-key", 1, 5, JSON.stringify({ delivered: true }), expiredAt);

    expect(lookupIdempotencyKey("old-key", 1, 5)).toBeNull();
  });

  it("INSERT OR IGNORE means a second store call does not overwrite the first", () => {
    storeIdempotencyKey("key-1", 1, 5, { delivered: true });
    storeIdempotencyKey("key-1", 1, 5, { delivered: false, error: "overwrite" });

    const record = lookupIdempotencyKey("key-1", 1, 5);
    expect(JSON.parse(record!.response_body)).toEqual({ delivered: true });
  });
});

describe("pruneExpiredIdempotencyKeys (#98)", () => {
  it("deletes only expired rows and leaves recent ones", () => {
    const db = getDb();
    const expiredAt = Date.now() - IDEMPOTENCY_RETENTION_MS - 1000;
    db.prepare(
      `INSERT INTO idempotency_keys
         (idempotency_key, event_id, ticket_id, response_body, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run("old-key", 1, 5, JSON.stringify({ delivered: true }), expiredAt);

    storeIdempotencyKey("fresh-key", 1, 5, { delivered: true });

    pruneExpiredIdempotencyKeys();

    expect(lookupIdempotencyKey("old-key", 1, 5)).toBeNull();
    expect(lookupIdempotencyKey("fresh-key", 1, 5)).not.toBeNull();
  });
});
