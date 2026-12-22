import { AsyncLocalStorage } from "node:async_hooks";
import type { EffectivePermissions } from "@dynamic-crm/shared-types";
import { AppError } from "../errors/app-error.js";

export interface RequestContext {
  requestId: string;
  tenantId: string;
  userId: string | null;
  roleIds: readonly string[];
  rolesRevision: number;
  customerId: string | null;
  teamIds: readonly string[];
  effectivePermissions: EffectivePermissions | null;
  ingestNodeId: string | null;
  supportGrantId: string | null;
  ip: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function getContext(): RequestContext | undefined {
  return storage.getStore();
}

export function requireContext(): RequestContext {
  const ctx = storage.getStore();
  if (!ctx) {
    throw new AppError(500, "INTERNAL", "Missing request context");
  }
  return ctx;
}
