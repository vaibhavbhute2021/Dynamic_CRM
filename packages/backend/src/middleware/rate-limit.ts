import type { NextFunction, Request, Response } from "express";
import type { Pool } from "pg";
import { consumeRateLimitBucket } from "../db/privileged.js";
import { AppError } from "../errors/app-error.js";

export interface RateLimitOptions {
  pool: Pool;
  bucketPrefix: string;
  windowSeconds: number;
  maxHits: number;
  keyExtractor?: (req: Request) => string;
}

export function createRateLimitMiddleware(opts: RateLimitOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ip = req.ip ?? "unknown";
      const extra = opts.keyExtractor ? opts.keyExtractor(req) : "";
      const bucketKey = `${opts.bucketPrefix}:${ip}${extra ? `:${extra}` : ""}`.slice(0, 200);
      const result = await consumeRateLimitBucket(
        opts.pool,
        bucketKey,
        opts.windowSeconds,
        opts.maxHits,
      );
      if (!result.allowed) {
        res.setHeader("Retry-After", String(result.retryAfterSeconds));
        next(new AppError(429, "RATE_LIMITED", "Too many requests"));
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
