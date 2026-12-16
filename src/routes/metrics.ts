/**
 * GET /api/metrics
 *
 * Returns application metrics in Prometheus text exposition format (issue #95).
 * Point a Prometheus scrape config at this endpoint or view it in Grafana.
 */
import { Router, Request, Response } from "express";
import { renderMetrics } from "../lib/metrics";

const router = Router();

router.get("/", (_req: Request, res: Response) => {
  const body = renderMetrics();
  // Prometheus requires Content-Type: text/plain; version=0.0.4
  res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
  res.status(200).send(body);
});

export default router;
