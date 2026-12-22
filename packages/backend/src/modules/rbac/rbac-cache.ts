import type { EffectivePermissions } from "@dynamic-crm/shared-types";

export class RbacCache {
  private readonly entries = new Map<string, EffectivePermissions>();

  private key(tenantId: string, userId: string, rolesRevision: number): string {
    return `${tenantId}:${userId}:${rolesRevision}`;
  }

  get(tenantId: string, userId: string, rolesRevision: number): EffectivePermissions | undefined {
    return this.entries.get(this.key(tenantId, userId, rolesRevision));
  }

  set(
    tenantId: string,
    userId: string,
    rolesRevision: number,
    permissions: EffectivePermissions,
  ): void {
    // Evict older revisions for this (tenantId, userId)
    const userPrefix = `${tenantId}:${userId}:`;
    for (const k of this.entries.keys()) {
      if (k.startsWith(userPrefix)) {
        this.entries.delete(k);
      }
    }
    this.entries.set(this.key(tenantId, userId, rolesRevision), permissions);
  }

  invalidateTenant(tenantId: string): void {
    const prefix = `${tenantId}:`;
    for (const k of this.entries.keys()) {
      if (k.startsWith(prefix)) {
        this.entries.delete(k);
      }
    }
  }
}
