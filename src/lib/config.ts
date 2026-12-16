import { Networks } from "@stellar/stellar-sdk";

const config = {
  // Non-null assertions are safe because src/index.ts validates REQUIRED_ENV
  // (including STELLAR_RPC_URL and NOVA_EVENTS_CONTRACT_ID) at startup and exits if missing.
  stellarRpcUrl: process.env.STELLAR_RPC_URL!,
  contractId: process.env.NOVA_EVENTS_CONTRACT_ID!,
  networkPassphrase: process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET,
  port: Number(process.env.PORT ?? 3001),
  // #94: retry-with-backoff for transient Soroban RPC failures
  rpcRetryAttempts: Number(process.env.RPC_RETRY_ATTEMPTS ?? 3),
  rpcRetryBaseDelayMs: Number(process.env.RPC_RETRY_BASE_DELAY_MS ?? 200),
} as const;

export default config;
