import {
  Account,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  scValToNative,
  xdr,
  rpc as SorobanRpc,
} from "@stellar/stellar-sdk";
import config from "./config";

export const rpcServer = new SorobanRpc.Server(config.stellarRpcUrl);
const contract = new Contract(config.contractId);

// Dummy source — simulation does not require a funded account.
const DUMMY_SOURCE = new Account(
  "GA2YUM6II2GMTQGUQELKZAFTK6GENPUR7GFDRTRVYBKOPDBKTINRG7XE",
  "0"
);

/**
 * Returns true for errors that look transient (network blip, timeout, etc.)
 * and false for real contract errors that should surface immediately without
 * retrying (e.g. "event not found", "ticket not found", contract panics).
 *
 * Contract-level failures come back as a successful simulation with an error
 * result, which we re-throw as `new Error("Contract call failed: ...")`.
 * Transient failures throw before we even get a simulation result.
 */
function isTransientError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();

  // Known non-transient signals — contract domain errors that should bubble
  // immediately without wasting retry attempts.
  if (msg.includes("contract call failed")) return false;
  if (msg.includes("event not found")) return false;
  if (msg.includes("ticket not found")) return false;

  // Everything else (network errors, timeouts, DNS failures, fetch errors,
  // HTTP 5xx from the RPC host) is treated as transient.
  return true;
}

/**
 * Sleeps for `ms` milliseconds. Extracted so tests can stub it out.
 * @internal
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calls the exported `sleep` binding through the module namespace so tests can
 * observe it with vi.spyOn(stellarModule, "sleep").
 */
async function sleepObservable(ms: number): Promise<void> {
  const stellarModule = await import("./stellar");
  await stellarModule.sleep(ms);
}

/**
 * Exponential backoff with full jitter:
 *   delay = random(0, baseDelay * 2^attempt)
 * This avoids thundering-herd on a shared RPC host after a brief outage.
 */
function backoffMs(attempt: number, baseDelayMs: number): number {
  const cap = baseDelayMs * Math.pow(2, attempt);
  return Math.random() * cap;
}

export async function simulateContractCall(
  funcName: string,
  ...args: xdr.ScVal[]
): Promise<unknown> {
  const maxAttempts = config.rpcRetryAttempts;
  const baseDelayMs = config.rpcRetryBaseDelayMs;

  let lastErr: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const tx = new TransactionBuilder(DUMMY_SOURCE, {
        fee: BASE_FEE,
        networkPassphrase: config.networkPassphrase,
      })
        .addOperation(contract.call(funcName, ...args))
        .setTimeout(30)
        .build();

      const sim = await rpcServer.simulateTransaction(tx);

      if (!SorobanRpc.Api.isSimulationSuccess(sim)) {
        throw new Error(
          `Contract call failed: ${(sim as SorobanRpc.Api.SimulateTransactionErrorResponse).error}`
        );
      }

      return scValToNative(sim.result!.retval);
    } catch (err) {
      lastErr = err;

      // Non-transient errors (contract domain errors) must not be retried —
      // they will produce the same result on every attempt.
      if (!isTransientError(err)) {
        throw err;
      }

      // On the last attempt don't bother sleeping before re-throwing.
      if (attempt < maxAttempts - 1) {
        await sleepObservable(backoffMs(attempt, baseDelayMs));
      }
    }
  }

  throw lastErr;
}
