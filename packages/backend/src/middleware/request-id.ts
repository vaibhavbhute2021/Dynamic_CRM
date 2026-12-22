import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header("x-request-id");
  const requestId = incoming && incoming.trim().length > 0 ? incoming.trim().slice(0, 128) : randomUUID();
  res.locals["requestId"] = requestId;
  res.setHeader("x-request-id", requestId);
  next();
}
