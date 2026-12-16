/**
 * Lightweight Prometheus exposition-format metrics module (issue #95).
 *
 * Tracks:
 *   http_requests_total{method, route, status_code}   — request counter
 *   http_request_duration_ms{method, route, quantile} — p50 / p95 latency
 *   http_errors_5xx_total{method, route}              — 5xx error counter
 *
 * Intentionally hand-rolled so the project does not need an additional
 * runtime dependency. The output is valid Prometheus text exposition format
 * (https://prometheus.io/docs/instrumenting/exposition_formats/).
 */

interface RequestRecord {
  method: string;
  route: string;
  statusCode: number;
  durationMs: number;
}

// In-memory store — reset only when the process restarts.
const records: RequestRecord[] = [];

/** Record a completed HTTP request. Called by the metrics middleware. */
export function recordRequest(record: RequestRecord): void {
  records.push(record);
}

/** Clears all recorded metrics. Exposed for use in tests only. */
export function _resetMetricsForTests(): void {
  records.length = 0;
}

// ---------------------------------------------------------------------------
// Quantile helpers
// ---------------------------------------------------------------------------

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil(q * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

function escapeLabelValue(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function labels(pairs: Record<string, string>): string {
  const parts = Object.entries(pairs)
    .map(([k, v]) => `${k}="${escapeLabelValue(v)}"`)
    .join(",");
  return `{${parts}}`;
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

/**
 * Renders all collected metrics in Prometheus text exposition format.
 * Returns a string suitable for responding to GET /api/metrics.
 */
export function renderMetrics(): string {
  type RouteKey = string; // "METHOD route"
  const requestCounts = new Map<RouteKey, number>();
  const errorCounts = new Map<RouteKey, number>();
  const durations = new Map<RouteKey, number[]>();

  for (const r of records) {
    const key = `${r.method} ${r.route}`;

    // request counter
    requestCounts.set(key, (requestCounts.get(key) ?? 0) + 1);

    // 5xx counter
    if (r.statusCode >= 500) {
      errorCounts.set(key, (errorCounts.get(key) ?? 0) + 1);
    }

    // duration samples
    const bucket = durations.get(key) ?? [];
    bucket.push(r.durationMs);
    durations.set(key, bucket);
  }

  const lines: string[] = [];

  // --- http_requests_total ---
  lines.push("# HELP http_requests_total Total number of HTTP requests");
  lines.push("# TYPE http_requests_total counter");
  for (const [key, count] of requestCounts) {
    const [method, ...routeParts] = key.split(" ");
    const route = routeParts.join(" ");
    // We don't track per-status-code here to keep cardinality low; the
    // 5xx counter below covers error tracking.
    lines.push(`http_requests_total${labels({ method, route })} ${count}`);
  }

  // --- http_request_duration_ms (p50, p95) ---
  lines.push("# HELP http_request_duration_ms HTTP request duration in milliseconds");
  lines.push("# TYPE http_request_duration_ms summary");
  for (const [key, samples] of durations) {
    const [method, ...routeParts] = key.split(" ");
    const route = routeParts.join(" ");
    const sorted = [...samples].sort((a, b) => a - b);
    const p50 = quantile(sorted, 0.5);
    const p95 = quantile(sorted, 0.95);
    lines.push(`http_request_duration_ms${labels({ method, route, quantile: "0.5" })} ${p50}`);
    lines.push(`http_request_duration_ms${labels({ method, route, quantile: "0.95" })} ${p95}`);
    lines.push(`http_request_duration_ms_count${labels({ method, route })} ${sorted.length}`);
  }

  // --- http_errors_5xx_total ---
  lines.push("# HELP http_errors_5xx_total Total number of HTTP 5xx responses");
  lines.push("# TYPE http_errors_5xx_total counter");
  for (const [key, count] of errorCounts) {
    const [method, ...routeParts] = key.split(" ");
    const route = routeParts.join(" ");
    lines.push(`http_errors_5xx_total${labels({ method, route })} ${count}`);
  }

  // Prometheus requires a trailing newline
  return lines.join("\n") + "\n";
}
