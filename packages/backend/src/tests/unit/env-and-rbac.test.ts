import assert from "node:assert/strict";
import test from "node:test";
import { computeEffectivePermissions, roundHalfUp } from "@dynamic-crm/shared-types";
import { parseEnv } from "../../config/env.js";

test("parseEnv parses valid Cloudflare + Lightsail environment", () => {
  const env = parseEnv({
    NODE_ENV: "production",
    PORT: "3000",
    DATABASE_URL: "postgres://dynamic_crm_runtime:secret@db.internal:5432/dynamic_crm",
    CORS_ORIGINS: "https://app.example.com, https://admin.example.com",
    TRUST_PROXY_HOPS: "2",
    JWT_ED25519_KEYS: JSON.stringify({ k1: { publicKey: "pub" } }),
  });

  assert.equal(env.PORT, 3000);
  assert.equal(env.TRUST_PROXY_HOPS, 2);
  assert.deepEqual(env.CORS_ORIGINS, ["https://app.example.com", "https://admin.example.com"]);
  assert.equal(env.JWT_ED25519_KEYS["k1"]?.publicKey, "pub");
});

test("parseEnv fails fast on missing DATABASE_URL", () => {
  assert.throws(() => parseEnv({}), /DATABASE_URL/);
});

test("computeEffectivePermissions applies union policy across multiple roles", () => {
  const eff = computeEffectivePermissions([
    {
      isOwner: false,
      grants: [
        { permissionKey: "tickets.read", scope: "own", requireRecentMfa: false },
        { permissionKey: "customers.export", scope: "none", requireRecentMfa: false },
      ],
      fields: [{ entityKey: "crm_order_line", fieldKey: "vendor", access: "hidden" }],
    },
    {
      isOwner: false,
      grants: [{ permissionKey: "tickets.read", scope: "team", requireRecentMfa: true }],
      fields: [{ entityKey: "crm_order_line", fieldKey: "vendor", access: "read" }],
    },
  ]);

  assert.equal(eff.isOwner, false);
  assert.equal(eff.scopes.get("tickets.read"), "team");
  assert.equal(eff.mfaFlags.get("tickets.read"), true);
  assert.equal(eff.scopes.get("customers.export"), "none");
  assert.equal(eff.fields.get("crm_order_line")?.get("vendor"), "read");
});

test("roundHalfUp handles exact GST half-paise rounding", () => {
  assert.equal(roundHalfUp(10020n * 250n, 10000n), 251n);
  assert.equal(roundHalfUp(10005n * 900n, 10000n), 900n);
});
