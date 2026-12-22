import type { CustomFieldDefinition } from "@dynamic-crm/shared-types";
import { z } from "zod";
import type { RequestContext } from "../../context/als.js";
import { AppError } from "../../errors/app-error.js";
import { getFieldAccess } from "../rbac/field-filter.js";

export const filterClauseSchema = z
  .object({
    field: z.string().min(1).max(120),
    op: z.enum(["eq", "neq", "contains", "in", "gt", "gte", "lt", "lte", "is_null", "is_not_null"]),
    value: z.unknown().optional(),
  })
  .strict();

export type FilterClause = z.infer<typeof filterClauseSchema>;

const NUMERIC_RE = "^-?[0-9]+(\\.[0-9]+)?$";

export function buildFilterSql(input: {
  ctx: RequestContext;
  entityKey: string;
  alias: string;
  filters: readonly FilterClause[];
  coreColumns: Readonly<Record<string, string>>;
  definitions: readonly CustomFieldDefinition[];
  startParamIndex: number;
}): { sql: string; params: unknown[] } {
  if (input.filters.length === 0) {
    return { sql: "TRUE", params: [] };
  }

  const prefix = input.alias ? `${input.alias}.` : "";
  const defByKey = new Map(
    input.definitions.filter((d) => d.archivedAt === null).map((d) => [d.key, d]),
  );

  const clauses: string[] = [];
  const params: unknown[] = [];
  let idx = input.startParamIndex;

  for (const filter of input.filters) {
    const access = getFieldAccess(input.ctx, input.entityKey, filter.field);
    if (access === "hidden") {
      throw new AppError(422, "VALIDATION_ERROR", `Unknown or non-filterable field: ${filter.field}`);
    }

    if (filter.field.startsWith("customAttributes.")) {
      const cfKey = filter.field.slice("customAttributes.".length);
      const def = defByKey.get(cfKey);
      if (!def || !def.isFilterable) {
        throw new AppError(422, "VALIDATION_ERROR", `Field is not filterable: ${filter.field}`);
      }

      const jsonCol = `${prefix}custom_attributes`;

      switch (filter.op) {
        case "is_null": {
          const keyParam = idx++;
          params.push(cfKey);
          clauses.push(`NOT (${jsonCol} ? $${keyParam})`);
          break;
        }
        case "is_not_null": {
          const keyParam = idx++;
          params.push(cfKey);
          clauses.push(`(${jsonCol} ? $${keyParam})`);
          break;
        }
        case "eq": {
          const valParam = idx++;
          params.push(JSON.stringify({ [cfKey]: filter.value }));
          clauses.push(`${jsonCol} @> $${valParam}::jsonb`);
          break;
        }
        case "neq": {
          const keyParam = idx++;
          params.push(cfKey);
          const valParam = idx++;
          params.push(String(filter.value ?? ""));
          clauses.push(`COALESCE(${jsonCol} ->> $${keyParam}, '') <> $${valParam}`);
          break;
        }
        case "contains": {
          const keyParam = idx++;
          params.push(cfKey);
          const valParam = idx++;
          params.push(`%${String(filter.value ?? "")}%`);
          clauses.push(`${jsonCol} ->> $${keyParam} ILIKE $${valParam}`);
          break;
        }
        case "in": {
          if (!Array.isArray(filter.value)) {
            throw new AppError(422, "VALIDATION_ERROR", "'in' filter requires an array");
          }
          const keyParam = idx++;
          params.push(cfKey);
          const valParam = idx++;
          params.push(filter.value.map(String));
          clauses.push(`${jsonCol} ->> $${keyParam} = ANY($${valParam}::text[])`);
          break;
        }
        case "gt":
        case "gte":
        case "lt":
        case "lte": {
          const keyParam = idx++;
          params.push(cfKey);
          const sqlOp =
            filter.op === "gt" ? ">" : filter.op === "gte" ? ">=" : filter.op === "lt" ? "<" : "<=";
          if (def.dataType === "number" || def.dataType === "currency") {
            const numVal = Number(filter.value);
            if (!Number.isFinite(numVal)) {
              throw new AppError(422, "VALIDATION_ERROR", "Numeric filter value required");
            }
            const regexParam = idx++;
            params.push(NUMERIC_RE);
            const valParam = idx++;
            params.push(numVal);
            clauses.push(
              `((${jsonCol} ->> $${keyParam}) ~ $${regexParam} AND (${jsonCol} ->> $${keyParam})::numeric ${sqlOp} $${valParam})`,
            );
          } else {
            const valParam = idx++;
            params.push(String(filter.value ?? ""));
            clauses.push(`(${jsonCol} ->> $${keyParam}) ${sqlOp} $${valParam}`);
          }
          break;
        }
      }
      continue;
    }

    const col = input.coreColumns[filter.field];
    if (!col) {
      throw new AppError(422, "VALIDATION_ERROR", `Unknown filter field: ${filter.field}`);
    }
    const qualified = `${prefix}${col}`;
    switch (filter.op) {
      case "is_null":
        clauses.push(`${qualified} IS NULL`);
        break;
      case "is_not_null":
        clauses.push(`${qualified} IS NOT NULL`);
        break;
      case "eq":
        clauses.push(`${qualified} = $${idx++}`);
        params.push(filter.value);
        break;
      case "neq":
        clauses.push(`${qualified} IS DISTINCT FROM $${idx++}`);
        params.push(filter.value);
        break;
      case "contains":
        clauses.push(`${qualified}::text ILIKE $${idx++}`);
        params.push(`%${String(filter.value ?? "")}%`);
        break;
      case "in":
        if (!Array.isArray(filter.value)) {
          throw new AppError(422, "VALIDATION_ERROR", "'in' filter requires an array");
        }
        clauses.push(`${qualified} = ANY($${idx++})`);
        params.push(filter.value);
        break;
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        const sqlOp =
          filter.op === "gt" ? ">" : filter.op === "gte" ? ">=" : filter.op === "lt" ? "<" : "<=";
        clauses.push(`${qualified} ${sqlOp} $${idx++}`);
        params.push(filter.value);
        break;
      }
    }
  }

  return { sql: clauses.join(" AND "), params };
}
