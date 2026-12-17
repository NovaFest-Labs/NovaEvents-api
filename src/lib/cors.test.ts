/**
 * Tests for issue #96 — config-driven CORS allow-list.
 *
 * We test the allow-list behaviour by exercising the config value directly
 * rather than spinning up the full Express app, which keeps the test fast
 * and free of external dependencies (Stellar RPC, S3, etc.).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

async function loadConfig() {
  vi.resetModules();
  const mod = await import("./config");
  return mod.default;
}

describe("config.allowedOrigins (#96)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns an empty array when ALLOWED_ORIGINS is unset", async () => {
    delete process.env.ALLOWED_ORIGINS;
    const config = await loadConfig();
    expect(config.allowedOrigins).toEqual([]);
  });

  it("returns an empty array when ALLOWED_ORIGINS is an empty string", async () => {
    process.env.ALLOWED_ORIGINS = "";
    const config = await loadConfig();
    expect(config.allowedOrigins).toEqual([]);
  });

  it("parses a single origin", async () => {
    process.env.ALLOWED_ORIGINS = "https://app.novaevents.xyz";
    const config = await loadConfig();
    expect(config.allowedOrigins).toEqual(["https://app.novaevents.xyz"]);
  });

  it("parses multiple comma-separated origins", async () => {
    process.env.ALLOWED_ORIGINS =
      "https://app.novaevents.xyz,http://localhost:3000,http://localhost:5173";
    const config = await loadConfig();
    expect(config.allowedOrigins).toEqual([
      "https://app.novaevents.xyz",
      "http://localhost:3000",
      "http://localhost:5173",
    ]);
  });

  it("strips whitespace around each origin", async () => {
    process.env.ALLOWED_ORIGINS =
      " https://app.novaevents.xyz , http://localhost:3000 ";
    const config = await loadConfig();
    expect(config.allowedOrigins).toEqual([
      "https://app.novaevents.xyz",
      "http://localhost:3000",
    ]);
  });
});

/**
 * Verify the CORS origin callback logic (the same logic used in src/index.ts).
 *
 * We replicate the callback inline here so the test is self-contained and
 * doesn't need to boot the full Express app.
 */
function makeCorsOriginCallback(allowedOrigins: string[]) {
  return function originCallback(
    requestOrigin: string | undefined,
    callback: (err: Error | null, allow?: boolean) => void
  ) {
    if (!requestOrigin) {
      callback(null, true);
      return;
    }
    if (allowedOrigins.includes(requestOrigin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  };
}

describe("CORS origin callback (#96)", () => {
  it("allows requests with no Origin header (non-browser clients)", () => {
    const cb = makeCorsOriginCallback(["https://app.novaevents.xyz"]);
    const result: { err: Error | null; allow?: boolean } = { err: null };
    cb(undefined, (err, allow) => {
      result.err = err;
      result.allow = allow;
    });
    expect(result.err).toBeNull();
    expect(result.allow).toBe(true);
  });

  it("allows a request whose Origin is in the allow-list", () => {
    const cb = makeCorsOriginCallback([
      "https://app.novaevents.xyz",
      "http://localhost:3000",
    ]);
    const result: { err: Error | null; allow?: boolean } = { err: null };
    cb("http://localhost:3000", (err, allow) => {
      result.err = err;
      result.allow = allow;
    });
    expect(result.err).toBeNull();
    expect(result.allow).toBe(true);
  });

  it("blocks a request whose Origin is NOT in the allow-list", () => {
    const cb = makeCorsOriginCallback(["https://app.novaevents.xyz"]);
    const result: { err: Error | null; allow?: boolean } = { err: null };
    cb("https://evil.example.com", (err, allow) => {
      result.err = err;
      result.allow = allow;
    });
    expect(result.err).toBeNull();
    expect(result.allow).toBe(false);
  });

  it("blocks all browser origins when the allow-list is empty", () => {
    const cb = makeCorsOriginCallback([]);
    const result: { err: Error | null; allow?: boolean } = { err: null };
    cb("https://any-origin.example.com", (err, allow) => {
      result.err = err;
      result.allow = allow;
    });
    expect(result.allow).toBe(false);
  });
});
