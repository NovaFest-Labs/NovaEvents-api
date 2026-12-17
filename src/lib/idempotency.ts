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
       (idempotency_key, event_id, ticket_id, response_body, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(key, eventId, ticketId, JSON.stringify(responseBody), Date.now());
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
