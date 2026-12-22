import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import type { PlatformJwtService } from "./platform-jwt.js";
import type { PlatformService } from "./platform.service.js";

const loginSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8),
    totpCode: z.string().regex(/^\d{6}$/),
  })
  .strict();

const supportSessionSchema = z
  .object({
    supportGrantId: z.string().uuid(),
  })
  .strict();

export function createPlatformRouter(deps: {
  platformJwt: PlatformJwtService;
  service: PlatformService;
}): Router {
  const router = Router();

  const authenticatePlatform: RequestHandler = async (req, _res, next) => {
    try {
      const auth = req.header("authorization");
      if (!auth?.startsWith("Bearer ")) {
        throw new AppError(401, "UNAUTHENTICATED", "Platform bearer token required");
      }
      const claims = await deps.platformJwt.verify(auth.slice(7));
      (req as unknown as { platformAdminId: string }).platformAdminId = claims.sub;
      next();
    } catch (err) {
      next(err);
    }
  };

  router.post("/auth/login", async (req, res, next) => {
    try {
      const body = loginSchema.parse(req.body);
      res.json(await deps.service.login(body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/tenants", authenticatePlatform, async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listTenants() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/health", authenticatePlatform, async (_req, res, next) => {
    try {
      const items = await deps.service.listTenants();
      res.json({ ok: true, tenantCount: items.length, tenants: items });
    } catch (err) {
      next(err);
    }
  });

  router.post("/tenants/:id/suspend", authenticatePlatform, async (req, res, next) => {
    try {
      const tenantId = z.string().uuid().parse(req.params.id);
      res.json(await deps.service.suspendTenant(tenantId));
    } catch (err) {
      next(err);
    }
  });

  router.post("/tenants/:id/unsuspend", authenticatePlatform, async (req, res, next) => {
    try {
      const tenantId = z.string().uuid().parse(req.params.id);
      res.json(await deps.service.unsuspendTenant(tenantId));
    } catch (err) {
      next(err);
    }
  });

  router.post("/tenants/:id/support-session", authenticatePlatform, async (req, res, next) => {
    try {
      const tenantId = z.string().uuid().parse(req.params.id);
      const body = supportSessionSchema.parse(req.body);
      const platformAdminId = (req as unknown as { platformAdminId: string }).platformAdminId;
      res.json(
        await deps.service.openSupportSession(
          platformAdminId,
          tenantId,
          body.supportGrantId,
          req.ip ?? null,
          req.header("x-request-id") ?? null,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  return router;
}
