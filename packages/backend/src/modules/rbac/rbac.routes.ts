import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { authorize } from "../../middleware/authorize.js";
import type { AuthService } from "../auth/auth.service.js";
import type { RbacService } from "./rbac.service.js";

const createRoleSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/),
    name: z.string().min(1).max(80),
    description: z.string().max(400).nullable().optional(),
    cloneFromRoleId: z.string().uuid().optional(),
  })
  .strict();

const updateRoleSchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    description: z.string().max(400).nullable().optional(),
  })
  .strict();

const setPermissionsSchema = z
  .object({
    grants: z.array(
      z
        .object({
          permissionKey: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
          scope: z.enum(["none", "linked_customer", "own", "team", "all"]),
          requireRecentMfa: z.boolean().default(false),
        })
        .strict(),
    ),
  })
  .strict();

const setFieldPermissionsSchema = z
  .object({
    fields: z.array(
      z
        .object({
          entityKey: z.string().min(1).max(80),
          fieldKey: z.string().min(1).max(120),
          access: z.enum(["hidden", "read", "write"]),
        })
        .strict(),
    ),
  })
  .strict();

const inviteUserSchema = z
  .object({
    email: z.string().email().max(320),
    fullName: z.string().min(1).max(200),
    roleIds: z.array(z.string().uuid()).min(1),
    customerId: z.string().uuid().nullable().optional(),
  })
  .strict();

const updateUserSchema = z
  .object({
    status: z.enum(["active", "disabled"]).optional(),
    roleIds: z.array(z.string().uuid()).min(1).optional(),
  })
  .strict();

export function createRbacRouter(deps: {
  authenticate: RequestHandler;
  rbacService: RbacService;
  authService: AuthService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get("/rbac/me", (req, res) => {
    const ctx = requireContext();
    const eff = ctx.effectivePermissions;
    const scopes = eff ? Object.fromEntries(eff.scopes.entries()) : {};
    const fields: Record<string, Record<string, string>> = {};
    if (eff) {
      for (const [entity, map] of eff.fields.entries()) {
        fields[entity] = Object.fromEntries(map.entries());
      }
    }
    res.status(200).json({
      userId: ctx.userId,
      tenantId: ctx.tenantId,
      customerId: ctx.customerId,
      isOwner: eff?.isOwner ?? false,
      scopes,
      fields,
    });
  });

  router.get("/roles", authorize("roles.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      const data = await deps.rbacService.listRoles(ctx);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.get("/roles/:id", authorize("roles.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const data = await deps.rbacService.getRole(ctx, id);
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post("/roles", authorize("roles.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createRoleSchema.parse(req.body);
      const role = await deps.rbacService.createRole(ctx, body);
      res.status(201).json(role);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/roles/:id", authorize("roles.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = updateRoleSchema.parse(req.body);
      const role = await deps.rbacService.updateRole(ctx, id, body);
      res.status(200).json(role);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/roles/:id", authorize("roles.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      await deps.rbacService.removeRole(ctx, id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.put("/roles/:id/permissions", authorize("roles.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = setPermissionsSchema.parse(req.body);
      await deps.rbacService.setRolePermissions(ctx, id, body.grants);
      res.status(200).json({ updated: true });
    } catch (err) {
      next(err);
    }
  });

  router.put("/roles/:id/field-permissions", authorize("roles.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = setFieldPermissionsSchema.parse(req.body);
      await deps.rbacService.setFieldPermissions(ctx, id, body.fields);
      res.status(200).json({ updated: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/users", authorize("users.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      const data = await deps.rbacService.listUsers(ctx);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.post("/users/invite", authorize("users.invite"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = inviteUserSchema.parse(req.body);
      const result = await deps.authService.inviteUser(ctx, {
        email: body.email,
        fullName: body.fullName,
        roleIds: body.roleIds,
        customerId: body.customerId ?? null,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/teams", authorize("users.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      res.status(200).json({ data: await deps.rbacService.listTeams(ctx) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/teams", authorize("users.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = z
        .object({
          name: z.string().min(1).max(120),
          description: z.string().max(400).nullable().optional(),
          memberIds: z.array(z.string().uuid()).optional(),
        })
        .strict()
        .parse(req.body);
      res.status(201).json(await deps.rbacService.createTeam(ctx, body));
    } catch (err) {
      next(err);
    }
  });

  router.patch("/teams/:id", authorize("users.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = z
        .object({
          name: z.string().min(1).max(120).optional(),
          description: z.string().max(400).nullable().optional(),
          memberIds: z.array(z.string().uuid()).optional(),
        })
        .strict()
        .parse(req.body);
      res.status(200).json(await deps.rbacService.updateTeam(ctx, id, body));
    } catch (err) {
      next(err);
    }
  });

  router.patch("/users/:id", authorize("users.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = updateUserSchema.parse(req.body);
      await deps.rbacService.updateUserAccess(ctx, id, body);
      res.status(200).json({ updated: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
