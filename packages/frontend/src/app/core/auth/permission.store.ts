import { Injectable, signal } from "@angular/core";
import type { PermissionKey, RbacScope } from "@dynamic-crm/shared-types";

@Injectable({ providedIn: "root" })
export class PermissionStore {
  private readonly _isOwner = signal(false);
  private readonly _scopes = signal<ReadonlyMap<string, RbacScope>>(new Map());

  readonly isOwner = this._isOwner.asReadonly();

  setPermissions(isOwner: boolean, scopes: ReadonlyMap<string, RbacScope>): void {
    this._isOwner.set(isOwner);
    this._scopes.set(new Map(scopes));
  }

  can(permission: PermissionKey): boolean {
    if (this._isOwner()) {
      return true;
    }
    const scope = this._scopes().get(permission) ?? "none";
    return scope !== "none";
  }

  clear(): void {
    this._isOwner.set(false);
    this._scopes.set(new Map());
  }
}
