import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Networks } from "@stellar/stellar-sdk";

const REQUIRED_ENV = {
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  NOVA_EVENTS_CONTRACT_ID: "CABTSQOXHOOAFFWBPDIXAPAL7KKV76WFL3WLGBUH6SLJ7R2BO5YNWKFU",
};

async function loadConfig() {
  vi.resetModules();
  const mod = await import("./config");
  return mod.default;
}

describe("config.networkPassphrase", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv, ...REQUIRED_ENV };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("defaults to the testnet passphrase when unset", async () => {
    delete process.env.STELLAR_NETWORK_PASSPHRASE;

    const config = await loadConfig();

    expect(config.networkPassphrase).toBe(Networks.TESTNET);
  });

  it("uses STELLAR_NETWORK_PASSPHRASE when set", async () => {
    process.env.STELLAR_NETWORK_PASSPHRASE = Networks.PUBLIC;

    const config = await loadConfig();

    expect(config.networkPassphrase).toBe(Networks.PUBLIC);
  });
});

describe("config env passthrough", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv, ...REQUIRED_ENV };
    delete process.env.TRUST_PROXY;
    delete process.env.SHUTDOWN_TIMEOUT_MS;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("exposes TRUST_PROXY as trustProxyRaw", async () => {
    process.env.TRUST_PROXY = "2";

    const config = await loadConfig();

    expect(config.trustProxyRaw).toBe("2");
  });

  it("trustProxyRaw is undefined when TRUST_PROXY is unset", async () => {
    const config = await loadConfig();

    expect(config.trustProxyRaw).toBeUndefined();
  });

  it("defaults shutdownTimeoutMs to 30000", async () => {
    const config = await loadConfig();

    expect(config.shutdownTimeoutMs).toBe(30000);
  });

  it("parses SHUTDOWN_TIMEOUT_MS into shutdownTimeoutMs", async () => {
    process.env.SHUTDOWN_TIMEOUT_MS = "5000";

    const config = await loadConfig();

    expect(config.shutdownTimeoutMs).toBe(5000);
  });
});
