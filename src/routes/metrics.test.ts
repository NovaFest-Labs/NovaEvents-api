/**
 * Tests for GET /api/metrics — Prometheus exposition format endpoint (issue #95).
 */
import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { metricsCollector } from "../middleware/metricsCollector";
import { _resetMetricsForTests } from "../lib/metrics";
import metricsRouter from "./metrics";

function buildApp() {
  const app = express();
  // Wire the collector first so every request is tracked
  app.use(metricsCollector);
  // A simple stub route so we can generate real request traffic
  app.get("/api/stub", (_req, res) => res.status(200).json({ ok: true }));
  app.get("/api/stub/fail", (_req, res) => res.status(503).json({ error: "unavailable" }));
  app.use("/api/metrics", metricsRouter);
  return app;
}

describe("GET /api/metrics (issue #95)", () => {
  beforeEach(() => {
    _resetMetricsForTests();
  });

  it("returns 200 with Content-Type text/plain", async () => {
    const app = buildApp();
    const res = await request(app).get("/api/metrics");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/plain/);
  });

  it("contains expected metric names after some requests are made", async () => {
    const app = buildApp();

    // Fire a few requests to generate data
    await request(app).get("/api/stub");
    await request(app).get("/api/stub");
    await request(app).get("/api/stub");

    const res = await request(app).get("/api/metrics");

    expect(res.status).toBe(200);
    expect(res.text).toContain("http_requests_total");
    expect(res.text).toContain("http_request_duration_ms");
  });

  it("tracks 5xx responses in http_errors_5xx_total", async () => {
    const app = buildApp();

    await request(app).get("/api/stub/fail");

    const res = await request(app).get("/api/metrics");

    expect(res.text).toContain("http_errors_5xx_total");
  });

  it("includes p50 and p95 quantile labels", async () => {
    const app = buildApp();

    await request(app).get("/api/stub");
    await request(app).get("/api/stub");

    const res = await request(app).get("/api/metrics");

    expect(res.text).toContain('quantile="0.5"');
    expect(res.text).toContain('quantile="0.95"');
  });

  it("returns valid Prometheus format with HELP and TYPE lines", async () => {
    const app = buildApp();
    await request(app).get("/api/stub");

    const res = await request(app).get("/api/metrics");

    expect(res.text).toContain("# HELP http_requests_total");
    expect(res.text).toContain("# TYPE http_requests_total counter");
    expect(res.text).toContain("# HELP http_request_duration_ms");
    expect(res.text).toContain("# TYPE http_request_duration_ms summary");
  });

  it("returns an empty-but-valid metrics body when no requests have been made", async () => {
    const app = buildApp();

    const res = await request(app).get("/api/metrics");

    expect(res.status).toBe(200);
    // HELP/TYPE lines still appear even when there are no data points
    expect(res.text).toContain("# HELP http_requests_total");
    expect(res.text).toContain("# HELP http_errors_5xx_total");
  });
});
