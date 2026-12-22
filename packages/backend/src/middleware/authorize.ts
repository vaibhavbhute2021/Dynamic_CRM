import type { PermissionKey } from "@dynamic-crm/shared-types";
import type { NextFunction, Request, Response } from "express";
import { requireContext } from "../context/als.js";
import { AppError } from "../errors/app-error.js";

const RECENT_MFA_WINDOW_SECONDS = 15 * 60;

export function authorize(permissionKey: PermissionKey) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    try {
      const ctx = requireContext();
      const eff = ctx.effectivePermissions;
      if (!eff) {
        next(new AppError(403, "FORBIDDEN", "Missing effective permissions"));
        return;
      }

      if (!eff.isOwner) {
        const scope = eff.scopes.get(permissionKey) ?? "none";
        if (scope === "none") {
          next(new AppError(403, "FORBIDDEN", `Missing permission: ${permissionKey}`));
          return;
        }
        if (eff.mfaFlags.get(permissionKey)) {
          const mfaAt = typeof res.locals["mfaAt"] === "number" ? res.locals["mfaAt"] : 0;
          const nowSec = Math.floor(Date.now() / 1000);
          if (nowSec - mfaAt > RECENT_MFA_WINDOW_SECONDS) {
            next(new AppError(403, "MFA_REQUIRED", "Recent MFA verification required"));
            return;
          }
        }
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
