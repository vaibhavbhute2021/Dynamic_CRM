import type { ApiErrorBody } from "@dynamic-crm/shared-types";
import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "../errors/app-error.js";

interface PgErrorLike {
  code?: string;
}

function isPgError(err: unknown): err is PgErrorLike {
  return typeof err === "object" && err !== null && "code" in err;
}

export function errorHandlerMiddleware(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = typeof res.locals["requestId"] === "string" ? res.locals["requestId"] : "unknown";

  if (err instanceof AppError) {
    const body: ApiErrorBody = {
      error: {
        code: err.code,
        message: err.message,
        requestId,
        ...(err.details ? { details: err.details } : {}),
      },
    };
    res.status(err.status).json(body);
    return;
  }

  if (err instanceof ZodError) {
    const body: ApiErrorBody = {
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        requestId,
        details: err.issues.map((issue) => ({
          path: issue.path.join("."),
          code: issue.code,
          message: issue.message,
        })),
      },
    };
    res.status(422).json(body);
    return;
  }

  if (isPgError(err) && typeof err.code === "string") {
    const mapped = mapPgCode(err.code);
    if (mapped) {
      const body: ApiErrorBody = {
        error: {
          code: mapped.code,
          message: mapped.message,
          requestId,
        },
      };
      res.status(mapped.status).json(body);
      return;
    }
  }

  console.error(
    JSON.stringify({
      time: new Date().toISOString(),
      level: "error",
      msg: "Unhandled error",
      requestId,
      errName: err instanceof Error ? err.name : "Unknown",
    }),
  );

  const body: ApiErrorBody = {
    error: {
      code: "INTERNAL",
      message: "Unexpected error",
      requestId,
    },
  };
  res.status(500).json(body);
}

function mapPgCode(sqlstate: string): { status: number; code: "CONFLICT" | "VALIDATION_ERROR" | "FORBIDDEN"; message: string } | null {
  switch (sqlstate) {
    case "23505":
      return { status: 409, code: "CONFLICT", message: "Resource already exists" };
    case "23503":
    case "23514":
      return { status: 422, code: "VALIDATION_ERROR", message: "Constraint validation failed" };
    case "42501":
      return { status: 403, code: "FORBIDDEN", message: "Forbidden" };
    default:
      return null;
  }
}
