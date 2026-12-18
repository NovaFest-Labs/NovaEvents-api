import dotenv from "dotenv";
dotenv.config();

import http from "http";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import config from "./lib/config";
import eventsRouter, { organizersRouter } from "./routes/events";
import adminRouter from "./routes/admin";
import docsRouter from "./routes/docs";
import metricsRouter from "./routes/metrics";
import { errorHandler } from "./middleware/errorHandler";
import { globalLimiter } from "./middleware/rateLimiter";
import { metricsCollector } from "./middleware/metricsCollector";
import { rpcServer } from "./lib/stellar";
import { checkRpcHealth } from "./lib/rpcHealth";
import { requestLogger } from "./middleware/logger";
import { logger } from "./lib/logger";
import { setupGracefulShutdown } from "./gracefulShutdown";
import { resolveTrustProxy } from "./lib/trustProxy";

// start indexer if enabled
import { startIndexer, stopIndexer, getLastSyncedAt } from "./services/indexer";

const REQUIRED_ENV = [
  "STELLAR_RPC_URL",
  "NOVA_EVENTS_CONTRACT_ID",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_BUCKET_NAME",
];
const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
if (missing.length > 0) {
  logger.error({ missing }, `Missing required env vars: ${missing.join(", ")}`);
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 3001;

// Without this, req.ip (and every rate limiter keyed on it) resolves to
// the reverse proxy's own address for every request, since Express
// ignores X-Forwarded-For by default. See lib/trustProxy.ts.
app.set("trust proxy", resolveTrustProxy(process.env.TRUST_PROXY));

app.use(helmet());

// #96: config-driven CORS allow-list.  Only origins listed in ALLOWED_ORIGINS
// (comma-separated) receive the Access-Control-Allow-Origin header.  An empty
// allow-list means no browser origin is whitelisted (safe default for prod).
app.use(
  cors({
    origin(requestOrigin, callback) {
      // Non-browser requests (curl, server-to-server) have no Origin header —
      // allow them through so REST clients and health probes keep working.
      if (!requestOrigin) {
        callback(null, true);
        return;
      }
      if (config.allowedOrigins.includes(requestOrigin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
  })
);

app.use(express.json());

const startedAt = Date.now();
const RPC_HEALTH_TIMEOUT_MS = 3000;

// Register /health BEFORE the global rate limiter so that load-balancer and
// uptime-monitor probes are never throttled.
app.get("/health", async (_req, res) => {
  const staticFields = {
    version: process.env.npm_package_version ?? "unknown",
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    network: process.env.STELLAR_RPC_URL,
    contractId: process.env.NOVA_EVENTS_CONTRACT_ID,
  };

  const rpcReachable = await checkRpcHealth(rpcServer, RPC_HEALTH_TIMEOUT_MS);
  const indexerLastSyncedAt = getLastSyncedAt();
  const healthBody = {
    status: rpcReachable ? "ok" : "error",
    rpcReachable,
    indexer_last_synced_at: indexerLastSyncedAt !== null ? new Date(indexerLastSyncedAt).toISOString() : null,
    ...staticFields,
  };
  if (rpcReachable) {
    res.json(healthBody);
  } else {
    res.status(503).json(healthBody);
  }
});

app.use(globalLimiter);

// request logging middleware — logs method, path, status, and latency
app.use(requestLogger);

// metrics collection middleware — records request counts and latencies
app.use(metricsCollector);

app.use("/api/admin", adminRouter);
app.use("/api/events", eventsRouter);
app.use("/api/organizers", organizersRouter);
app.use("/api/docs", docsRouter);
app.use("/api/metrics", metricsRouter);
app.use(errorHandler);

// start background indexer (unless disabled)
startIndexer();

const server = http.createServer(app);

setupGracefulShutdown({
  server,
  app,
  timeoutMs: Number(process.env.SHUTDOWN_TIMEOUT_MS) || 30_000,
  onShutdown: stopIndexer,
});

server.listen(PORT, () => {
  logger.info({ port: PORT }, `NovaEvents API running`);
});

export default app;
