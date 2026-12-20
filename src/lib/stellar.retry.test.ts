/**
 * Tests for issue #94 — retry-with-backoff for transient Soroban RPC failures.
 *
 * We test the retry logic by directly mocking the rpc.Server class so
 * simulateTransaction can be controlled per-test, and by stubbing `sleep`
 * so tests run instantly.
 *
 * Key invariants verified:
 *   - A client that fails twice then succeeds → success (retried)
 *   - A client that always fails with a contract error → no retry, throws immediately
 *   - A client that always times out → throws after rpcRetryAttempts attempts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── mock config to use 3 attempts and 0 base delay (fast tests) ──────────────
vi.mock("./config", () => ({
  default: {
    stellarRpcUrl: "https://soroban-testnet.stellar.org",
    contractId: "CABTSQOXHOOAFFWBPDIXAPAL7KKV76WFL3WLGBUH6SLJ7R2BO5YNWKFU",
    networkPassphrase: "Test SDF Network ; September 2015",
    port: 3001,
    rpcRetryAttempts: 3,
    rpcRetryBaseDelayMs: 0,
  },
}));

// ── shared mock for simulateTransaction so we can control it per-test ─────────
const { mockSimulateTransaction } = vi.hoisted(() => ({
  mockSimulateTransaction: vi.fn(),
}));

vi.mock("@stellar/stellar-sdk", () => {
  class FakeServer {
    simulateTransaction = mockSimulateTransaction;
  }
  class FakeContract {
    call = vi.fn().mockReturnValue({});
  }
  class FakeAccount {
    constructor(_id: string, _seq: string) {}
  }
  class FakeTransactionBuilder {
    addOperation() { return this; }
    setTimeout() { return this; }
    build() { return { tx: true }; }
  }
  return {
    Account: FakeAccount,
    BASE_FEE: "100",
    Contract: FakeContract,
    TransactionBuilder: FakeTransactionBuilder,
    scValToNative: vi.fn().mockReturnValue({ id: 1, name: "Mocked" }),
    xdr: { ScVal: { scvU32: vi.fn().mockReturnValue({}) } },
    rpc: {
      Server: FakeServer,
      Api: {
        isSimulationSuccess: (sim: unknown) =>
          sim !== null &&
          typeof sim === "object" &&
          "result" in (sim as object) &&
          (sim as { result: unknown }).result !== undefined,
      },
    },
    Networks: { TESTNET: "Test SDF Network ; September 2015" },
    StrKey: { isValidEd25519PublicKey: () => false },
  };
});

// Import after mocks are set up
import * as stellarModule from "./stellar";
import { simulateContractCall } from "./stellar";

describe("simulateContractCall retry-with-backoff (issue #94)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockSimulateTransaction.mockReset();
    // #136: spy on the exported sleep binding. simulateContractCall reaches it
    // through the module namespace, so this spy observes every backoff delay.
    vi.spyOn(stellarModule, "sleep");
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves on the first attempt when RPC succeeds immediately", async () => {
    mockSimulateTransaction.mockResolvedValueOnce({ result: { retval: {} } });

    const result = await simulateContractCall("get_event");

    expect(mockSimulateTransaction).toHaveBeenCalledTimes(1);
    expect(result).toBeDefined();
  });

  it("retries on transient errors and succeeds on the third attempt", async () => {
    const transient = new Error("fetch failed: network error");
    mockSimulateTransaction
      .mockRejectedValueOnce(transient)
      .mockRejectedValueOnce(transient)
      .mockResolvedValueOnce({ result: { retval: {} } });

    const resultPromise = simulateContractCall("get_event");
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(mockSimulateTransaction).toHaveBeenCalledTimes(3);
    expect(result).toBeDefined();
    // The backoff delay genuinely runs between the two retries.
    expect(stellarModule.sleep).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does NOT retry when the contract returns a domain error (event not found)", async () => {
    // A failed simulation is detected by isSimulationSuccess returning false,
    // which our code converts to: throw new Error("Contract call failed: ...")
    // isTransientError sees "contract call failed" and stops immediately.
    mockSimulateTransaction.mockResolvedValue({ error: "event not found" });

    await expect(simulateContractCall("get_event")).rejects.toThrow("Contract call failed");

    expect(mockSimulateTransaction).toHaveBeenCalledTimes(1);
  });

  it("does NOT retry when a thrown error is already marked as a contract failure", async () => {
    const contractErr = new Error("Contract call failed: HostError: event not found");
    mockSimulateTransaction.mockRejectedValue(contractErr);

    await expect(simulateContractCall("get_event")).rejects.toBe(contractErr);

    expect(mockSimulateTransaction).toHaveBeenCalledTimes(1);
  });

  it("throws the last error after exhausting all retry attempts on persistent transient errors", async () => {
    const timeoutErr = new Error("request timed out");
    mockSimulateTransaction.mockRejectedValue(timeoutErr);

    const result = expect(simulateContractCall("get_event")).rejects.toBe(timeoutErr);
    await vi.runAllTimersAsync();
    await result;

    // rpcRetryAttempts=3 from mocked config
    expect(mockSimulateTransaction).toHaveBeenCalledTimes(3);
  });

  it("does not sleep after the final failed attempt", async () => {
    mockSimulateTransaction.mockRejectedValue(new Error("connection refused"));

    const result = expect(simulateContractCall("get_event")).rejects.toThrow();
    await vi.runAllTimersAsync();
    await result;

    expect(mockSimulateTransaction).toHaveBeenCalledTimes(3);
    // Two retries → two sleeps, and none after the final failed attempt.
    expect(stellarModule.sleep).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
