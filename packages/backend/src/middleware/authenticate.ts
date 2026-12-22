import { PERMISSION_KEY_SET, type EffectivePermissions, type RbacScope } from "@dynamic-crm/shared-types";
import type { NextFunction, Request, Response } from "express";
import type { Pool } from "pg";
import { type RequestContext, runWithContext } from "../context/als.js";
import { loadSession } from "../db/privileged.js";
import { AppError } from "../errors/app-error.js";
import type { ApiKeysService } from "../modules/api-keys/api-keys.service.js";
import type { JwtService } from "../modules/auth/jwt.js";
import type { RbacService } from "../modules/rbac/rbac.service.js";

function apiKeyPermissions(scopes: readonly string[]): EffectivePermissions {
  const mapped = new Map<string, RbacScope>();
  const mfaFlags = new Map<string, boolean>();
  for (const scope of scopes) {
    if (PERMISSION_KEY_SET.has(scope)) {
      mapped.set(scope, "all");
      mfaFlags.set(scope, false);
    }
  }
  return {
    isOwner: false,
    scopes: mapped,
    mfaFlags,
    fields: new Map(),
  };
}

export function createAuthenticateMiddleware(deps: {
  pool: Pool;
  jwt: JwtService;
  rbac: RbacService;
  apiKeys?: ApiKeysService;
}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.header("authorization");
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        next(new AppError(401, "UNAUTHENTICATED", "Missing bearer token"));
        return;
      }

      const token = authHeader.slice("Bearer ".length).trim();
      const requestId =
        typeof res.locals["requestId"] === "string" ? res.locals["requestId"] : "unknown";

      if (token.startsWith("dcrm_") && deps.apiKeys) {
        const key = await deps.apiKeys.verifyApiKey(token);
        const ctx: RequestContext = {
          requestId,
          tenantId: key.tenant_id,
          userId: null,
          roleIds: [],
          rolesRevision: 0,
          customerId: null,
          teamIds: [],
          effectivePermissions: apiKeyPermissions(key.scopes),
          ingestNodeId: null,
          supportGrantId: null,
          ip: req.ip ?? "127.0.0.1",
        };
        runWithContext(ctx, () => next());
        return;
      }

      const claims = await deps.jwt.verifyAccessToken(token, "access");
      const session = await loadSession(deps.pool, claims.sub);

      if (!session) {
        next(new AppError(401, "UNAUTHENTICATED", "Session not found"));
        return;
      }
      if (session.tenant_status !== "active") {
        next(new AppError(403, "TENANT_SUSPENDED", "Tenant is not active"));
        return;
      }
      if (session.status !== "active") {
        next(new AppError(401, "UNAUTHENTICATED", "User is not active"));
        return;
      }
      if (session.token_version !== claims.ver || session.tenant_id !== claims.tid) {
        next(new AppError(401, "UNAUTHENTICATED", "Token revoked"));
        return;
      }

      const rolesRevision = Number(session.roles_revision);
      const effectivePermissions = await deps.rbac.resolveUserEffectivePermissions(
        session.tenant_id,
        session.id,
        session.role_ids,
        rolesRevision,
      );

      const ctx: RequestContext = {
        requestId,
        tenantId: session.tenant_id,
        userId: session.id,
        roleIds: session.role_ids,
        rolesRevision,
        customerId: session.customer_id,
        teamIds: session.team_ids,
        effectivePermissions,
        ingestNodeId: null,
        supportGrantId: null,
        ip: req.ip ?? "127.0.0.1",
      };

      res.locals["mfaAt"] = claims.mfaAt;
      runWithContext(ctx, () => next());
    } catch (err) {
      next(err);
    }
  };
}
