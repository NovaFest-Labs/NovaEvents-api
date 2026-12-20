/**
 * Idempotency-key store for the ticket-purchase notify endpoint (#98).
 *
 * Keys are retained for IDEMPOTENCY_RETENTION_MS (default: 24 h).  After
 * that window the same key is treated as new and the email is re-sent.
 *
 * The backing store is the shared SQLite database so entries survive process
 * restarts within the retention window.
 */
import { getDb } from "./db";

export const IDEMPOTENCY_RETENTION_MS =
  Number(process.env.IDEMPOTENCY_RETENTION_MS) || 24 * 60 * 60 * 1000; // 24 h

/**
 * How long a "pending" claim may exist before it is considered abandoned and
 * can be reclaimed. A pending row is only used while the original request is
 * in flight (normally milliseconds), so this is a generous safety net.
 */
export const IDEMPOTENCY_CLAIM_TIMEOUT_MS =
  Number(process.env.IDEMPOTENCY_CLAIM_TIMEOUT_MS) || 60 * 1000;

const inFlight = new Map<string, Promise<unknown>>();

function scopeKey(key: string, eventId: number, ticketId: number): string {
  return JSON.stringify([key, eventId, ticketId]);
}

export interface IdempotencyRecord {
  idempotency_key: string;
  event_id: number;
  ticket_id: number;
  response_body: string;
  created_at: number;
}

/**
 * Returns the stored response for the given key+ticket scope if one exists
 * and is still within the retention window, otherwise returns null.
 */
export function lookupIdempotencyKey(
  key: string,
  eventId: number,
  ticketId: number
): IdempotencyRecord | null {
  const db = getDb();
  const cutoff = Date.now() - IDEMPOTENCY_RETENTION_MS;
  const row = db
    .prepare<[string, number, number, number]>(
      `SELECT idempotency_key, event_id, ticket_id, response_body, created_at
       FROM idempotency_keys
        WHERE idempotency_key = ?
          AND event_id = ?
          AND ticket_id = ?
          AND status = 'completed'
          AND created_at > ?`
     )
    .get(key, eventId, ticketId, cutoff) as IdempotencyRecord | undefined;
  return row ?? null;
}

/**
 * Stores a completed response so subsequent requests with the same key+ticket
 * scope within the retention window return it without re-sending the email.
 */
export function storeIdempotencyKey(
  key: string,
  eventId: number,
  ticketId: number,
  responseBody: unknown
): void {
  const db = getDb();
  db.prepare<[string, number, number, string, number]>(
    `INSERT OR IGNORE INTO idempotency_keys
       (idempotency_key, event_id, ticket_id, response_body, status, created_at)
     VALUES (?, ?, ?, ?, 'completed', ?)`
  ).run(key, eventId, ticketId, JSON.stringify(responseBody), Date.now());
}

/**
 * Atomically claims a key before the side effect (the email send) happens.
 * Returns true when this caller owns the claim; false when a completed or
 * pending claim already exists.
 */
export function claimIdempotencyKey(
  key: string,
  eventId: number,
  ticketId: number
): boolean {
  const db = getDb();
  const now = Date.now();

  db.prepare<[string, number, number, number]>(
    `DELETE FROM idempotency_keys
      WHERE idempotency_key = ?
        AND event_id = ?
        AND ticket_id = ?
        AND status = 'pending'
        AND created_at <= ?`
  ).run(key, eventId, ticketId, now - IDEMPOTENCY_CLAIM_TIMEOUT_MS);

  const result = db.prepare<[string, number, number, number]>(
    `INSERT OR IGNORE INTO idempotency_keys
       (idempotency_key, event_id, ticket_id, response_body, status, created_at)
     VALUES (?, ?, ?, '', 'pending', ?)`
  ).run(key, eventId, ticketId, now);

  return result.changes === 1;
}

/** Marks a claimed key as completed so later retries get the original result. */
export function completeIdempotencyKey(
  key: string,
  eventId: number,
  ticketId: number,
  responseBody: unknown
): void {
  const db = getDb();
  db.prepare<[string, string, number, number]>(
    `UPDATE idempotency_keys
        SET response_body = ?, status = 'completed'
      WHERE idempotency_key = ?
        AND event_id = ?
        AND ticket_id = ?
        AND status = 'pending'`
  ).run(JSON.stringify(responseBody), key, eventId, ticketId);
}

/** Releases a claim when the underlying operation fails, allowing a real retry. */
export function releaseIdempotencyKey(
  key: string,
  eventId: number,
  ticketId: number
): void {
  const db = getDb();
  db.prepare<[string, number, number]>(
    `DELETE FROM idempotency_keys
      WHERE idempotency_key = ?
        AND event_id = ?
        AND ticket_id = ?
        AND status = 'pending'`
  ).run(key, eventId, ticketId);
}

function parseCachedResponse<T>(record: IdempotencyRecord): T {
  return JSON.parse(record.response_body) as T;
}

async function waitForCompletedClaim<T>(
  key: string,
  eventId: number,
  ticketId: number
): Promise<T> {
  const deadline = Date.now() + IDEMPOTENCY_CLAIM_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const completed = lookupIdempotencyKey(key, eventId, ticketId);
    if (completed) return parseCachedResponse<T>(completed);
  }
  throw new Error("Timed out waiting for the in-flight idempotent request");
}

/**
 * Runs `operation` at most once per idempotency key. Concurrent callers share
 * the same promise instead of both performing the side effect.
 */
export async function withIdempotencyKey<T>(
  key: string,
  eventId: number,
  ticketId: number,
  operation: () => Promise<T>
): Promise<T> {
  const cached = lookupIdempotencyKey(key, eventId, ticketId);
  if (cached) return parseCachedResponse<T>(cached);

  const scope = scopeKey(key, eventId, ticketId);
  const pending = inFlight.get(scope);
  if (pending) return (await pending) as T;

  if (!claimIdempotencyKey(key, eventId, ticketId)) {
    const completed = lookupIdempotencyKey(key, eventId, ticketId);
    if (completed) return parseCachedResponse<T>(completed);
    return waitForCompletedClaim<T>(key, eventId, ticketId);
  }

  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const shared = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  void shared.catch(() => undefined);
  inFlight.set(scope, shared);

  try {
    const result = await operation();
    completeIdempotencyKey(key, eventId, ticketId, result);
    resolve(result);
    return result;
  } catch (err) {
    releaseIdempotencyKey(key, eventId, ticketId);
    reject(err);
    throw err;
  } finally {
    inFlight.delete(scope);
  }
}

/**
 * Deletes keys older than the retention window.  Call periodically to prevent
 * unbounded table growth (the indexer background loop is a reasonable place).
 */
export function pruneExpiredIdempotencyKeys(): void {
  const db = getDb();
  const cutoff = Date.now() - IDEMPOTENCY_RETENTION_MS;
  db.prepare<[number]>(
    "DELETE FROM idempotency_keys WHERE created_at <= ?"
  ).run(cutoff);
}
