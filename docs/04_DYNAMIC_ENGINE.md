# Dynamic CRM — Dynamic Configuration Engine (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Audience | Engineering and AI implementation agents |
| Governs | Custom fields, relationships, formulas, layouts, saved views, field permissions, and `/records/:entity` |

Product rules are in [01_PRD.md](01_PRD.md) (`FR-DYN-01`..`09`). Storage is in [03_DATABASE_SCHEMA.md](03_DATABASE_SCHEMA.md). Field access enforcement is in [07_RBAC.md](07_RBAC.md).

---

## 1. Field Definition Contract (v1.1)

`@dynamic-crm/shared-types` exports `CustomFieldDefinition`. Database rows use `snake_case`; HTTP/TS uses `camelCase`.

```ts
export type CustomFieldType =
  | "text"
  | "number"
  | "boolean"
  | "enum"
  | "date"
  | "currency"
  | "lookup"      // P1 relationship to another entity
  | "formula"     // P1 computed read-only expression
  | "rollup";     // P1 computed aggregate over child lookup relation

export type FieldWidth = "half" | "full";

export interface CustomFieldDefinition {
  id: string;
  targetEntity: string;
  customEntityId: string | null;
  key: string;
  label: string;
  dataType: CustomFieldType;
  required: boolean;
  isFilterable: boolean;          // v1.1: capped at 20 active filterable fields per entity
  exposedToClient: boolean;       // default template convenience; enforced via field_permissions
  helpText: string | null;
  enumOptions: EnumOption[];
  validation: FieldValidation;
  formulaSpec: FormulaSpec | null; // P1
  lookupTarget: LookupTarget | null; // P1
  layout: FieldLayout;
  sortOrder: number;
  archivedAt: string | null;
}
```

### 1.1 Limits & Immutability

| Rule | Limit |
| --- | --- |
| Active fields per entity | 50 (DB trigger) |
| **Filterable** active fields (`isFilterable = true`) | **20 per entity** (DB trigger + API check) |
| Active custom entities per tenant | 20 (DB trigger) |
| Enum options | 1–100 (`retired: true` instead of delete) |
| Key & `dataType` | Immutable after create (`409 TYPE_IMMUTABLE`) |
| `custom_attributes` serialized size | Max 16 KiB per row |

---

## 2. Field Permissions Integration (`07_RBAC.md`)

1. Every role has `field_permissions` entries for `(entity_key, field_key)` → `'hidden' | 'read' | 'write'` (for both core relational columns and custom fields).
2. **Reads:** All output channels (REST, generic `/records/:entity`, CSV/JSON export, global search, reports, webhooks, realtime events, PDFs, email templates) pass rows through `filterFields(ctx, entity, row)`, which removes any key whose effective access is `'hidden'`.
3. **Writes (`mergeCustomAttributes`):**
   - Keys with effective access `'hidden'` or `'read'` MUST NOT be writable. If a PATCH/POST payload explicitly submits a `'hidden'` or `'read'` key, `mergeCustomAttributes` rejects the request with `422 VALIDATION_ERROR` (path `customAttributes.<key>`), preserving stored values untouched.
   - `formula` and `rollup` fields are always read-only; any client write attempt returns `422`.
   - Definition metadata endpoint (`GET /custom-fields`) returns to a caller only the active definitions where effective field access is `'read'` or `'write'`, omitting internal validation regex `pattern` for `linked_customer` scopes.

---

## 3. Runtime Zod Compilation & Merge on Write

The v1.0 `compileCustomAttributesSchema` and `mergeCustomAttributes` behavior remains binding:
- Active definitions are compiled per `(tenantId, entityKey)` and cached against `entity_schema_revisions`, invalidated across replicas via `pg_notify('dynamic_crm_events', { type: 'schema.invalidated', ... })`.
- `mergeCustomAttributes` validates active writable keys, preserves stored keys outside caller's write access (archived or `read`/`hidden`), clears optional keys on explicit `null`, and rejects missing required keys (`422`).
- `lookup` fields (P1) store target UUID string, validated against target entity in the same tenant (and `scopePredicate` on write).

---

## 4. Filterable Custom-Field Strategy (20-Field Cap)

To prevent unindexed JSONB full scans on large tenant tables:
1. A field can be used in list filters, saved views, or report filters **only when `isFilterable = true`**.
2. At most **20 active fields per target entity** per tenant may have `isFilterable = true` (enforced by API and trigger `enforce_filterable_field_cap`). Attempting to filter on a non-filterable key returns `422 VALIDATION_ERROR`.
3. **Indexing:**
   - Equality / containment (`@>` / `?`) uses the existing `jsonb_ops` GIN index on `custom_attributes`.
   - Promoted hot numeric/date range keys use partial expression indexes (only rows matching the safe cast regex are indexed, matching the filter builder's SQL predicate):

```sql
CREATE INDEX crm_customers_seat_count_idx
  ON crm_customers (tenant_id, ((custom_attributes ->> 'seat_count')::numeric))
  WHERE deleted_at IS NULL
    AND (custom_attributes ->> 'seat_count') ~ '^-?[0-9]+(\.[0-9]+)?$';
```

4. **Query Safety:** Filter predicates are constructed strictly from an operator allowlist (`eq`, `neq`, `contains`, `in`, `gt`, `gte`, `lt`, `lte`, `is_null`, `is_not_null`) with bound parameters—never string-concatenated field paths or values.

---

## 5. Generic `/api/v1/records/:entity` API Contract

Supports all `custom_entity_definitions` keys (`custom:<key>`) and metadata-enabled core entities (`customers`, `contacts`, `leads`, `opportunities`, `activities`). Integrity-critical entities (`orders`, `invoices`, `stock_movements`, `tickets`) remain on their dedicated endpoints for writes while optionally supporting read-only saved views.

### 5.1 List & Filter (`GET /api/v1/records/:entity` or `POST /api/v1/records/:entity/query`)

Request (`POST /api/v1/records/site/query`):
```json
{
  "viewId": "c1a9f1d0-...",
  "filters": [
    { "field": "customAttributes.region", "op": "eq", "value": "ap-south" },
    { "field": "customAttributes.rack_count", "op": "gte", "value": 4 }
  ],
  "sort": { "field": "updatedAt", "dir": "desc" },
  "limit": 50,
  "cursor": null
}
```

Response (`200 OK`, already scoped by `scopePredicate` and stripped by `filterFields`):
```json
{
  "data": [
    {
      "id": "8e44b210-...",
      "entityKey": "site",
      "title": "Mumbai DC-1",
      "customerId": "5a11c300-...",
      "statusKey": null,
      "customAttributes": {
        "region": "ap-south",
        "rack_count": 12
      },
      "createdAt": "2026-12-01T08:00:00.000Z",
      "updatedAt": "2026-12-02T10:15:00.000Z"
    }
  ],
  "nextCursor": null
}
```

### 5.2 Create / Update (`POST /api/v1/records/:entity`, `PATCH /api/v1/records/:entity/:id`)

Request (`POST /api/v1/records/site`):
```json
{
  "title": "Mumbai DC-1",
  "customerId": "5a11c300-...",
  "customAttributes": {
    "region": "ap-south",
    "rack_count": 12
  }
}
```

Error (`422 VALIDATION_ERROR` when writing a `read`-only or invalid field):
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "requestId": "req-123",
    "details": [
      { "path": "customAttributes.rack_count", "code": "min", "message": "Must be >= 1" }
    ]
  }
}
```

### 5.3 Bulk Edit (`POST /api/v1/records/:entity/bulk`)

Accepts `{ ids: uuid[] (1..100), patch: Record<string, unknown> }`. Executes inside one `withTenant` transaction, enforcing `scopePredicate`, field write permissions, `mergeCustomAttributes` per row, and writes one `audit_logs` entry per modified record.

---

## 6. Relationships, Formulas, Rollups & Conditional Rules (P1)

### 6.1 Entity Relationships (`FR-DYN-07`)
- **Lookup:** Stored in `custom_attributes.<key>` as target UUID (for custom fields) or indexed relational FK. Server verifies target row exists in same tenant and passes `scopePredicate`.
- **Many-to-Many:** Stored in `entity_record_links` (`tenant_id`, `source_entity`, `source_id`, `target_entity`, `target_id`, `relation_key`) with forced RLS and same-tenant validation.

### 6.2 Sandboxed Formula & Rollup Grammar (`FR-DYN-08`)

Formulas are parsed into a typed AST at definition save time and evaluated purely in TypeScript — **`eval`, `new Function`, and dynamic code execution are strictly forbidden**.

Grammar (EBNF):
```ebnf
expr      := or_expr ;
or_expr   := and_expr ( "||" and_expr )* ;
and_expr  := cmp_expr ( "&&" cmp_expr )* ;
cmp_expr  := add_expr ( ("==" | "!=" | "<" | "<=" | ">" | ">=") add_expr )? ;
add_expr  := mul_expr ( ("+" | "-") mul_expr )* ;
mul_expr  := unary ( ("*" | "/") unary )* ;
unary     := ("!" | "-")? primary ;
primary   := NUMBER | STRING | BOOLEAN | IDENT | call | "(" expr ")" ;
call      := FUNC "(" ( expr ( "," expr )* )? ")" ;
```

- **Allowed functions:** `IF(cond, a, b)`, `ROUND(n, digits)`, `MIN(...)`, `MAX(...)`, `ABS(n)`, `CONCAT(...)`, `LOWER(s)`, `UPPER(s)`, `LEN(s)`, `COALESCE(...)`, `DAYS_BETWEEN(d1, d2)`, `ADD_DAYS(d, n)`, `TODAY()`.
- **Resource bounds:** Max AST depth `12`, max nodes `100`, max formula string `1000` chars; division by zero returns `null` (not `Infinity`/`NaN`); dependency cycle detection rejects circular formulas at save time (`422`).
- **Rollups:** Declarative `{ relationKey, targetField, aggregate: 'count' | 'sum' | 'avg' | 'min' | 'max', filter? }` computed via parameterized SQL aggregate over `entity_record_links` / lookup FKs and cached/recomputed on child writes.

### 6.3 Conditional Layouts (`FR-DYN-09`)

`custom_field_definitions.validation` (or `conditional_rules` JSON array on layout) supports declarative rules:
```json
{
  "when": { "field": "statusKey", "op": "eq", "value": "lost" },
  "then": { "visible": true, "required": true }
}
```
Evaluated identically by Angular `DynamicFormFactory` (dynamically toggling `Validators.required` / section visibility) and server `compileCustomAttributesSchema` (`superRefine`).

---

## 7. Saved Views (`FR-SRCH-01`)

`saved_views` stores named filter + sort + visible column configurations (`scope: 'personal' | 'tenant'`). Loading a view intersects `columns` with the caller's `field_permissions` so `hidden` columns are never displayed or exported even inside a shared view.

---

## 8. Angular Dynamic Form (`DynamicFormFactory` & `DynamicFormComponent`)

- Unchanged v1.0 standalone `OnPush` `FormGroup` + signal pattern.
- Updated for v1.1:
  - Respects `field_permissions` (`read` renders disabled/readonly input; `hidden` omitted).
  - Applies `conditional_rules` via reactive `valueChanges` subscription inside the component.
  - Supports `lookup` (async autocomplete overlay using `CdkConnectedOverlay`) and read-only `formula`/`rollup` display.
  - All validation messages map to i18n keys (`FR-EXP-01`).
