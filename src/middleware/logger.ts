import { randomUUID } from "crypto";
import pinoHttp from "pino-http";
import { Request, Response } from "express";
import { logger } from "../lib/logger";

export const requestLogger = pinoHttp<Request, Response>({
  logger,
  genReqId: function (req, res) {
    const header = req.headers["x-request-id"];
    const existing = Array.isArray(header) ? header[0] : header;
    const id = existing && existing.trim() ? existing.trim() : randomUUID();
    res.setHeader("X-Request-Id", id);
    return id;
  },
  customLogLevel: function (res, err) {
    // pino-http passes the response object and optional error
    const statusCode = res?.statusCode ?? 0;
    if (statusCode >= 500 || err) return "error";
    if (statusCode >= 400) return "warn";
    return "info";
  },
  customProps: function (req) {
    return {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl || req.url,
    };
  },
});
