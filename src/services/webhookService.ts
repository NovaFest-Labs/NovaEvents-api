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
import * as dns from "node:dns/promises";
import * as https from "node:https";
import net from "node:net";
import type { LookupAddress } from "node:dns";
import type { RequestOptions as HttpsRequestOptions } from "node:https";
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

export class WebhookUrlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookUrlValidationError";
  }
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
export async function registerWebhook(
  eventId: number,
  url: string
): Promise<{ secret: string }> {
  const { url: validatedUrl } = await resolvePublicWebhookTarget(url);
  ensureWebhooksTable();
  const secret = crypto.randomBytes(32).toString("hex");
  const db = getDb();
  db.prepare<[number, string, string, number]>(
    `INSERT INTO event_webhooks (event_id, url, secret, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(event_id) DO UPDATE SET url=excluded.url, secret=excluded.secret, created_at=excluded.created_at`
  ).run(eventId, validatedUrl.href, secret, Date.now());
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

  let target: { url: URL; address: LookupAddress };
  try {
    target = await resolvePublicWebhookTarget(webhook.url);
  } catch (err) {
    logger.error(
      { eventId, webhookUrl: webhook.url, err },
      "Webhook delivery blocked because its URL is not publicly reachable"
    );
    return;
  }

  const body = JSON.stringify(payload);
  const signature = signWebhookPayload(webhook.secret, body);

  try {
    const status = await postWebhook(target.url, target.address, body, signature);
    if (status < 200 || status >= 300) {
      logger.error(
        { eventId, webhookUrl: webhook.url, status },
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

async function resolvePublicWebhookTarget(
  value: string
): Promise<{ url: URL; address: LookupAddress }> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new WebhookUrlValidationError("a valid HTTPS URL is required");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:" ||
    !hostname ||
    url.username ||
    url.password
  ) {
    throw new WebhookUrlValidationError(
      "webhook URL must use HTTPS and cannot include credentials"
    );
  }

  let addresses: LookupAddress[];
  const literalFamily = net.isIP(hostname);
  if (literalFamily) {
    addresses = [{ address: hostname, family: literalFamily }];
  } else {
    try {
      addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new WebhookUrlValidationError(
        "webhook URL hostname must resolve to a public IP address"
      );
    }
  }

  if (
    !addresses.length ||
    addresses.some(({ address }) => !isPublicAddress(address))
  ) {
    throw new WebhookUrlValidationError(
      "webhook URL must resolve only to public IP addresses"
    );
  }

  return { url, address: addresses[0] };
}

function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
      (a === 198 &&
        (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }

  if (family === 6) {
    const words = address.split(":");
    const first = Number.parseInt(words[0] || "0", 16);
    const second = Number.parseInt(words[1] || "0", 16);
    return (
      first >= 0x2000 &&
      first <= 0x3fff &&
      !(first === 0x2001 && second <= 0x01ff) &&
      !(first === 0x2001 && second === 0x0db8) &&
      first !== 0x2002 &&
      !(first === 0x3fff && second <= 0x000f)
    );
  }

  return false;
}

function postWebhook(
  url: URL,
  address: LookupAddress,
  body: string,
  signature: string
): Promise<number> {
  return new Promise((resolve, reject) => {
    const lookup: NonNullable<HttpsRequestOptions["lookup"]> = (
      _hostname,
      options,
      callback
    ) => {
      if (typeof options === "object" && options.all) {
        callback(null, [address]);
      } else {
        callback(null, address.address, address.family);
      }
    };

    const request = https.request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-NovaEvents-Signature": signature,
        },
        lookup,
      },
      (response) => {
        response.on("error", reject);
        response.on("end", () => resolve(response.statusCode ?? 0));
        response.resume();
      }
    );

    request.setTimeout(5000, () => {
      request.destroy(new Error("Webhook delivery timed out"));
    });
    request.on("error", reject);
    request.end(body);
  });
}
