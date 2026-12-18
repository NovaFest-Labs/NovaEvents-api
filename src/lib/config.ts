import path from "path";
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
  // #96: explicit CORS origin allow-list (comma-separated URLs).
  // Defaults to empty string — no origin is allowed unless ALLOWED_ORIGINS is set.
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  // #119: raw TRUST_PROXY value, resolved by lib/trustProxy.ts in index.ts
  trustProxyRaw: process.env.TRUST_PROXY,
  // #118: graceful-shutdown drain timeout in ms (default: 30000)
  shutdownTimeoutMs: Number(process.env.SHUTDOWN_TIMEOUT_MS) || 30_000,
  // The values below are exposed as getters (not snapshots) so tests can stub
  // process.env after this module has been imported.
  // S3-compatible storage config, consumed by src/lib/s3.ts.
  get s3Region() {
    return process.env.S3_REGION ?? "auto";
  },
  get s3Endpoint() {
    return process.env.S3_ENDPOINT;
  },
  get s3AccessKeyId() {
    return process.env.S3_ACCESS_KEY_ID;
  },
  get s3SecretAccessKey() {
    return process.env.S3_SECRET_ACCESS_KEY;
  },
  get s3BucketName() {
    return process.env.S3_BUCKET_NAME;
  },
  // Transactional email config, consumed by src/lib/email.ts.
  get resendApiKey() {
    return process.env.RESEND_API_KEY;
  },
  get emailFromAddress() {
    return process.env.EMAIL_FROM_ADDRESS;
  },
  // Indexer config, consumed by src/services/indexer.ts and src/lib/db.ts.
  get indexSyncIntervalMs() {
    return Number(process.env.INDEX_SYNC_INTERVAL_MS) || 30000;
  },
  get indexerDisabled() {
    const v = process.env.INDEXER_DISABLED;
    return v === "1" || v?.toLowerCase() === "true";
  },
  get indexDbPath() {
    return process.env.INDEX_DB_PATH || path.join(process.cwd(), "data", "index.db");
  },
  get s3PublicUrlBase() {
    return process.env.S3_PUBLIC_URL_BASE;
  },
} as const;

export default config;
