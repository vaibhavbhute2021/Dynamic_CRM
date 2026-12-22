import { inject } from "@angular/core";
import { type CanMatchFn, Router } from "@angular/router";
import type { PermissionKey } from "@dynamic-crm/shared-types";
import { PermissionStore } from "./permission.store";
import { SessionStore } from "./session.store";

export function permissionGuard(permission: PermissionKey): CanMatchFn {
  return () => {
    const session = inject(SessionStore);
    const permissions = inject(PermissionStore);
    const router = inject(Router);

    if (!session.isAuthenticated()) {
      return router.parseUrl("/login");
    }
    if (!permissions.can(permission)) {
      return router.parseUrl("/");
    }
    return true;
  };
}

export const authRequiredGuard: CanMatchFn = () => {
  const session = inject(SessionStore);
  const router = inject(Router);
  return session.isAuthenticated() ? true : router.parseUrl("/login");
};
