import type { CustomFieldDefinition, FieldAccess, FieldValidation } from "@dynamic-crm/shared-types";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CompileOptions {
  mode: "create" | "update";
  previous?: Record<string, unknown>;
  enforceRetired: boolean;
}

export function compileCustomAttributesSchema(
  definitions: readonly CustomFieldDefinition[],
  options: CompileOptions,
): z.ZodType<Record<string, unknown>> {
  const active = definitions.filter(
    (field) =>
      field.archivedAt === null &&
      field.dataType !== "formula" &&
      field.dataType !== "rollup",
  );
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const field of active) {
    const previous = options.previous?.[field.key];
    const base = fieldSchema(field, previous, options);
    shape[field.key] = field.required ? base : base.optional();
  }

  return z.object(shape).strict();
}

function fieldSchema(
  field: CustomFieldDefinition,
  previous: unknown,
  options: CompileOptions,
): z.ZodTypeAny {
  const rules = field.validation;
  switch (field.dataType) {
    case "text":
      return textSchema(rules);
    case "number":
      return numberSchema(rules);
    case "boolean":
      return z.boolean();
    case "enum":
      return enumSchema(field, previous, options);
    case "date":
      return z.string().regex(ISO_DATE, "Use YYYY-MM-DD").refine(isRealDate, "Invalid date");
    case "currency":
      return currencySchema(rules);
    case "lookup":
      return z.string().regex(UUID_RE, "Must be a valid UUID");
    case "formula":
    case "rollup":
      return z.never();
  }
}

function textSchema(rules: FieldValidation): z.ZodTypeAny {
  const max = Math.min(rules.maxLength ?? 2000, 2000);
  let schema = z.string().trim().max(max);
  if (rules.minLength !== undefined) {
    schema = schema.min(rules.minLength);
  }
  if (rules.pattern !== undefined) {
    schema = schema.regex(new RegExp(rules.pattern, "u"));
  }
  return schema;
}

function numberSchema(rules: FieldValidation): z.ZodTypeAny {
  let schema = z.number().finite();
  if (rules.min !== undefined) schema = schema.min(rules.min);
  if (rules.max !== undefined) schema = schema.max(rules.max);
  return schema;
}

function enumSchema(
  field: CustomFieldDefinition,
  previous: unknown,
  options: CompileOptions,
): z.ZodTypeAny {
  const allowed = new Set(
    field.enumOptions
      .filter((opt) => options.enforceRetired === false || opt.retired !== true || opt.value === previous)
      .map((opt) => opt.value),
  );
  return z.string().refine((val) => allowed.has(val), "Select a listed option");
}

function currencySchema(rules: FieldValidation): z.ZodTypeAny {
  const scale = rules.precision ?? 2;
  return z
    .string()
    .regex(DECIMAL, "Enter a decimal amount")
    .refine((val) => decimalScale(val) <= scale, `Use at most ${scale} decimal places`)
    .refine((val) => rules.min === undefined || Number(val) >= rules.min, "Below the minimum")
    .refine((val) => rules.max === undefined || Number(val) <= rules.max, "Above the maximum");
}

function decimalScale(value: string): number {
  const dot = value.indexOf(".");
  return dot === -1 ? 0 : value.length - dot - 1;
}

function isRealDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function mergeCustomAttributes(input: {
  definitions: readonly CustomFieldDefinition[];
  stored: Record<string, unknown>;
  patch: Record<string, unknown> | undefined;
  mode: "create" | "update";
  clientVisibleOnly: boolean;
  fieldAccessResolver?: (fieldKey: string) => FieldAccess;
}): Record<string, unknown> {
  const isFieldWritable = (field: CustomFieldDefinition): boolean => {
    if (field.archivedAt !== null) return false;
    if (field.dataType === "formula" || field.dataType === "rollup") return false;
    if (input.clientVisibleOnly && !field.exposedToClient) return false;
    if (input.fieldAccessResolver) {
      return input.fieldAccessResolver(`customAttributes.${field.key}`) === "write";
    }
    return true;
  };

  const writable = input.definitions.filter(isFieldWritable);
  const writableKeys = new Set(writable.map((f) => f.key));
  const archivedKeys = new Set(
    input.definitions.filter((f) => f.archivedAt !== null).map((f) => f.key),
  );
  const patch = input.patch ?? {};

  for (const key of Object.keys(patch)) {
    if (archivedKeys.has(key)) {
      throw new AppError(422, "VALIDATION_ERROR", "Custom field cannot be written", [
        { path: `customAttributes.${key}`, code: "archived", message: "Field is archived" },
      ]);
    }
    if (!writableKeys.has(key)) {
      throw new AppError(422, "VALIDATION_ERROR", "Custom field cannot be written", [
        { path: `customAttributes.${key}`, code: "unrecognized_keys", message: "Unknown or non-writable field" },
      ]);
    }
  }

  const merged: Record<string, unknown> = {};
  for (const field of writable) {
    if (Object.prototype.hasOwnProperty.call(patch, field.key)) {
      const incoming = patch[field.key];
      if (incoming === null) continue;
      if (field.dataType === "text" && typeof incoming === "string" && incoming.trim() === "") {
        continue;
      }
      merged[field.key] = incoming;
    } else if (input.mode === "update" && Object.prototype.hasOwnProperty.call(input.stored, field.key)) {
      merged[field.key] = input.stored[field.key];
    }
  }

  const parsed = compileCustomAttributesSchema(writable, {
    mode: input.mode,
    previous: input.stored,
    enforceRetired: true,
  }).safeParse(merged);

  if (!parsed.success) {
    throw new AppError(
      422,
      "VALIDATION_ERROR",
      "Custom attributes validation failed",
      parsed.error.issues.map((issue) => ({
        path: `customAttributes.${issue.path.join(".")}`,
        code: issue.code,
        message: issue.message,
      })),
    );
  }

  const preserved: Record<string, unknown> = {};
  if (input.mode === "update") {
    for (const field of input.definitions) {
      if (!writableKeys.has(field.key) && Object.prototype.hasOwnProperty.call(input.stored, field.key)) {
        preserved[field.key] = input.stored[field.key];
      }
    }
  }

  return { ...preserved, ...parsed.data };
}

export class SchemaCache {
  private readonly cache = new Map<string, { revision: number; definitions: CustomFieldDefinition[] }>();

  get(tenantId: string, entityKey: string, revision: number): CustomFieldDefinition[] | undefined {
    const entry = this.cache.get(`${tenantId}:${entityKey}`);
    if (entry && entry.revision === revision) {
      return entry.definitions;
    }
    return undefined;
  }

  set(tenantId: string, entityKey: string, revision: number, definitions: CustomFieldDefinition[]): void {
    this.cache.set(`${tenantId}:${entityKey}`, { revision, definitions });
  }

  invalidate(tenantId: string, entityKey?: string): void {
    if (entityKey) {
      this.cache.delete(`${tenantId}:${entityKey}`);
      return;
    }
    const prefix = `${tenantId}:`;
    for (const k of this.cache.keys()) {
      if (k.startsWith(prefix)) this.cache.delete(k);
    }
  }
}
