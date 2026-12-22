import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { authorize } from "../../middleware/authorize.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { mergeCustomAttributes } from "../dynamic-engine/compiler.js";
import type { DynamicEngineService } from "../dynamic-engine/dynamic-engine.service.js";
import { filterFields, getFieldAccess } from "../rbac/field-filter.js";
import { scopePredicate } from "../rbac/scope-predicate.js";
import { parseCsv, serializeCsv } from "./csv-utils.js";

const importSchema = z
  .object({
    entityKey: z.enum(["crm_customer"]),
    dryRun: z.boolean().default(true),
    csvContent: z.string().min(1).max(10 * 1024 * 1024),
    mapping: z.record(z.string().min(1)).optional(),
  })
  .strict();

export function createImportExportRouter(deps: {
  pool: Pool;
  authenticate: RequestHandler;
  dynamicEngine: DynamicEngineService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.post("/import-jobs", authorize("customers.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = importSchema.parse(req.body);
      let parsed: { headers: string[]; rows: Record<string, string>[] };
      try {
        parsed = parseCsv(body.csvContent, 10_000);
      } catch (err) {
        throw new AppError(422, "VALIDATION_ERROR", err instanceof Error ? err.message : "Invalid CSV");
      }

      const result = await withTenant(deps.pool, ctx.tenantId, async (client) => {
        const defs = await deps.dynamicEngine.getActiveDefinitions(client, ctx.tenantId, "crm_customer");
        const errors: Array<{ row: number; message: string }> = [];
        let succeeded = 0;

        for (let i = 0; i < parsed.rows.length; i++) {
          const raw = parsed.rows[i]!;
          const mapped: Record<string, string> = {};
          for (const [col, val] of Object.entries(raw)) {
            const target = body.mapping?.[col] ?? col;
            mapped[target] = val;
          }

          const name = (mapped["name"] ?? "").trim();
          if (!name) {
            errors.push({ row: i + 1, message: "Missing required name" });
            continue;
          }

          const customPatch: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(mapped)) {
            if (k.startsWith("customAttributes.")) {
              customPatch[k.slice("customAttributes.".length)] = v;
            }
          }

          try {
            const merged = mergeCustomAttributes({
              definitions: defs,
              stored: {},
              patch: customPatch,
              mode: "create",
              clientVisibleOnly: ctx.customerId !== null,
              fieldAccessResolver: (fk) => getFieldAccess(ctx, "crm_customer", fk),
            });
            if (!body.dryRun) {
              await client.query(
                `INSERT INTO crm_customers (tenant_id, name, status_key, custom_attributes, created_by)
                 VALUES ($1, $2, 'active', $3::jsonb, $4)`,
                [ctx.tenantId, name, JSON.stringify(merged), ctx.userId],
              );
            }
            succeeded++;
          } catch (err) {
            errors.push({
              row: i + 1,
              message: err instanceof Error ? err.message : "Row validation failed",
            });
          }
        }

        const status = body.dryRun ? "dry_run_ready" : "completed";
        const jobRes = await client.query<{ id: string }>(
          `INSERT INTO import_jobs (
             tenant_id, entity_key, created_by, status, dry_run,
             total_rows, succeeded_rows, failed_rows, source_object_key, errors_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
           RETURNING id`,
          [
            ctx.tenantId,
            body.entityKey,
            ctx.userId,
            status,
            body.dryRun,
            parsed.rows.length,
            succeeded,
            errors.length,
            `inline:${ctx.requestId}`,
            JSON.stringify(errors.slice(0, 200)),
          ],
        );

        await insertAuditLog(client, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: "import.csv",
          entityType: body.entityKey,
          entityId: jobRes.rows[0]!.id,
          beforeState: null,
          afterState: { dryRun: body.dryRun, total: parsed.rows.length, succeeded, failed: errors.length },
          ip: ctx.ip,
          requestId: ctx.requestId,
        });

        return {
          id: jobRes.rows[0]!.id,
          status,
          dryRun: body.dryRun,
          totalRows: parsed.rows.length,
          succeededRows: succeeded,
          failedRows: errors.length,
          errors: errors.slice(0, 50),
        };
      });

      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/import-jobs/:id", authorize("customers.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const job = await withTenant(deps.pool, ctx.tenantId, async (client) => {
        const { rows } = await client.query(
          `SELECT id, entity_key, status, dry_run, total_rows, succeeded_rows, failed_rows, errors_json, created_at
           FROM import_jobs WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, id],
        );
        const row = rows[0];
        if (!row) throw new AppError(404, "NOT_FOUND", "Import job not found");
        return {
          id: row.id,
          entityKey: row.entity_key,
          status: row.status,
          dryRun: row.dry_run,
          totalRows: row.total_rows,
          succeededRows: row.succeeded_rows,
          failedRows: row.failed_rows,
          errors: row.errors_json,
          createdAt: row.created_at,
        };
      });
      res.status(200).json(job);
    } catch (err) {
      next(err);
    }
  });

  router.post("/export-jobs", authorize("customers.export"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = z
        .object({
          entityKey: z.enum(["crm_customer"]),
          columns: z.array(z.string()).min(1).max(30).default(["id", "name", "statusKey"]),
        })
        .strict()
        .parse(req.body);

      const csv = await withTenant(deps.pool, ctx.tenantId, async (client) => {
        const scope = scopePredicate(ctx, "crm_customer", "c", "customers.read", 2);
        const { rows } = await client.query<{
          id: string;
          name: string;
          status_key: string;
          billing_email: string | null;
          notes: string | null;
          custom_attributes: Record<string, unknown>;
        }>(
          `SELECT c.id, c.name, c.status_key, c.billing_email::text AS billing_email, c.notes, c.custom_attributes
           FROM crm_customers AS c
           WHERE c.tenant_id = $1 AND c.deleted_at IS NULL AND ${scope.sql}
           ORDER BY c.created_at DESC
           LIMIT 10000`,
          [ctx.tenantId, ...scope.params],
        );

        const filteredRows = rows.map((r) => {
          const filtered = filterFields(ctx, "crm_customer", {
            id: r.id,
            name: r.name,
            statusKey: r.status_key,
            billingEmail: r.billing_email,
            notes: r.notes,
            customAttributes: r.custom_attributes,
          });
          const flat: Record<string, unknown> = {};
          for (const col of body.columns) {
            if (col.startsWith("customAttributes.")) {
              const k = col.slice("customAttributes.".length);
              flat[col] = (filtered.customAttributes as Record<string, unknown> | undefined)?.[k];
            } else {
              flat[col] = (filtered as Record<string, unknown>)[col];
            }
          }
          return flat;
        });

        await insertAuditLog(client, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: "export.csv",
          entityType: body.entityKey,
          entityId: null,
          beforeState: null,
          afterState: { rowCount: filteredRows.length },
          ip: ctx.ip,
          requestId: ctx.requestId,
        });

        return serializeCsv(body.columns, filteredRows);
      });

      res.setHeader("content-type", "text/csv; charset=utf-8");
      res.status(200).send(csv);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
