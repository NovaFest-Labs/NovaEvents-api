/**
 * Single-use tracking for signed-challenge authentication (#131).
 *
 * A valid signature plus timestamp was previously replayable for the whole
 * SIGNATURE_MAX_AGE_MS window. Every signed-challenge middleware now calls
 * consumeSignedChallenge() only after the signature is verified, so a captured
 * header set can't be reused.
 */
import { getDb } from "./db";
import { SIGNATURE_MAX_AGE_MS } from "./signatureAuth";

/** Deletes spent challenges that are older than the signature freshness window. */
export function pruneConsumedChallenges(): void {
  const db = getDb();
  const cutoff = Date.now() - SIGNATURE_MAX_AGE_MS;
  db.prepare<[number]>(
    "DELETE FROM consumed_challenges WHERE consumed_at <= ?"
  ).run(cutoff);
}

/**
 * Atomically marks `(address, message)` as used.
 * Returns true for the first use and false for a replay.
 */
export function consumeSignedChallenge(address: string, message: string): boolean {
  const db = getDb();
  pruneConsumedChallenges();

  const result = db.prepare<[string, string, number]>(
    `INSERT OR IGNORE INTO consumed_challenges (address, message, consumed_at)
     VALUES (?, ?, ?)`
  ).run(address, message, Date.now());

  return result.changes === 1;
}
