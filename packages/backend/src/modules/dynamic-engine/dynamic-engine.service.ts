import type {
  CustomFieldDefinition,
  CustomFieldType,
  EnumOption,
  FieldLayout,
  FieldValidation,
} from "@dynamic-crm/shared-types";
import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import {
  assertWritableFields,
  filterFields,
  getFieldAccess,
} from "../rbac/field-filter.js";
import { scopePredicate } from "../rbac/scope-predicate.js";
import { SchemaCache, mergeCustomAttributes } from "./compiler.js";
import {
  type CustomEntityRecord,
  type CustomRecordRow,
  archiveCustomField,
  emitSchemaInvalidated,
  getCustomEntityByKey,
  getCustomFieldById,
  getEntitySchemaRevision,
  insertCustomEntity,
  insertCustomField,
  listCustomEntities,
  listCustomFields,
  updateCustomEntity,
  updateCustomField,
} from "./dynamic-engine.repository.js";
import { type FilterClause, buildFilterSql } from "./filter-builder.js";
import { parseFormulaAst } from "./formula-ast.js";

const IMMUTABLE_KEYS = new Set(["key", "dataType", "targetEntity", "customEntityId"]);

export class DynamicEngineService {
  constructor(
    private readonly pool: Pool,
    private readonly schemaCache: SchemaCache,
  ) {}

  async getActiveDefinitions(
    client: PoolClient,
    tenantId: string,
    targetEntity: string,
    customEntityId: string | null = null,
  ): Promise<CustomFieldDefinition[]> {
    const cacheKey = customEntityId ? `custom_record:${customEntityId}` : targetEntity;
    const revision = await getEntitySchemaRevision(client, tenantId, cacheKey);
    const cached = this.schemaCache.get(tenantId, cacheKey, revision);
    if (cached) {
      return cached;
    }

    const defs = await listCustomFields(client, tenantId, {
      targetEntity,
      customEntityId: customEntityId ?? undefined,
      includeArchived: true,
    });
    this.schemaCache.set(tenantId, cacheKey, revision, defs);
    return defs;
  }

  async listFields(
    ctx: RequestContext,
    opts: { targetEntity?: string | undefined; customEntityId?: string | undefined },
  ): Promise<CustomFieldDefinition[]> {
    const defs = await withTenant(this.pool, ctx.tenantId, (client) =>
      listCustomFields(client, ctx.tenantId, opts),
    );

    if (ctx.effectivePermissions?.isOwner) {
      return defs;
    }
    return defs
      .filter((d) => {
        const entityKey = d.customEntityId ? `custom:${d.customEntityId}` : d.targetEntity;
        return getFieldAccess(ctx, entityKey, `customAttributes.${d.key}`) !== "hidden";
      })
      .map((d) => {
        if (ctx.customerId !== null) {
          const { pattern: _omit, ...restValidation } = d.validation;
          return {
            ...d,
            enumOptions: d.enumOptions.filter((o) => !o.retired),
            validation: restValidation,
          };
        }
        return d;
      });
  }

  async createField(
    ctx: RequestContext,
    input: {
      targetEntity: string;
      customEntityId?: string | null | undefined;
      key: string;
      label: string;
      dataType: CustomFieldType;
      required?: boolean | undefined;
      isFilterable?: boolean | undefined;
      exposedToClient?: boolean | undefined;
      helpText?: string | null | undefined;
      enumOptions?: EnumOption[] | undefined;
      validation?: FieldValidation | undefined;
      layout?: FieldLayout | undefined;
      sortOrder?: number | undefined;
      formulaExpression?: string | undefined;
    },
  ): Promise<CustomFieldDefinition> {
    if (input.validation?.pattern) {
      try {
        new RegExp(input.validation.pattern, "u");
      } catch {
        throw new AppError(422, "VALIDATION_ERROR", "Invalid regex pattern", [
          { path: "validation.pattern", code: "invalid_regex", message: "Pattern does not compile" },
        ]);
      }
    }

    let formulaSpec: unknown = null;
    if (input.dataType === "formula") {
      if (!input.formulaExpression) {
        throw new AppError(422, "VALIDATION_ERROR", "formulaExpression is required for formula fields");
      }
      try {
        formulaSpec = parseFormulaAst(input.formulaExpression);
      } catch (err) {
        throw new AppError(422, "VALIDATION_ERROR", err instanceof Error ? err.message : "Invalid formula");
      }
    }

    const entityKey = input.customEntityId
      ? `custom_record:${input.customEntityId}`
      : input.targetEntity;

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await listCustomFields(client, ctx.tenantId, {
        targetEntity: input.targetEntity,
        customEntityId: input.customEntityId ?? undefined,
      });

      if (existing.length >= 50) {
        throw new AppError(422, "VALIDATION_ERROR", "Active custom field cap (50) exceeded");
      }
      if (input.isFilterable && existing.filter((f) => f.isFilterable).length >= 20) {
        throw new AppError(422, "VALIDATION_ERROR", "Filterable custom field cap (20) exceeded");
      }

      const created = await insertCustomField(client, {
        tenantId: ctx.tenantId,
        targetEntity: input.targetEntity,
        customEntityId: input.customEntityId ?? null,
        key: input.key,
        label: input.label,
        dataType: input.dataType,
        required: input.required ?? false,
        isFilterable: input.isFilterable ?? false,
        exposedToClient: input.exposedToClient ?? false,
        helpText: input.helpText ?? null,
        enumOptions: input.enumOptions ?? [],
        validation: input.validation ?? {},
        layout: input.layout ?? { section: "Details", width: "half" },
        sortOrder: input.sortOrder ?? 0,
        formulaSpec,
      });

      await emitSchemaInvalidated(client, ctx.tenantId, entityKey);
      this.schemaCache.invalidate(ctx.tenantId, entityKey);

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dynamic.field.create",
        entityType: "custom_field",
        entityId: created.id,
        beforeState: null,
        afterState: created,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return created;
    });
  }

  async updateField(
    ctx: RequestContext,
    id: string,
    rawPatch: Record<string, unknown>,
  ): Promise<CustomFieldDefinition> {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await getCustomFieldById(client, ctx.tenantId, id);
      if (!existing) {
        throw new AppError(404, "NOT_FOUND", "Custom field not found");
      }

      for (const imm of IMMUTABLE_KEYS) {
        if (
          Object.prototype.hasOwnProperty.call(rawPatch, imm) &&
          rawPatch[imm] !== (existing as unknown as Record<string, unknown>)[imm]
        ) {
          throw new AppError(409, "TYPE_IMMUTABLE", `Property "${imm}" is immutable after creation`);
        }
      }

      const validation = rawPatch["validation"] as FieldValidation | undefined;
      if (validation?.pattern) {
        try {
          new RegExp(validation.pattern, "u");
        } catch {
          throw new AppError(422, "VALIDATION_ERROR", "Invalid regex pattern");
        }
      }

      if (rawPatch["isFilterable"] === true && !existing.isFilterable) {
        const active = await listCustomFields(client, ctx.tenantId, {
          targetEntity: existing.targetEntity,
          customEntityId: existing.customEntityId ?? undefined,
        });
        if (active.filter((f) => f.isFilterable).length >= 20) {
          throw new AppError(422, "VALIDATION_ERROR", "Filterable custom field cap (20) exceeded");
        }
      }

      const updated = await updateCustomField(client, ctx.tenantId, id, {
        label: rawPatch["label"] as string | undefined,
        required: rawPatch["required"] as boolean | undefined,
        isFilterable: rawPatch["isFilterable"] as boolean | undefined,
        exposedToClient: rawPatch["exposedToClient"] as boolean | undefined,
        helpText: rawPatch["helpText"] as string | null | undefined,
        enumOptions: rawPatch["enumOptions"] as EnumOption[] | undefined,
        validation,
        layout: rawPatch["layout"] as FieldLayout | undefined,
        sortOrder: rawPatch["sortOrder"] as number | undefined,
      });

      if (!updated) {
        throw new AppError(404, "NOT_FOUND", "Custom field not found");
      }

      const entityKey = existing.customEntityId
        ? `custom_record:${existing.customEntityId}`
        : existing.targetEntity;
      await emitSchemaInvalidated(client, ctx.tenantId, entityKey);
      this.schemaCache.invalidate(ctx.tenantId, entityKey);

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dynamic.field.update",
        entityType: "custom_field",
        entityId: id,
        beforeState: existing,
        afterState: updated,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return updated;
    });
  }

  async archiveField(ctx: RequestContext, id: string): Promise<CustomFieldDefinition> {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await getCustomFieldById(client, ctx.tenantId, id);
      if (!existing) {
        throw new AppError(404, "NOT_FOUND", "Custom field not found");
      }
      const archived = await archiveCustomField(client, ctx.tenantId, id);
      if (!archived) {
        throw new AppError(404, "NOT_FOUND", "Custom field not found");
      }

      const entityKey = existing.customEntityId
        ? `custom_record:${existing.customEntityId}`
        : existing.targetEntity;
      await emitSchemaInvalidated(client, ctx.tenantId, entityKey);
      this.schemaCache.invalidate(ctx.tenantId, entityKey);

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dynamic.field.archive",
        entityType: "custom_field",
        entityId: id,
        beforeState: existing,
        afterState: archived,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return archived;
    });
  }

  async listEntities(ctx: RequestContext): Promise<CustomEntityRecord[]> {
    return withTenant(this.pool, ctx.tenantId, (client) => listCustomEntities(client, ctx.tenantId));
  }

  async createEntity(
    ctx: RequestContext,
    input: { key: string; label: string; pluralLabel: string; description?: string | null | undefined },
  ): Promise<CustomEntityRecord> {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await listCustomEntities(client, ctx.tenantId);
      if (existing.length >= 20) {
        throw new AppError(422, "VALIDATION_ERROR", "Custom entity cap (20) exceeded");
      }
      const created = await insertCustomEntity(client, {
        tenantId: ctx.tenantId,
        key: input.key,
        label: input.label,
        pluralLabel: input.pluralLabel,
        description: input.description ?? null,
      });
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dynamic.entity.create",
        entityType: "custom_entity",
        entityId: created.id,
        beforeState: null,
        afterState: created,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return created;
    });
  }

  async updateEntity(
    ctx: RequestContext,
    id: string,
    input: { label?: string | undefined; pluralLabel?: string | undefined; description?: string | null | undefined },
  ): Promise<CustomEntityRecord> {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const updated = await updateCustomEntity(client, ctx.tenantId, id, input);
      if (!updated) throw new AppError(404, "NOT_FOUND", "Custom entity not found");
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dynamic.entity.update",
        entityType: "custom_entity",
        entityId: id,
        beforeState: null,
        afterState: updated,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return updated;
    });
  }

  // Generic /records/:entity operations
  async queryCustomRecords(
    ctx: RequestContext,
    entityKey: string,
    opts: { filters: readonly FilterClause[]; limit: number; cursor?: string | undefined },
  ): Promise<{ data: Partial<CustomRecordRow>[]; nextCursor: string | null }> {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const entity = await getCustomEntityByKey(client, ctx.tenantId, entityKey);
      if (!entity) {
        throw new AppError(404, "NOT_FOUND", `Unknown entity: ${entityKey}`);
      }
      const defs = await this.getActiveDefinitions(client, ctx.tenantId, "custom_record", entity.id);
      const scope = scopePredicate(ctx, "custom_record", "r", "records.read", 3);
      const params: unknown[] = [ctx.tenantId, entity.id, ...scope.params];

      const filterRes = buildFilterSql({
        ctx,
        entityKey: `custom:${entityKey}`,
        alias: "r",
        filters: opts.filters,
        coreColumns: { title: "title", customerId: "customer_id" },
        definitions: defs,
        startParamIndex: params.length + 1,
      });
      params.push(...filterRes.params);

      let cursorSql = "TRUE";
      if (opts.cursor) {
        params.push(opts.cursor);
        cursorSql = `r.created_at < $${params.length}::timestamptz`;
      }
      params.push(opts.limit + 1);

      const { rows } = await client.query<{
        id: string;
        tenant_id: string;
        entity_id: string;
        customer_id: string | null;
        title: string;
        custom_attributes: Record<string, unknown>;
        created_by: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT r.id, r.tenant_id, r.entity_id, r.customer_id, r.title,
                r.custom_attributes, r.created_by, r.created_at, r.updated_at
         FROM custom_records AS r
         WHERE r.tenant_id = $1
           AND r.entity_id = $2
           AND r.deleted_at IS NULL
           AND ${scope.sql}
           AND ${filterRes.sql}
           AND ${cursorSql}
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT $${params.length}`,
        params,
      );

      const hasMore = rows.length > opts.limit;
      const sliced = hasMore ? rows.slice(0, opts.limit) : rows;
      const last = sliced.at(-1);

      return {
        data: sliced.map((r) =>
          filterFields(ctx, `custom:${entityKey}`, {
            id: r.id,
            tenantId: r.tenant_id,
            entityId: r.entity_id,
            entityKey,
            customerId: r.customer_id,
            title: r.title,
            customAttributes: r.custom_attributes,
            createdBy: r.created_by,
            createdAt: r.created_at.toISOString(),
            updatedAt: r.updated_at.toISOString(),
          }),
        ),
        nextCursor: hasMore && last ? last.created_at.toISOString() : null,
      };
    });
  }

  async createCustomRecord(
    ctx: RequestContext,
    entityKey: string,
    input: { title: string; customerId?: string | null | undefined; customAttributes?: Record<string, unknown> | undefined },
  ): Promise<Partial<CustomRecordRow>> {
    assertWritableFields(ctx, `custom:${entityKey}`, input);

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const entity = await getCustomEntityByKey(client, ctx.tenantId, entityKey);
      if (!entity) {
        throw new AppError(404, "NOT_FOUND", `Unknown entity: ${entityKey}`);
      }
      const defs = await this.getActiveDefinitions(client, ctx.tenantId, "custom_record", entity.id);
      const merged = mergeCustomAttributes({
        definitions: defs,
        stored: {},
        patch: input.customAttributes,
        mode: "create",
        clientVisibleOnly: ctx.customerId !== null,
        fieldAccessResolver: (fk) => getFieldAccess(ctx, `custom:${entityKey}`, fk),
      });

      const customerId = ctx.customerId ?? input.customerId ?? null;
      const { rows } = await client.query<{
        id: string;
        tenant_id: string;
        entity_id: string;
        customer_id: string | null;
        title: string;
        custom_attributes: Record<string, unknown>;
        created_by: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO custom_records (tenant_id, entity_id, customer_id, title, custom_attributes, created_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         RETURNING id, tenant_id, entity_id, customer_id, title, custom_attributes, created_by, created_at, updated_at`,
        [ctx.tenantId, entity.id, customerId, input.title, JSON.stringify(merged), ctx.userId],
      );

      const r = rows[0]!;
      const record: CustomRecordRow = {
        id: r.id,
        tenantId: r.tenant_id,
        entityId: r.entity_id,
        entityKey,
        customerId: r.customer_id,
        title: r.title,
        customAttributes: r.custom_attributes,
        createdBy: r.created_by,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      };

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: `dynamic.record.create`,
        entityType: `custom:${entityKey}`,
        entityId: r.id,
        beforeState: null,
        afterState: record,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return filterFields(ctx, `custom:${entityKey}`, record as unknown as Record<string, unknown>);
    });
  }

  async updateCustomRecord(
    ctx: RequestContext,
    entityKey: string,
    recordId: string,
    input: { title?: string | undefined; customerId?: string | null | undefined; customAttributes?: Record<string, unknown> | undefined },
  ): Promise<Partial<CustomRecordRow>> {
    assertWritableFields(ctx, `custom:${entityKey}`, input);

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const entity = await getCustomEntityByKey(client, ctx.tenantId, entityKey);
      if (!entity) {
        throw new AppError(404, "NOT_FOUND", `Unknown entity: ${entityKey}`);
      }

      const scope = scopePredicate(ctx, "custom_record", "", "records.update", 4);
      const existingRes = await client.query<{
        id: string;
        customer_id: string | null;
        title: string;
        custom_attributes: Record<string, unknown>;
      }>(
        `SELECT id, customer_id, title, custom_attributes
         FROM custom_records
         WHERE tenant_id = $1 AND entity_id = $2 AND id = $3 AND deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, entity.id, recordId, ...scope.params],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, "NOT_FOUND", "Record not found");
      }

      const defs = await this.getActiveDefinitions(client, ctx.tenantId, "custom_record", entity.id);
      const merged = mergeCustomAttributes({
        definitions: defs,
        stored: existing.custom_attributes,
        patch: input.customAttributes,
        mode: "update",
        clientVisibleOnly: ctx.customerId !== null,
        fieldAccessResolver: (fk) => getFieldAccess(ctx, `custom:${entityKey}`, fk),
      });

      const nextTitle = input.title ?? existing.title;
      const nextCust = input.customerId !== undefined ? input.customerId : existing.customer_id;

      const { rows } = await client.query<{
        id: string;
        tenant_id: string;
        entity_id: string;
        customer_id: string | null;
        title: string;
        custom_attributes: Record<string, unknown>;
        created_by: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `UPDATE custom_records
         SET title = $4, customer_id = $5, custom_attributes = $6::jsonb
         WHERE tenant_id = $1 AND entity_id = $2 AND id = $3
         RETURNING id, tenant_id, entity_id, customer_id, title, custom_attributes, created_by, created_at, updated_at`,
        [ctx.tenantId, entity.id, recordId, nextTitle, nextCust, JSON.stringify(merged)],
      );

      const r = rows[0]!;
      const record: CustomRecordRow = {
        id: r.id,
        tenantId: r.tenant_id,
        entityId: r.entity_id,
        entityKey,
        customerId: r.customer_id,
        title: r.title,
        customAttributes: r.custom_attributes,
        createdBy: r.created_by,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      };

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dynamic.record.update",
        entityType: `custom:${entityKey}`,
        entityId: r.id,
        beforeState: existing,
        afterState: record,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return filterFields(ctx, `custom:${entityKey}`, record as unknown as Record<string, unknown>);
    });
  }

  async deleteCustomRecord(ctx: RequestContext, entityKey: string, recordId: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const entity = await getCustomEntityByKey(client, ctx.tenantId, entityKey);
      if (!entity) throw new AppError(404, "NOT_FOUND", `Unknown entity: ${entityKey}`);
      const scope = scopePredicate(ctx, "custom_record", "", "records.delete", 4);
      const { rows } = await client.query<{ id: string }>(
        `UPDATE custom_records SET deleted_at = now()
         WHERE tenant_id = $1 AND entity_id = $2 AND id = $3 AND deleted_at IS NULL AND ${scope.sql}
         RETURNING id`,
        [ctx.tenantId, entity.id, recordId, ...scope.params],
      );
      if (!rows[0]) throw new AppError(404, "NOT_FOUND", "Record not found");
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dynamic.record.delete",
        entityType: `custom:${entityKey}`,
        entityId: recordId,
        beforeState: { id: recordId },
        afterState: { deleted: true },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id: recordId, deleted: true };
    });
  }

  async bulkUpdateCustomRecords(
    ctx: RequestContext,
    entityKey: string,
    input: { ids: string[]; patch: { title?: string | undefined; customAttributes?: Record<string, unknown> | undefined } },
  ) {
    const results = [];
    for (const id of input.ids) {
      results.push(await this.updateCustomRecord(ctx, entityKey, id, input.patch));
    }
    return { data: results };
  }

  async getStatusLifecycle(ctx: RequestContext, entityType: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const statuses = await client.query(
        `SELECT key, label, sort_order, category, is_initial, is_terminal, pauses_sla
         FROM status_definitions
         WHERE tenant_id = $1 AND entity_type = $2 AND archived_at IS NULL
         ORDER BY sort_order ASC`,
        [ctx.tenantId, entityType],
      );
      const transitions = await client.query(
        `SELECT from_key, to_key, client_allowed
         FROM status_transitions
         WHERE tenant_id = $1 AND entity_type = $2`,
        [ctx.tenantId, entityType],
      );
      return { statuses: statuses.rows, transitions: transitions.rows };
    });
  }

  async putStatusLifecycle(
    ctx: RequestContext,
    entityType: string,
    input: {
      statuses: Array<{
        key: string;
        label: string;
        sortOrder: number;
        category: "open" | "pending" | "closed";
        isInitial: boolean;
        isTerminal: boolean;
        pausesSla?: boolean | undefined;
      }>;
      transitions: Array<{ fromKey: string; toKey: string; clientAllowed?: boolean | undefined }>;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      for (const s of input.statuses) {
        await client.query(
          `INSERT INTO status_definitions (tenant_id, entity_type, key, label, sort_order, category, is_initial, is_terminal, pauses_sla)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (tenant_id, entity_type, key)
           DO UPDATE SET label = EXCLUDED.label, sort_order = EXCLUDED.sort_order, category = EXCLUDED.category,
                         is_initial = EXCLUDED.is_initial, is_terminal = EXCLUDED.is_terminal, pauses_sla = EXCLUDED.pauses_sla`,
          [
            ctx.tenantId,
            entityType,
            s.key,
            s.label,
            s.sortOrder,
            s.category,
            s.isInitial,
            s.isTerminal,
            s.pausesSla ?? false,
          ],
        );
      }
      await client.query(`DELETE FROM status_transitions WHERE tenant_id = $1 AND entity_type = $2`, [
        ctx.tenantId,
        entityType,
      ]);
      for (const t of input.transitions) {
        await client.query(
          `INSERT INTO status_transitions (tenant_id, entity_type, from_key, to_key, client_allowed)
           VALUES ($1, $2, $3, $4, $5)`,
          [ctx.tenantId, entityType, t.fromKey, t.toKey, t.clientAllowed ?? false],
        );
      }
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dynamic.status_lifecycle.put",
        entityType,
        entityId: null,
        beforeState: null,
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      const statuses = await client.query(
        `SELECT key, label, sort_order, category, is_initial, is_terminal, pauses_sla
         FROM status_definitions
         WHERE tenant_id = $1 AND entity_type = $2 AND archived_at IS NULL
         ORDER BY sort_order ASC`,
        [ctx.tenantId, entityType],
      );
      const transitions = await client.query(
        `SELECT from_key, to_key, client_allowed
         FROM status_transitions
         WHERE tenant_id = $1 AND entity_type = $2`,
        [ctx.tenantId, entityType],
      );
      return { statuses: statuses.rows, transitions: transitions.rows };
    });
  }
}
