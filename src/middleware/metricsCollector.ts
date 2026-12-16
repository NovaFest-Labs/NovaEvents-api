/**
 * Express middleware that records request metrics for the /api/metrics
 * Prometheus endpoint (issue #95).
 *
 * Attaches a `finish` listener to each response so it captures the final
 * status code (which may be set by later middleware) rather than an
 * intermediate value.
 */
import { Request, Response, NextFunction } from "express";
import { recordRequest } from "../lib/metrics";

export function metricsCollector(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const startMs = Date.now();

  res.on("finish", () => {
    recordRequest({
      method: req.method,
      // req.route?.path gives the matched Express route pattern (e.g.
      // "/:id/tiers") rather than the raw URL, so metrics are grouped
      // by route template rather than individual resource IDs.
      route: req.route?.path ?? req.path,
      statusCode: res.statusCode,
      durationMs: Date.now() - startMs,
    });
  });

  next();
}
