import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { roundHalfUp } from "@dynamic-crm/shared-types";
import type { Pool, PoolClient } from "pg";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { hashPassword } from "../auth/password.js";
import type { Notifier } from "../notifications/notifier.js";

export type IndustryTemplate = "it_services" | "ops_helpdesk" | "distribution_inventory";

const TEMPLATE_MODULES: Record<IndustryTemplate, Record<string, boolean>> = {
  it_services: {
    core: true,
    crm: true,
    orders_billing: true,
    inventory: false,
    service_desk: true,
    monitoring: true,
    automation_reporting: false,
  },
  ops_helpdesk: {
    core: true,
    crm: true,
    orders_billing: false,
    inventory: false,
    service_desk: true,
    monitoring: false,
    automation_reporting: true,
  },
  distribution_inventory: {
    core: true,
    crm: true,
    orders_billing: true,
    inventory: true,
    service_desk: false,
    monitoring: false,
    automation_reporting: false,
  },
};

export interface PublicSignupInput {
  companyName: string;
  slug: string;
  email: string;
  fullName: string;
  password: string;
  template: IndustryTemplate;
  planKey?: "starter" | "growth" | "enterprise" | undefined;
}

export interface CreateSupportGrantInput {
  duration: "1h" | "4h" | "24h";
  reason: string;
  allowWrite?: boolean | undefined;
}

export interface UpdateBrandingInput {
  primaryColor?: string | undefined;
  logoUrl?: string | null | undefined;
  customDomain?: string | null | undefined;
}

export class BillingService {
  constructor(
    private readonly pool: Pool,
    private readonly notifier: Notifier,
    private readonly razorpayWebhookSecret: string,
    private readonly stripeWebhookSecret = "dev-stripe-webhook-secret",
  ) {}

  async publicSignup(input: PublicSignupInput) {
    const existing = await this.pool.query<{ id: string }>(
      `SELECT id FROM lookup_user_by_email($1)`,
      [input.email],
    );
    if (existing.rows.length > 0) {
      throw new AppError(409, "CONFLICT", "An account with this email already exists");
    }

    const passwordHash = await hashPassword(input.password);
    const planKey = input.planKey ?? "starter";

    const signupRes = await this.pool.query<{ tenant_id: string }>(
      `SELECT public_signup_tenant($1, $2, $3, $4, $5, $6, $7) AS tenant_id`,
      [input.companyName, input.slug, input.email, input.fullName, passwordHash, input.template, planKey],
    );
    const tenantId = signupRes.rows[0]!.tenant_id;

    await withTenant(this.pool, tenantId, async (client) => {
      const modMap = TEMPLATE_MODULES[input.template];
      for (const [moduleKey, enabled] of Object.entries(modMap)) {
        await client.query(
          `INSERT INTO tenant_modules (tenant_id, module_key, enabled)
           VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id, module_key)
           DO UPDATE SET enabled = EXCLUDED.enabled`,
          [tenantId, moduleKey, enabled],
        );
      }

      if (input.template === "distribution_inventory") {
        const whRes = await client.query<{ id: string }>(
          `INSERT INTO warehouses (tenant_id, code, name, state_code)
           VALUES ($1, 'WH-MAIN', 'Main Warehouse', '27')
           ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [tenantId],
        );
        await client.query(
          `INSERT INTO warehouse_locations (tenant_id, warehouse_id, code, name)
           VALUES ($1, $2, 'BIN-01', 'Default Bin')
           ON CONFLICT (tenant_id, warehouse_id, code) DO NOTHING`,
          [tenantId, whRes.rows[0]!.id],
        );
        await client.query(
          `INSERT INTO roles (tenant_id, key, name, is_system)
           VALUES ($1, 'warehouse_clerk', 'Warehouse Clerk', false),
                  ($1, 'sales_manager', 'Sales Manager', false)
           ON CONFLICT DO NOTHING`,
          [tenantId],
        );
      } else if (input.template === "it_services") {
        await client.query(
          `INSERT INTO roles (tenant_id, key, name, is_system)
           VALUES ($1, 'technician', 'Technician', false),
                  ($1, 'account_manager', 'Account Manager', false)
           ON CONFLICT DO NOTHING`,
          [tenantId],
        );
      } else {
        await client.query(
          `INSERT INTO roles (tenant_id, key, name, is_system)
           VALUES ($1, 'ops_agent', 'Ops Agent', false)
           ON CONFLICT DO NOTHING`,
          [tenantId],
        );
      }

      // Create initial subscription row
      const planRes = await client.query<{ id: string }>(
        `SELECT id FROM plans WHERE key = $1 LIMIT 1`,
        [planKey],
      );
      if (planRes.rows[0]) {
        await client.query(
          `INSERT INTO tenant_subscriptions (tenant_id, plan_id, gateway, gateway_subscription_id, status, seats)
           VALUES ($1, $2, 'razorpay', $3, 'trialing', 1)`,
          [tenantId, planRes.rows[0].id, `sub_${tenantId.slice(0, 8)}`],
        );
      }
    });

    await this.notifier.sendEmail({
      to: input.email,
      subject: "Welcome to Dynamic CRM — verify your email",
      text: `Welcome ${input.fullName}! Your ${input.template} workspace (${input.slug}) is ready on a 14-day trial.`,
    });

    return {
      tenantId,
      slug: input.slug,
      template: input.template,
      planKey,
      subscriptionStatus: "trialing",
    };
  }

  async checkUserQuota(client: PoolClient, tenantId: string): Promise<void> {
    const planRes = await client.query<{ limits: { maxUsers?: number } }>(
      `SELECT p.limits
       FROM tenants t
       JOIN plans p ON p.id = t.plan_id
       WHERE t.id = $1`,
      [tenantId],
    );
    const maxUsers = planRes.rows[0]?.limits?.maxUsers;
    if (typeof maxUsers !== "number") return;

    const countRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM users WHERE tenant_id = $1 AND status = 'active'`,
      [tenantId],
    );
    if ((countRes.rows[0]?.cnt ?? 0) >= maxUsers) {
      throw new AppError(402, "PLAN_LIMIT_EXCEEDED", `Plan limit reached: maxUsers (${maxUsers})`);
    }
  }

  async createSupportGrant(input: CreateSupportGrantInput) {
    const ctx = requireContext();
    if (!ctx.effectivePermissions?.isOwner) {
      throw new AppError(403, "FORBIDDEN", "Only tenant Owner can grant support access");
    }
    const hours = input.duration === "1h" ? 1 : input.duration === "4h" ? 4 : 24;

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO support_access_grants (tenant_id, granted_by_user_id, reason, allow_write, expires_at)
         VALUES ($1, $2, $3, $4, now() + ($5 || ' hours')::interval)
         RETURNING id, tenant_id, granted_by_user_id, reason, allow_write, expires_at, created_at`,
        [ctx.tenantId, ctx.userId, input.reason, input.allowWrite ?? false, String(hours)],
      );
      const grant = res.rows[0];
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "support_grant.create",
        entityType: "support_access_grants",
        entityId: grant.id,
        beforeState: null,
        afterState: grant,
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });
      return grant;
    });
  }

  async listSupportGrants() {
    const ctx = requireContext();
    if (!ctx.effectivePermissions?.isOwner) {
      throw new AppError(403, "FORBIDDEN", "Only tenant Owner can view support grants");
    }
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, reason, allow_write, expires_at, revoked_at, created_at
         FROM support_access_grants
         WHERE tenant_id = $1
         ORDER BY created_at DESC`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async revokeSupportGrant(grantId: string) {
    const ctx = requireContext();
    if (!ctx.effectivePermissions?.isOwner) {
      throw new AppError(403, "FORBIDDEN", "Only tenant Owner can revoke support grants");
    }
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE support_access_grants
         SET revoked_at = now()
         WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
         RETURNING id, revoked_at`,
        [ctx.tenantId, grantId],
      );
      if (!res.rows[0]) {
        throw new AppError(404, "NOT_FOUND", "Support access grant not found");
      }
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "support_grant.revoke",
        entityType: "support_access_grants",
        entityId: grantId,
        beforeState: null,
        afterState: res.rows[0],
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });
      return res.rows[0];
    });
  }

  async getTenantBilling() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const tRes = await client.query(
        `SELECT t.id, t.slug::text, t.name, t.status, t.subscription_status, t.trial_ends_at,
                t.grace_until, t.delete_scheduled_at, t.branding, t.industry_template,
                p.key AS plan_key, p.name AS plan_name, p.price_monthly_inr_minor::text, p.limits
         FROM tenants t
         LEFT JOIN plans p ON p.id = t.plan_id
         WHERE t.id = $1`,
        [ctx.tenantId],
      );
      const mRes = await client.query(
        `SELECT module_key, enabled FROM tenant_modules WHERE tenant_id = $1 ORDER BY module_key ASC`,
        [ctx.tenantId],
      );
      const iRes = await client.query(
        `SELECT id, invoice_number, currency_code, subtotal_minor::text, gst_total_minor::text,
                grand_total_minor::text, status, issued_at
         FROM platform_invoices
         WHERE tenant_id = $1
         ORDER BY issued_at DESC`,
        [ctx.tenantId],
      );
      return {
        tenant: tRes.rows[0],
        modules: mRes.rows,
        invoices: iRes.rows,
      };
    });
  }

  async updateBranding(input: UpdateBrandingInput) {
    const ctx = requireContext();
    if (!ctx.effectivePermissions?.isOwner) {
      throw new AppError(403, "FORBIDDEN", "Only tenant Owner can update branding");
    }
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE tenants
         SET branding = branding || $2::jsonb
         WHERE id = $1
         RETURNING id, branding`,
        [ctx.tenantId, JSON.stringify(input)],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "tenant.branding.update",
        entityType: "tenants",
        entityId: ctx.tenantId,
        beforeState: null,
        afterState: res.rows[0]?.branding,
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });
      return res.rows[0];
    });
  }

  async exportTenantData() {
    const ctx = requireContext();
    if (!ctx.effectivePermissions?.isOwner) {
      throw new AppError(403, "FORBIDDEN", "Only tenant Owner can export tenant data");
    }
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const customers = (await client.query(`SELECT * FROM crm_customers WHERE tenant_id = $1`, [ctx.tenantId])).rows;
      const products = (await client.query(`SELECT * FROM products WHERE tenant_id = $1`, [ctx.tenantId])).rows;
      const roles = (await client.query(`SELECT id, key, name, is_owner FROM roles WHERE tenant_id = $1`, [ctx.tenantId])).rows;
      const bundle = {
        manifestVersion: "1.1",
        exportedAt: new Date().toISOString(),
        tenantId: ctx.tenantId,
        tables: {
          crm_customers: customers,
          products,
          roles,
        },
      };
      const res = await client.query(
        `INSERT INTO tenant_export_requests (tenant_id, requested_by_user_id, status, bundle_json, expires_at, completed_at)
         VALUES ($1, $2, 'completed', $3::jsonb, now() + interval '24 hours', now())
         RETURNING id, status, expires_at, completed_at`,
        [ctx.tenantId, ctx.userId, JSON.stringify(bundle)],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "tenant.export",
        entityType: "tenant_export_requests",
        entityId: res.rows[0].id,
        beforeState: null,
        afterState: { exportId: res.rows[0].id },
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });
      return {
        ...res.rows[0],
        bundle,
      };
    });
  }

  async scheduleTenantDeletion() {
    const ctx = requireContext();
    if (!ctx.effectivePermissions?.isOwner) {
      throw new AppError(403, "FORBIDDEN", "Only tenant Owner can schedule deletion");
    }
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE tenants
         SET delete_scheduled_at = now() + interval '14 days'
         WHERE id = $1
         RETURNING id, delete_scheduled_at`,
        [ctx.tenantId],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "tenant.delete.schedule",
        entityType: "tenants",
        entityId: ctx.tenantId,
        beforeState: null,
        afterState: res.rows[0],
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });
      return res.rows[0];
    });
  }

  async handleRazorpayWebhook(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
    payload: {
      eventId: string;
      eventType: string;
      gatewaySubscriptionId: string;
      amountMinor?: number | undefined;
    },
  ) {
    if (!signatureHeader) {
      throw new AppError(401, "UNAUTHENTICATED", "Missing Razorpay webhook signature");
    }
    const expected = createHmac("sha256", this.razorpayWebhookSecret).update(rawBody).digest("hex");
    const sigBuf = Buffer.from(signatureHeader, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid Razorpay webhook signature");
    }

    const dedup = await this.pool.query(
      `INSERT INTO billing_webhook_events (gateway, event_id, event_type, payload)
       VALUES ('razorpay', $1, $2, $3::jsonb)
       ON CONFLICT (gateway, event_id) DO NOTHING
       RETURNING id`,
      [payload.eventId, payload.eventType, JSON.stringify(payload)],
    );
    if (dedup.rowCount === 0) {
      return { deduplicated: true };
    }

    const subLookup = await this.pool.query<{
      tenant_id: string;
      subscription_id: string;
      plan_id: string;
      seats: number;
    }>(`SELECT * FROM platform_lookup_subscription_tenant($1)`, [payload.gatewaySubscriptionId]);
    const sub = subLookup.rows[0];
    if (!sub) {
      return { deduplicated: false, ignored: true };
    }

    if (payload.eventType === "subscription.charged") {
      await this.pool.query(
        `SELECT platform_set_tenant_status($1, 'active', 'active', NULL)`,
        [sub.tenant_id],
      );
      await withTenant(this.pool, sub.tenant_id, async (client) => {
        await client.query(
          `UPDATE tenant_subscriptions SET status = 'active' WHERE tenant_id = $1 AND id = $2`,
          [sub.tenant_id, sub.subscription_id],
        );
        const subtotal = BigInt(payload.amountMinor ?? 99900);
        const gst = roundHalfUp(subtotal * 1800n, 10000n);
        const grandTotal = subtotal + gst;
        await client.query(
          `INSERT INTO platform_invoices (tenant_id, subscription_id, invoice_number, currency_code, subtotal_minor, gst_total_minor, grand_total_minor, status)
           VALUES ($1, $2, $3, 'INR', $4, $5, $6, 'paid')`,
          [
            sub.tenant_id,
            sub.subscription_id,
            `PINV-${Date.now()}-${randomUUID().slice(0, 4)}`,
            subtotal.toString(),
            gst.toString(),
            grandTotal.toString(),
          ],
        );
      });
      return { deduplicated: false, subscriptionStatus: "active" };
    }

    if (payload.eventType === "subscription.pending" || payload.eventType === "invoice.payment_failed") {
      const graceUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      await this.pool.query(
        `SELECT platform_set_tenant_status($1, 'active', 'past_due', $2::timestamptz)`,
        [sub.tenant_id, graceUntil],
      );
      await withTenant(this.pool, sub.tenant_id, async (client) => {
        await client.query(
          `UPDATE tenant_subscriptions SET status = 'past_due' WHERE tenant_id = $1 AND id = $2`,
          [sub.tenant_id, sub.subscription_id],
        );
      });
      return { deduplicated: false, subscriptionStatus: "past_due", graceUntil };
    }

    return { deduplicated: false, eventType: payload.eventType };
  }

  async handleStripeWebhook(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
    payload: {
      eventId: string;
      eventType: string;
      gatewaySubscriptionId: string;
      amountMinor?: number | undefined;
    },
  ) {
    if (!signatureHeader) {
      throw new AppError(401, "UNAUTHENTICATED", "Missing Stripe webhook signature");
    }
    const expected = createHmac("sha256", this.stripeWebhookSecret).update(rawBody).digest("hex");
    const sigBuf = Buffer.from(signatureHeader, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid Stripe webhook signature");
    }

    const dedup = await this.pool.query(
      `INSERT INTO billing_webhook_events (gateway, event_id, event_type, payload)
       VALUES ('stripe', $1, $2, $3::jsonb)
       ON CONFLICT (gateway, event_id) DO NOTHING
       RETURNING id`,
      [payload.eventId, payload.eventType, JSON.stringify(payload)],
    );
    if (dedup.rowCount === 0) {
      return { deduplicated: true };
    }

    const subLookup = await this.pool.query<{
      tenant_id: string;
      subscription_id: string;
    }>(`SELECT * FROM platform_lookup_subscription_tenant($1)`, [payload.gatewaySubscriptionId]);
    const sub = subLookup.rows[0];
    if (!sub) {
      return { deduplicated: false, ignored: true };
    }

    if (payload.eventType === "invoice.paid" || payload.eventType === "customer.subscription.updated") {
      await this.pool.query(`SELECT platform_set_tenant_status($1, 'active', 'active', NULL)`, [sub.tenant_id]);
      await withTenant(this.pool, sub.tenant_id, async (client) => {
        await client.query(`UPDATE tenant_subscriptions SET status = 'active' WHERE tenant_id = $1 AND id = $2`, [
          sub.tenant_id,
          sub.subscription_id,
        ]);
      });
      return { deduplicated: false, subscriptionStatus: "active" };
    }

    if (payload.eventType === "invoice.payment_failed") {
      const graceUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      await this.pool.query(`SELECT platform_set_tenant_status($1, 'active', 'past_due', $2::timestamptz)`, [
        sub.tenant_id,
        graceUntil,
      ]);
      return { deduplicated: false, subscriptionStatus: "past_due", graceUntil };
    }

    return { deduplicated: false, eventType: payload.eventType };
  }
}
