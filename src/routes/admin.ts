import { Router, Request, Response, NextFunction } from "express";
import { getAdmin } from "../services/adminService";
import { runIndexOnce } from "../services/indexer";
import { SIGNATURE_MAX_AGE_MS, verifyEd25519Signature } from "../lib/signatureAuth";
import { consumeSignedChallenge } from "../lib/challengeReplay";
import { logger } from "../lib/logger";

const router = Router();

/** The challenge message an admin must sign to authenticate a reindex request. */
export function buildReindexChallengeMessage(timestamp: number): string {
  return `novaevents:reindex:${timestamp}`;
}

export class AdminAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = "AdminAuthError";
    this.status = status;
  }
}

/**
 * Verifies that the caller is the on-chain admin by requiring them to sign a
 * challenge with their Stellar admin keypair:
 *
 *   x-admin-address:   the admin's Stellar public key (G...)
 *   x-admin-timestamp: ms since epoch when the signature was created
 *   x-admin-signature: base64 ed25519 signature of
 *                      `novaevents:reindex:<timestamp>`
 *
 * The address is cross-checked against the on-chain admin so a valid
 * signature from the wrong wallet is still rejected.
 */
async function verifyAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const address = req.header("x-admin-address");
    const signature = req.header("x-admin-signature");
    const timestampHeader = req.header("x-admin-timestamp");

    if (!address || !signature || !timestampHeader) {
      throw new AdminAuthError(
        "Missing admin authentication headers (x-admin-address, x-admin-signature, x-admin-timestamp)."
      );
    }

    const timestamp = Number(timestampHeader);
    if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > SIGNATURE_MAX_AGE_MS) {
      throw new AdminAuthError("Signature timestamp is missing, invalid, or expired.");
    }

    const onChainAdmin = await getAdmin();
    if (onChainAdmin !== address) {
      throw new AdminAuthError("Caller is not the on-chain admin.", 403);
    }

    const message = buildReindexChallengeMessage(timestamp);
    if (!verifyEd25519Signature(address, message, signature)) {
      throw new AdminAuthError("Invalid admin signature.", 403);
    }

    if (!consumeSignedChallenge(address, message)) {
      throw new AdminAuthError("Signature challenge has already been used.");
    }

    next();
  } catch (err) {
    if (err instanceof AdminAuthError) {
      res.status(err.status).json({ error: err.message });
    } else {
      next(err);
    }
  }
}

/**
 * GET /api/admin
 * Returns the on-chain admin address.
 */
router.get("/", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const admin = await getAdmin();
    res.json({ admin });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/admin/reindex
 *
 * Forces an immediate index run. The request blocks until runIndexOnce()
 * completes so the caller gets confirmation the index has been refreshed
 * before the response arrives. Requires admin authentication via signed
 * Stellar challenge headers.
 *
 * Choice: synchronous (200 on completion) rather than 202/background, so
 * operators get definitive confirmation the cache was refreshed and can
 * immediately query /api/events knowing the index is fresh.
 */
router.post("/reindex", verifyAdmin, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    await runIndexOnce();
    logger.info("manual reindex triggered via POST /api/admin/reindex");
    res.json({ reindexed: true });
  } catch (err) {
    next(err);
  }
});

export default router;
