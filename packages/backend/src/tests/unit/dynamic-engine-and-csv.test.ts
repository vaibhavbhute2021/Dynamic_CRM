import assert from "node:assert/strict";
import test from "node:test";
import type { CustomFieldDefinition } from "@dynamic-crm/shared-types";
import { compileCustomAttributesSchema, mergeCustomAttributes } from "../../modules/dynamic-engine/compiler.js";
import { evaluateFormulaAst, parseFormulaAst } from "../../modules/dynamic-engine/formula-ast.js";
import { escapeCsvCell, parseCsv, serializeCsv } from "../../modules/import-export/csv-utils.js";

const SAMPLE_DEFS: CustomFieldDefinition[] = [
  {
    id: "f1",
    targetEntity: "crm_customer",
    customEntityId: null,
    key: "plan",
    label: "Plan",
    dataType: "enum",
    required: true,
    isFilterable: true,
    exposedToClient: true,
    helpText: null,
    enumOptions: [
      { value: "gold", label: "Gold" },
      { value: "silver", label: "Silver" },
      { value: "legacy", label: "Legacy", retired: true },
    ],
    validation: {},
    layout: { section: "Details", width: "half" },
    sortOrder: 1,
    archivedAt: null,
  },
  {
    id: "f2",
    targetEntity: "crm_customer",
    customEntityId: null,
    key: "internal_code",
    label: "Internal Code",
    dataType: "text",
    required: false,
    isFilterable: false,
    exposedToClient: false,
    helpText: null,
    enumOptions: [],
    validation: { maxLength: 20 },
    layout: { section: "Internal", width: "half" },
    sortOrder: 2,
    archivedAt: null,
  },
];

test("dyn.compileCustomAttributesSchema & mergeCustomAttributes enforce required, retired, and clientVisibleOnly", () => {
  const schema = compileCustomAttributesSchema(SAMPLE_DEFS, { mode: "create", enforceRetired: true });
  assert.equal(schema.safeParse({ plan: "gold" }).success, true);
  assert.equal(schema.safeParse({ plan: "legacy" }).success, false);
  assert.equal(schema.safeParse({}).success, false);

  // Update keeps existing retired option if unchanged, preserves hidden internal key
  const merged = mergeCustomAttributes({
    definitions: SAMPLE_DEFS,
    stored: { plan: "legacy", internal_code: "SEC-1" },
    patch: { plan: "legacy" },
    mode: "update",
    clientVisibleOnly: true,
  });
  assert.deepEqual(merged, { plan: "legacy", internal_code: "SEC-1" });

  // Client patching internal key fails 422
  assert.throws(
    () =>
      mergeCustomAttributes({
        definitions: SAMPLE_DEFS,
        stored: { plan: "gold" },
        patch: { internal_code: "hack" },
        mode: "update",
        clientVisibleOnly: true,
      }),
    /Custom field cannot be written/,
  );
});

test("dyn.sandboxed_formula_ast evaluates safely and enforces bounds", () => {
  const ast = parseFormulaAst('IF(amount >= 1000, ROUND(amount * 0.18, 2), 0)');
  assert.equal(evaluateFormulaAst(ast, { amount: 2500 }), 450);
  assert.equal(evaluateFormulaAst(ast, { amount: 500 }), 0);

  const divZero = parseFormulaAst("a / b");
  assert.equal(evaluateFormulaAst(divZero, { a: 10, b: 0 }), null);

  assert.throws(() => parseFormulaAst("eval('1+1')"), /Function not allowed/);
});

test("imp.csv_export_formula_injection_escape neutralizes spreadsheet formulas", () => {
  assert.equal(escapeCsvCell("=CMD|'/C calc'!A0"), "'=CMD|'/C calc'!A0");
  assert.equal(escapeCsvCell("+1+1"), "'+1+1");
  assert.equal(escapeCsvCell("-1+1"), "'-1+1");
  assert.equal(escapeCsvCell("@SUM(A1)"), "'@SUM(A1)");

  const csv = serializeCsv(["name", "notes"], [{ name: "Acme", notes: "=1+1" }]);
  assert.equal(csv, "name,notes\nAcme,'=1+1");

  const parsed = parseCsv("name,customAttributes.plan\nAcme,gold");
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0]!["name"], "Acme");
});
