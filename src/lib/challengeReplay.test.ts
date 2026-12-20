import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";

const TEST_DB_PATH = path.join(
  os.tmpdir(),
  `novaevents-challenge-replay-test-${process.pid}.db`
);
process.env.INDEX_DB_PATH = TEST_DB_PATH;

import { getDb, _resetDbForTests } from "./db";
import {
  consumeSignedChallenge,
  pruneConsumedChallenges,
} from "./challengeReplay";
import { SIGNATURE_MAX_AGE_MS } from "./signatureAuth";

beforeEach(() => {
  _resetDbForTests();
  fs.rmSync(TEST_DB_PATH, { force: true });
});

afterEach(() => {
  _resetDbForTests();
  fs.rmSync(TEST_DB_PATH, { force: true });
});

describe("consumeSignedChallenge (#131)", () => {
  it("allows the first use of a challenge and rejects a replay", () => {
    expect(consumeSignedChallenge("GADDRESS", "novaevents:reindex:1000")).toBe(true);
    expect(consumeSignedChallenge("GADDRESS", "novaevents:reindex:1000")).toBe(false);
  });

  it("scopes challenges by address", () => {
    expect(consumeSignedChallenge("GADDRESS1", "message")).toBe(true);
    expect(consumeSignedChallenge("GADDRESS2", "message")).toBe(true);
  });

  it("prunes expired challenges", () => {
    const db = getDb();
    db.prepare(
      "INSERT INTO consumed_challenges (address, message, consumed_at) VALUES (?, ?, ?)"
    ).run("GOLD", "old-message", Date.now() - SIGNATURE_MAX_AGE_MS - 1000);

    pruneConsumedChallenges();

    expect(consumeSignedChallenge("GOLD", "old-message")).toBe(true);
  });
});
