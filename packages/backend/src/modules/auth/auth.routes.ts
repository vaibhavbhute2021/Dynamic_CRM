import { Router, type Request, type RequestHandler, type Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { AppError } from "../../errors/app-error.js";
import { createRateLimitMiddleware } from "../../middleware/rate-limit.js";
import type { ApiKeysService } from "../api-keys/api-keys.service.js";
import type { AuthService } from "./auth.service.js";
import type { JwtService } from "./jwt.js";

const REFRESH_COOKIE_NAME = "dcrm_refresh";

const loginSchema = z
  .object({
    email: z.string().email().max(320),
    password: z.string().min(1).max(200),
  })
  .strict();

const mfaVerifySchema = z
  .object({
    challengeToken: z.string().min(10),
    code: z.string().min(4).max(32),
  })
  .strict();

const mfaConfirmSchema = z
  .object({
    enrollmentToken: z.string().min(10).optional(),
    code: z.string().min(6).max(16),
  })
  .strict();

const forgotSchema = z.object({ email: z.string().email().max(320) }).strict();
const resetSchema = z.object({ token: z.string().min(10), password: z.string().min(12).max(200) }).strict();
const verifyEmailSchema = z.object({ token: z.string().min(10) }).strict();
const acceptInviteSchema = z.object({ token: z.string().min(10), password: z.string().min(12).max(200) }).strict();

function extractCookie(req: Request, name: string): string | undefined {
  const header = req.header("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return undefined;
}

function setRefreshCookie(res: Response, token: string, ttlSeconds: number, secure: boolean): void {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    secure,
    sameSite: "strict",
    path: "/api/v1/auth",
    maxAge: ttlSeconds * 1000,
  });
}

function clearRefreshCookie(res: Response, secure: boolean): void {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: "strict",
    path: "/api/v1/auth",
  });
}

export function createAuthRouter(deps: {
  pool: Pool;
  authService: AuthService;
  jwt: JwtService;
  authenticate: RequestHandler;
  refreshTtlSeconds: number;
  cookieSecure: boolean;
  apiKeys?: ApiKeysService;
}): Router {
  const router = Router();
  const loginLimiter = createRateLimitMiddleware({
    pool: deps.pool,
    bucketPrefix: "auth_login",
    windowSeconds: 60,
    maxHits: 15,
    keyExtractor: (req) => {
      const body = req.body as Record<string, unknown> | undefined;
      return typeof body?.["email"] === "string" ? body["email"].trim().toLowerCase() : "";
    },
  });
  const resetLimiter = createRateLimitMiddleware({
    pool: deps.pool,
    bucketPrefix: "auth_forgot",
    windowSeconds: 300,
    maxHits: 10,
  });

  router.post("/login", loginLimiter, async (req, res, next) => {
    try {
      const body = loginSchema.parse(req.body);
      const requestId = String(res.locals["requestId"] ?? "");
      const result = await deps.authService.login(body.email, body.password, req.ip ?? "127.0.0.1", requestId);
      if (result.status === "authenticated") {
        setRefreshCookie(res, result.refreshToken, deps.refreshTtlSeconds, deps.cookieSecure);
        res.status(200).json({
          status: result.status,
          accessToken: result.accessToken,
          user: result.user,
        });
        return;
      }
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/mfa/verify", loginLimiter, async (req, res, next) => {
    try {
      const body = mfaVerifySchema.parse(req.body);
      const requestId = String(res.locals["requestId"] ?? "");
      const result = await deps.authService.verifyMfaLogin(
        body.challengeToken,
        body.code,
        req.ip ?? "127.0.0.1",
        requestId,
      );
      if (result.status === "authenticated") {
        setRefreshCookie(res, result.refreshToken, deps.refreshTtlSeconds, deps.cookieSecure);
        res.status(200).json({
          status: result.status,
          accessToken: result.accessToken,
          user: result.user,
        });
        return;
      }
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/mfa/enroll", async (req, res, next) => {
    try {
      const authHeader = req.header("authorization");
      if (!authHeader?.startsWith("Bearer ")) {
        throw new AppError(401, "UNAUTHENTICATED", "Missing bearer token");
      }
      const claims = await deps.jwt.verifyAccessToken(authHeader.slice(7).trim(), ["access", "mfa_enroll"]);
      const data = await deps.authService.startMfaEnrollment({ userId: claims.sub, tenantId: claims.tid });
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post("/mfa/confirm", async (req, res, next) => {
    try {
      const body = mfaConfirmSchema.parse(req.body);
      let claims;
      if (body.enrollmentToken) {
        claims = await deps.jwt.verifyAccessToken(body.enrollmentToken, "mfa_enroll");
      } else {
        const authHeader = req.header("authorization");
        if (!authHeader?.startsWith("Bearer ")) {
          throw new AppError(401, "UNAUTHENTICATED", "Missing bearer token");
        }
        claims = await deps.jwt.verifyAccessToken(authHeader.slice(7).trim(), "access");
      }
      const result = await deps.authService.confirmMfaEnrollment(
        {
          userId: claims.sub,
          tenantId: claims.tid,
          ip: req.ip ?? "127.0.0.1",
          requestId: String(res.locals["requestId"] ?? ""),
        },
        body.code,
      );
      setRefreshCookie(res, result.refreshToken, deps.refreshTtlSeconds, deps.cookieSecure);
      res.status(200).json({
        status: result.status,
        accessToken: result.accessToken,
        user: result.user,
        recoveryCodes: result.recoveryCodes,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/refresh", async (req, res, next) => {
    try {
      const raw = extractCookie(req, REFRESH_COOKIE_NAME);
      if (!raw) {
        throw new AppError(401, "UNAUTHENTICATED", "Missing refresh token");
      }
      const result = await deps.authService.refresh(raw);
      setRefreshCookie(res, result.refreshToken, deps.refreshTtlSeconds, deps.cookieSecure);
      res.status(200).json({ accessToken: result.accessToken });
    } catch (err) {
      next(err);
    }
  });

  router.post("/logout", async (req, res, next) => {
    try {
      const raw = extractCookie(req, REFRESH_COOKIE_NAME);
      await deps.authService.logout(raw);
      clearRefreshCookie(res, deps.cookieSecure);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.post("/forgot-password", resetLimiter, async (req, res, next) => {
    try {
      const body = forgotSchema.parse(req.body);
      await deps.authService.forgotPassword(body.email);
      res.status(200).json({ accepted: true });
    } catch (err) {
      next(err);
    }
  });

  router.post("/reset-password", resetLimiter, async (req, res, next) => {
    try {
      const body = resetSchema.parse(req.body);
      await deps.authService.resetPassword(
        body.token,
        body.password,
        req.ip ?? "127.0.0.1",
        String(res.locals["requestId"] ?? ""),
      );
      res.status(200).json({ reset: true });
    } catch (err) {
      next(err);
    }
  });

  router.post("/verify-email", async (req, res, next) => {
    try {
      const body = verifyEmailSchema.parse(req.body);
      await deps.authService.verifyEmail(body.token);
      res.status(200).json({ verified: true });
    } catch (err) {
      next(err);
    }
  });

  router.post("/invitations/accept", async (req, res, next) => {
    try {
      const body = acceptInviteSchema.parse(req.body);
      await deps.authService.acceptInvitation(body.token, body.password);
      res.status(200).json({ accepted: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me", deps.authenticate, async (_req, res, next) => {
    try {
      const ctx = requireContext();
      res.status(200).json(await deps.authService.getMe(ctx));
    } catch (err) {
      next(err);
    }
  });

  router.patch("/me", deps.authenticate, async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = z
        .object({
          fullName: z.string().min(1).max(200).optional(),
          locale: z.string().min(2).max(16).optional(),
          timezone: z.string().min(1).max(64).optional(),
        })
        .strict()
        .parse(req.body);
      res.status(200).json(await deps.authService.updateMe(ctx, body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/sessions", deps.authenticate, async (_req, res, next) => {
    try {
      const ctx = requireContext();
      const sessions = await deps.authService.listSessions(ctx);
      res.status(200).json({ data: sessions });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/sessions/:id", deps.authenticate, async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      await deps.authService.revokeSession(ctx, id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  const apiTokenSchema = z
    .object({
      name: z.string().min(1).max(120),
      scopes: z.array(z.string().min(1)).min(1),
    })
    .strict();

  router.get("/api-tokens", deps.authenticate, async (_req, res, next) => {
    try {
      if (!deps.apiKeys) throw new AppError(500, "INTERNAL", "API tokens unavailable");
      res.status(200).json({ data: await deps.apiKeys.listPersonalTokens() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/api-tokens", deps.authenticate, async (req, res, next) => {
    try {
      if (!deps.apiKeys) throw new AppError(500, "INTERNAL", "API tokens unavailable");
      const body = apiTokenSchema.parse(req.body);
      res.status(201).json(await deps.apiKeys.createPersonalToken(body.name, body.scopes));
    } catch (err) {
      next(err);
    }
  });

  router.delete("/api-tokens/:id", deps.authenticate, async (req, res, next) => {
    try {
      if (!deps.apiKeys) throw new AppError(500, "INTERNAL", "API tokens unavailable");
      const id = z.string().uuid().parse(req.params["id"]);
      res.status(200).json(await deps.apiKeys.revokePersonalToken(id));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
