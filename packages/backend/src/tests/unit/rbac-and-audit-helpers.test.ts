import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { computeEffectivePermissions } from "@dynamic-crm/shared-types";
import type { RequestContext } from "../../context/als.js";
import { redact } from "../../modules/audit/redact.js";
import { JwtService } from "../../modules/auth/jwt.js";
import {
  computeTotpCode,
  decryptMfaSecret,
  encryptMfaSecret,
  generateTotpSecret,
  verifyTotpCode,
} from "../../modules/auth/totp.js";
import { assertWritableFields, filterFields } from "../../modules/rbac/field-filter.js";
import { scopePredicate } from "../../modules/rbac/scope-predicate.js";

function makeCtx(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    requestId: "req-1",
    tenantId: "00000000-0000-0000-0000-000000000001",
    userId: "00000000-0000-0000-0000-000000000010",
    roleIds: ["00000000-0000-0000-0000-000000000100"],
    rolesRevision: 1,
    customerId: null,
    teamIds: ["00000000-0000-0000-0000-000000000200"],
    effectivePermissions: null,
    ingestNodeId: null,
    supportGrantId: null,
    ip: "127.0.0.1",
    ...overrides,
  };
}

test("audit.redact strips secrets recursively", () => {
  const output = redact({
    name: "Acme",
    passwordHash: "secret-hash",
    nested: { authorization: "Bearer xyz", apiToken: "tok", safe: 42 },
  });
  assert.equal(output.name, "Acme");
  assert.equal(output.passwordHash, "[redacted]");
  assert.equal(output.nested.authorization, "[redacted]");
  assert.equal(output.nested.apiToken, "[redacted]");
  assert.equal(output.nested.safe, 42);
});

test("rbac.field_filter_all_channels & field_write_readonly", () => {
  const eff = computeEffectivePermissions([
    {
      isOwner: false,
      grants: [{ permissionKey: "orders.read", scope: "linked_customer", requireRecentMfa: false }],
      fields: [
        { entityKey: "crm_order_line", fieldKey: "description", access: "read" },
        { entityKey: "crm_order_line", fieldKey: "vendor", access: "hidden" },
        { entityKey: "crm_order_line", fieldKey: "customAttributes.notes", access: "write" },
        { entityKey: "crm_order_line", fieldKey: "customAttributes.internal_margin", access: "hidden" },
      ],
    },
  ]);

  const ctx = makeCtx({ customerId: "cust-1", effectivePermissions: eff });
  const row = {
    id: "line-1",
    description: "Firewall",
    vendor: "Cisco Secret Vendor",
    unlistedSecret: "hidden-by-default-for-linked-customer",
    customAttributes: {
      notes: "Deliver Friday",
      internal_margin: "35%",
    },
  };

  const filtered = filterFields(ctx, "crm_order_line", row);
  assert.equal(filtered.description, "Firewall");
  assert.equal("vendor" in filtered, false);
  assert.equal("unlistedSecret" in filtered, false);
  assert.deepEqual(filtered.customAttributes, { notes: "Deliver Friday" });

  assert.throws(
    () => assertWritableFields(ctx, "crm_order_line", { description: "Tamper" }),
    /Field write not permitted/,
  );
  assert.throws(
    () =>
      assertWritableFields(ctx, "crm_order_line", {
        customAttributes: { internal_margin: "99%" },
      }),
    /Field write not permitted/,
  );
  assert.doesNotThrow(() =>
    assertWritableFields(ctx, "crm_order_line", {
      customAttributes: { notes: "Updated" },
    }),
  );
});

test("scopePredicate generates parameterized SQL for own, team, linked_customer, all, none", () => {
  const eff = computeEffectivePermissions([
    {
      isOwner: false,
      grants: [
        { permissionKey: "tickets.read", scope: "own", requireRecentMfa: false },
        { permissionKey: "leads.read", scope: "team", requireRecentMfa: false },
        { permissionKey: "customers.read", scope: "linked_customer", requireRecentMfa: false },
      ],
      fields: [],
    },
  ]);

  const ctx = makeCtx({ customerId: "cust-1", effectivePermissions: eff });
  const ownPred = scopePredicate(ctx, "crm_ticket", "t", "tickets.read", 2);
  assert.match(ownPred.sql, /t\.assignee_user_id = \$2/);
  assert.deepEqual(ownPred.params, [ctx.userId]);

  const teamPred = scopePredicate(ctx, "crm_lead", "l", "leads.read", 2);
  assert.match(teamPred.sql, /team_members/);
  assert.equal(teamPred.params.length, 3);

  const custPred = scopePredicate(ctx, "crm_customer", "c", "customers.read", 2);
  assert.equal(custPred.sql, "c.id = $2");
  assert.deepEqual(custPred.params, ["cust-1"]);

  const nonePred = scopePredicate(ctx, "crm_order", "o", "orders.read", 2);
  assert.equal(nonePred.sql, "FALSE");
});

test("auth.kid_rotation verifies old and new kid and rejects retired kid", async () => {
  const k1 = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const k2 = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const jwtOld = new JwtService("kid-1", { "kid-1": k1 }, 900);
  const jwtBoth = new JwtService("kid-2", { "kid-1": { publicKey: k1.publicKey }, "kid-2": k2 }, 900);
  const jwtRetired = new JwtService("kid-2", { "kid-2": k2 }, 900);

  const tokenOld = await jwtOld.signAccessToken({
    sub: "u1",
    tid: "t1",
    cid: null,
    ver: 1,
    kind: "access",
  });
  const tokenNew = await jwtBoth.signAccessToken({
    sub: "u1",
    tid: "t1",
    cid: null,
    ver: 1,
    kind: "access",
  });

  const c1 = await jwtBoth.verifyAccessToken(tokenOld);
  const c2 = await jwtBoth.verifyAccessToken(tokenNew);
  assert.equal(c1.sub, "u1");
  assert.equal(c2.sub, "u1");

  await assert.rejects(() => jwtRetired.verifyAccessToken(tokenOld), /Unknown signing key/);
});

test("TOTP secret encryption and RFC 6238 verification", () => {
  const secret = generateTotpSecret();
  const enc = encryptMfaSecret(secret, "test-mfa-encryption-key-32-bytes!");
  const dec = decryptMfaSecret(enc, "test-mfa-encryption-key-32-bytes!");
  assert.equal(dec, secret);

  const now = Date.now();
  const code = computeTotpCode(secret, now);
  assert.equal(verifyTotpCode(secret, code, now), true);
  assert.equal(verifyTotpCode(secret, "000000", now) && code !== "000000", false);
});
