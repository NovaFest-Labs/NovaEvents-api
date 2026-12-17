/**
 * Webhook delivery service for issue #97.
 *
 * Organizers can register a webhook URL for their event.  When a ticket
 * purchase notification is processed the server POSTs a small JSON payload
 * to that URL, signed with HMAC-SHA256 so receivers can verify authenticity.
 *
 * ## Payload shape
 * ```json
 * {
 *   "event_id": 1,
 *   "ticket_id": 5,
 *   "buyer_address": "GABC...",
 *   "timestamp": 1720000000000
 * }
 * ```
 *
 * ## Signature scheme
 * The server signs the raw JSON payload bytes with HMAC-SHA256 using a
 * per-organizer secret stored alongside the webhook URL.  The signature is
 * sent in the `X-NovaEvents-Signature` header as a hex string:
 *
 *   X-NovaEvents-Signature: sha256=<hex_digest>
 *
 * Receivers compute `HMAC-SHA256(secret, raw_body)` and compare it to the
 * value in the header to verify the payload was not tampered with.
 */
import crypto from "crypto";
import { getDb } from "../lib/db";
import { logger } from "../lib/logger";

export interface WebhookPayload {
  event_id: number;
  ticket_id: number;
  buyer_address: string;
  timestamp: number;
}

export interface WebhookRecord {
  event_id: number;
  url: string;
  secret: string;
  created_at: number;
}

// ---------------------------------------------------------------------------
// DB helpers — the webhooks table is created lazily alongside the index DB.
// ---------------------------------------------------------------------------

function ensureWebhooksTable(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_webhooks (
      event_id INTEGER PRIMARY KEY,
      url TEXT NOT NULL,
      secret TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Registers (or replaces) a webhook URL for an event.  Returns the generated
 * HMAC secret that the organizer should store securely.
 */
export function registerWebhook(
  eventId: number,
  url: string
): { secret: string } {
  ensureWebhooksTable();
  const secret = crypto.randomBytes(32).toString("hex");
  const db = getDb();
  db.prepare<[number, string, string, number]>(
    `INSERT INTO event_webhooks (event_id, url, secret, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(event_id) DO UPDATE SET url=excluded.url, secret=excluded.secret, created_at=excluded.created_at`
  ).run(eventId, url, secret, Date.now());
  return { secret };
}

/**
 * Returns the registered webhook for an event, or null if none exists.
 */
export function getWebhook(eventId: number): WebhookRecord | null {
  ensureWebhooksTable();
  const db = getDb();
  const row = db
    .prepare<[number]>(
      "SELECT event_id, url, secret, created_at FROM event_webhooks WHERE event_id = ?"
    )
    .get(eventId) as WebhookRecord | undefined;
  return row ?? null;
}

/**
 * Deletes a registered webhook for an event.
 */
export function deleteWebhook(eventId: number): void {
  ensureWebhooksTable();
  const db = getDb();
  db.prepare<[number]>("DELETE FROM event_webhooks WHERE event_id = ?").run(
    eventId
  );
}

/**
 * Builds the HMAC-SHA256 signature for a payload.
 *
 * @param secret  Hex-encoded secret returned by registerWebhook.
 * @param body    Raw JSON string to be POSTed.
 * @returns       `sha256=<hex_digest>`
 */
export function signWebhookPayload(secret: string, body: string): string {
  const digest = crypto
    .createHmac("sha256", Buffer.from(secret, "hex"))
    .update(body)
    .digest("hex");
  return `sha256=${digest}`;
}

/**
 * Verifies a webhook signature.  Constant-time comparison to prevent timing
 * attacks.
 */
export function verifyWebhookSignature(
  secret: string,
  body: string,
  signature: string
): boolean {
  const expected = signWebhookPayload(secret, body);
  try {
    return crypto.timingSafeEqual(
      Buffer.from(expected),
      Buffer.from(signature)
    );
  } catch {
    return false;
  }
}

/**
 * Delivers the webhook payload to the registered URL.  Failure is logged but
 * never thrown — webhook delivery must not affect the notify endpoint's 202
 * response.
 */
export async function deliverWebhook(
  eventId: number,
  payload: WebhookPayload
): Promise<void> {
  const webhook = getWebhook(eventId);
  if (!webhook) return;

  const body = JSON.stringify(payload);
  const signature = signWebhookPayload(webhook.secret, body);

  try {
    const res = await fetch(webhook.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-NovaEvents-Signature": signature,
      },
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      logger.error(
        { eventId, webhookUrl: webhook.url, status: res.status },
        "Webhook delivery failed with non-2xx status"
      );
    }
  } catch (err) {
    logger.error(
      { eventId, webhookUrl: webhook.url, err },
      "Webhook delivery error"
    );
  }
}
