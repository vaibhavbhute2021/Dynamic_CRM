import type {
  CustomFieldDefinition,
  CustomFieldType,
  EnumOption,
  FieldLayout,
  FieldValidation,
} from "@dynamic-crm/shared-types";
import type { PoolClient } from "pg";

export interface CustomEntityRecord {
  id: string;
  tenantId: string;
  key: string;
  label: string;
  pluralLabel: string;
  description: string | null;
  archivedAt: string | null;
}

export interface CustomRecordRow {
  id: string;
  tenantId: string;
  entityId: string;
  entityKey: string;
  customerId: string | null;
  title: string;
  customAttributes: Record<string, unknown>;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

interface RawFieldRow {
  id: string;
  target_entity: string;
  custom_entity_id: string | null;
  key: string;
  label: string;
  data_type: CustomFieldType;
  required: boolean;
  is_filterable: boolean;
  exposed_to_client: boolean;
  help_text: string | null;
  enum_options: EnumOption[];
  validation: FieldValidation;
  layout: FieldLayout;
  sort_order: number;
  archived_at: Date | null;
}

function mapFieldRow(r: RawFieldRow): CustomFieldDefinition {
  return {
    id: r.id,
    targetEntity: r.target_entity,
    customEntityId: r.custom_entity_id,
    key: r.key,
    label: r.label,
    dataType: r.data_type,
    required: r.required,
    isFilterable: r.is_filterable,
    exposedToClient: r.exposed_to_client,
    helpText: r.help_text,
    enumOptions: r.enum_options ?? [],
    validation: r.validation ?? {},
    layout: r.layout,
    sortOrder: r.sort_order,
    archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
  };
}

export async function getEntitySchemaRevision(
  client: PoolClient,
  tenantId: string,
  entityKey: string,
): Promise<number> {
  const { rows } = await client.query<{ revision: string }>(
    `SELECT revision FROM entity_schema_revisions WHERE tenant_id = $1 AND entity_key = $2`,
    [tenantId, entityKey],
  );
  return Number(rows[0]?.revision ?? 0);
}

export async function listCustomFields(
  client: PoolClient,
  tenantId: string,
  opts: { targetEntity?: string | undefined; customEntityId?: string | undefined; includeArchived?: boolean | undefined },
): Promise<CustomFieldDefinition[]> {
  const params: unknown[] = [tenantId];
  const where: string[] = ["tenant_id = $1"];

  if (opts.targetEntity) {
    params.push(opts.targetEntity);
    where.push(`target_entity = $${params.length}`);
  }
  if (opts.customEntityId) {
    params.push(opts.customEntityId);
    where.push(`custom_entity_id = $${params.length}`);
  }
  if (!opts.includeArchived) {
    where.push("archived_at IS NULL");
  }

  const { rows } = await client.query<RawFieldRow>(
    `SELECT id, target_entity, custom_entity_id, key, label, data_type, required,
            is_filterable, exposed_to_client, help_text, enum_options, validation,
            layout, sort_order, archived_at
     FROM custom_field_definitions
     WHERE ${where.join(" AND ")}
     ORDER BY sort_order ASC, created_at ASC`,
    params,
  );
  return rows.map(mapFieldRow);
}

export async function getCustomFieldById(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<CustomFieldDefinition | null> {
  const { rows } = await client.query<RawFieldRow>(
    `SELECT id, target_entity, custom_entity_id, key, label, data_type, required,
            is_filterable, exposed_to_client, help_text, enum_options, validation,
            layout, sort_order, archived_at
     FROM custom_field_definitions
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id],
  );
  return rows[0] ? mapFieldRow(rows[0]) : null;
}

export async function insertCustomField(
  client: PoolClient,
  input: {
    tenantId: string;
    targetEntity: string;
    customEntityId: string | null;
    key: string;
    label: string;
    dataType: CustomFieldType;
    required: boolean;
    isFilterable: boolean;
    exposedToClient: boolean;
    helpText: string | null;
    enumOptions: EnumOption[];
    validation: FieldValidation;
    layout: FieldLayout;
    sortOrder: number;
    formulaSpec: unknown;
  },
): Promise<CustomFieldDefinition> {
  const { rows } = await client.query<RawFieldRow>(
    `INSERT INTO custom_field_definitions (
       tenant_id, target_entity, custom_entity_id, key, label, data_type, required,
       is_filterable, exposed_to_client, help_text, enum_options, validation,
       layout, sort_order, formula_spec
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14, $15::jsonb)
     RETURNING id, target_entity, custom_entity_id, key, label, data_type, required,
               is_filterable, exposed_to_client, help_text, enum_options, validation,
               layout, sort_order, archived_at`,
    [
      input.tenantId,
      input.targetEntity,
      input.customEntityId,
      input.key,
      input.label,
      input.dataType,
      input.required,
      input.isFilterable,
      input.exposedToClient,
      input.helpText,
      JSON.stringify(input.enumOptions),
      JSON.stringify(input.validation),
      JSON.stringify(input.layout),
      input.sortOrder,
      input.formulaSpec ? JSON.stringify(input.formulaSpec) : null,
    ],
  );
  return mapFieldRow(rows[0]!);
}

export async function updateCustomField(
  client: PoolClient,
  tenantId: string,
  id: string,
  patch: {
    label?: string | undefined;
    required?: boolean | undefined;
    isFilterable?: boolean | undefined;
    exposedToClient?: boolean | undefined;
    helpText?: string | null | undefined;
    enumOptions?: EnumOption[] | undefined;
    validation?: FieldValidation | undefined;
    layout?: FieldLayout | undefined;
    sortOrder?: number | undefined;
  },
): Promise<CustomFieldDefinition | null> {
  const sets: string[] = [];
  const params: unknown[] = [tenantId, id];

  if (patch.label !== undefined) {
    params.push(patch.label);
    sets.push(`label = $${params.length}`);
  }
  if (patch.required !== undefined) {
    params.push(patch.required);
    sets.push(`required = $${params.length}`);
  }
  if (patch.isFilterable !== undefined) {
    params.push(patch.isFilterable);
    sets.push(`is_filterable = $${params.length}`);
  }
  if (patch.exposedToClient !== undefined) {
    params.push(patch.exposedToClient);
    sets.push(`exposed_to_client = $${params.length}`);
  }
  if (patch.helpText !== undefined) {
    params.push(patch.helpText);
    sets.push(`help_text = $${params.length}`);
  }
  if (patch.enumOptions !== undefined) {
    params.push(JSON.stringify(patch.enumOptions));
    sets.push(`enum_options = $${params.length}::jsonb`);
  }
  if (patch.validation !== undefined) {
    params.push(JSON.stringify(patch.validation));
    sets.push(`validation = $${params.length}::jsonb`);
  }
  if (patch.layout !== undefined) {
    params.push(JSON.stringify(patch.layout));
    sets.push(`layout = $${params.length}::jsonb`);
  }
  if (patch.sortOrder !== undefined) {
    params.push(patch.sortOrder);
    sets.push(`sort_order = $${params.length}`);
  }

  if (sets.length === 0) {
    return getCustomFieldById(client, tenantId, id);
  }

  const { rows } = await client.query<RawFieldRow>(
    `UPDATE custom_field_definitions SET ${sets.join(", ")}
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, target_entity, custom_entity_id, key, label, data_type, required,
               is_filterable, exposed_to_client, help_text, enum_options, validation,
               layout, sort_order, archived_at`,
    params,
  );
  return rows[0] ? mapFieldRow(rows[0]) : null;
}

export async function archiveCustomField(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<CustomFieldDefinition | null> {
  const { rows } = await client.query<RawFieldRow>(
    `UPDATE custom_field_definitions SET archived_at = COALESCE(archived_at, now())
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, target_entity, custom_entity_id, key, label, data_type, required,
               is_filterable, exposed_to_client, help_text, enum_options, validation,
               layout, sort_order, archived_at`,
    [tenantId, id],
  );
  return rows[0] ? mapFieldRow(rows[0]) : null;
}

export async function listCustomEntities(
  client: PoolClient,
  tenantId: string,
): Promise<CustomEntityRecord[]> {
  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    key: string;
    label: string;
    plural_label: string;
    description: string | null;
    archived_at: Date | null;
  }>(
    `SELECT id, tenant_id, key, label, plural_label, description, archived_at
     FROM custom_entity_definitions
     WHERE tenant_id = $1 AND archived_at IS NULL
     ORDER BY label ASC`,
    [tenantId],
  );
  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    key: r.key,
    label: r.label,
    pluralLabel: r.plural_label,
    description: r.description,
    archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
  }));
}

export async function getCustomEntityByKey(
  client: PoolClient,
  tenantId: string,
  key: string,
): Promise<CustomEntityRecord | null> {
  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    key: string;
    label: string;
    plural_label: string;
    description: string | null;
    archived_at: Date | null;
  }>(
    `SELECT id, tenant_id, key, label, plural_label, description, archived_at
     FROM custom_entity_definitions
     WHERE tenant_id = $1 AND key = $2 AND archived_at IS NULL`,
    [tenantId, key],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    key: r.key,
    label: r.label,
    pluralLabel: r.plural_label,
    description: r.description,
    archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
  };
}

export async function updateCustomEntity(
  client: PoolClient,
  tenantId: string,
  id: string,
  input: { label?: string | undefined; pluralLabel?: string | undefined; description?: string | null | undefined },
): Promise<CustomEntityRecord | null> {
  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    key: string;
    label: string;
    plural_label: string;
    description: string | null;
    archived_at: Date | null;
  }>(
    `UPDATE custom_entity_definitions
     SET label = COALESCE($3, label),
         plural_label = COALESCE($4, plural_label),
         description = CASE WHEN $5::boolean THEN $6 ELSE description END,
         updated_at = now()
     WHERE tenant_id = $1 AND id = $2 AND archived_at IS NULL
     RETURNING id, tenant_id, key, label, plural_label, description, archived_at`,
    [
      tenantId,
      id,
      input.label ?? null,
      input.pluralLabel ?? null,
      input.description !== undefined,
      input.description ?? null,
    ],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    key: r.key,
    label: r.label,
    pluralLabel: r.plural_label,
    description: r.description,
    archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
  };
}

export async function insertCustomEntity(
  client: PoolClient,
  input: { tenantId: string; key: string; label: string; pluralLabel: string; description: string | null },
): Promise<CustomEntityRecord> {
  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    key: string;
    label: string;
    plural_label: string;
    description: string | null;
    archived_at: Date | null;
  }>(
    `INSERT INTO custom_entity_definitions (tenant_id, key, label, plural_label, description)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, tenant_id, key, label, plural_label, description, archived_at`,
    [input.tenantId, input.key, input.label, input.pluralLabel, input.description],
  );
  const r = rows[0]!;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    key: r.key,
    label: r.label,
    pluralLabel: r.plural_label,
    description: r.description,
    archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
  };
}

export async function emitSchemaInvalidated(
  client: PoolClient,
  tenantId: string,
  entityKey: string,
): Promise<void> {
  await client.query("SELECT pg_notify('dynamic_crm_events', $1)", [
    JSON.stringify({ type: "schema.invalidated", tenantId, entityKey }),
  ]);
}
