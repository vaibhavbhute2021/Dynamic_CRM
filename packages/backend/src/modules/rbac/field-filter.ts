import type { FieldAccess } from "@dynamic-crm/shared-types";
import type { RequestContext } from "../../context/als.js";
import { AppError } from "../../errors/app-error.js";

const ALWAYS_PRESENT_KEYS = new Set(["id", "tenantId", "entityKey", "createdAt", "updatedAt"]);

export function getFieldAccess(
  ctx: RequestContext,
  entityKey: string,
  fieldKey: string,
): FieldAccess {
  if (ctx.effectivePermissions?.isOwner) {
    return "write";
  }
  const entityMap = ctx.effectivePermissions?.fields.get(entityKey);
  if (entityMap) {
    const explicit = entityMap.get(fieldKey);
    if (explicit) {
      return explicit;
    }
  }
  // External linked_customer users default to hidden for unlisted fields (docs/07_RBAC.md §1.4)
  if (ctx.customerId !== null) {
    return "hidden";
  }
  return "write";
}

/**
 * Single authoritative output field filter used across all 9 output channels:
 * REST single, REST list/generic, saved views, CSV/JSON export, global search,
 * reports, outbound webhooks, realtime events, PDFs, and email templates.
 */
export function filterFields<T extends Record<string, unknown>>(
  ctx: RequestContext,
  entityKey: string,
  row: T,
): Partial<T> {
  if (ctx.effectivePermissions?.isOwner) {
    return row;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === "customAttributes" && value && typeof value === "object" && !Array.isArray(value)) {
      const filteredCustom: Record<string, unknown> = {};
      for (const [cKey, cVal] of Object.entries(value as Record<string, unknown>)) {
        const access = getFieldAccess(ctx, entityKey, `customAttributes.${cKey}`);
        if (access !== "hidden") {
          filteredCustom[cKey] = cVal;
        }
      }
      out[key] = filteredCustom;
      continue;
    }

    if (ALWAYS_PRESENT_KEYS.has(key)) {
      out[key] = value;
      continue;
    }

    const access = getFieldAccess(ctx, entityKey, key);
    if (access !== "hidden") {
      out[key] = value;
    }
  }

  return out as Partial<T>;
}

/**
 * Rejects writes targeting any core or custom field whose effective access is `hidden` or `read`.
 */
export function assertWritableFields(
  ctx: RequestContext,
  entityKey: string,
  payload: Record<string, unknown>,
): void {
  if (ctx.effectivePermissions?.isOwner) {
    return;
  }

  const violations: Array<{ path: string; code: string; message: string }> = [];
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) continue;
    if (key === "customAttributes" && value && typeof value === "object" && !Array.isArray(value)) {
      for (const cKey of Object.keys(value as Record<string, unknown>)) {
        const access = getFieldAccess(ctx, entityKey, `customAttributes.${cKey}`);
        if (access !== "write") {
          violations.push({
            path: `customAttributes.${cKey}`,
            code: "forbidden_field",
            message: "Field is not writable for your role",
          });
        }
      }
      continue;
    }
    const access = getFieldAccess(ctx, entityKey, key);
    if (access !== "write") {
      violations.push({
        path: key,
        code: "forbidden_field",
        message: "Field is not writable for your role",
      });
    }
  }

  if (violations.length > 0) {
    throw new AppError(422, "VALIDATION_ERROR", "Field write not permitted", violations);
  }
}
