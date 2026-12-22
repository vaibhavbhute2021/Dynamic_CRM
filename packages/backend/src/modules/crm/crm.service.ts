import type { Pool } from "pg";
import type { RequestContext } from "../../context/als.js";
import { lookupActiveTenantBySlug } from "../../db/privileged.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { mergeCustomAttributes } from "../dynamic-engine/compiler.js";
import type { DynamicEngineService } from "../dynamic-engine/dynamic-engine.service.js";
import { type FilterClause, buildFilterSql } from "../dynamic-engine/filter-builder.js";
import { assertWritableFields, filterFields, getFieldAccess } from "../rbac/field-filter.js";
import { scopePredicate } from "../rbac/scope-predicate.js";

export class CrmService {
  constructor(
    private readonly pool: Pool,
    private readonly dynamicEngine: DynamicEngineService,
  ) {}

  async listCustomers(
    ctx: RequestContext,
    opts: { filters: readonly FilterClause[]; limit: number; cursor?: string | undefined },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const defs = await this.dynamicEngine.getActiveDefinitions(client, ctx.tenantId, "crm_customer");
      const scope = scopePredicate(ctx, "crm_customer", "c", "customers.read", 2);
      const params: unknown[] = [ctx.tenantId, ...scope.params];

      const filterRes = buildFilterSql({
        ctx,
        entityKey: "crm_customer",
        alias: "c",
        filters: opts.filters,
        coreColumns: {
          name: "name",
          statusKey: "status_key",
          currencyCode: "currency_code",
        },
        definitions: defs,
        startParamIndex: params.length + 1,
      });
      params.push(...filterRes.params);

      let cursorSql = "TRUE";
      if (opts.cursor) {
        params.push(opts.cursor);
        cursorSql = `c.created_at < $${params.length}::timestamptz`;
      }
      params.push(opts.limit + 1);

      const { rows } = await client.query<{
        id: string;
        tenant_id: string;
        name: string;
        legal_name: string | null;
        slug: string | null;
        status_key: string;
        account_owner_user_id: string | null;
        billing_email: string | null;
        currency_code: string;
        timezone: string;
        gstin: string | null;
        state_code: string | null;
        notes: string | null;
        custom_attributes: Record<string, unknown>;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT c.id, c.tenant_id, c.name, c.legal_name, c.slug, c.status_key,
                c.account_owner_user_id, c.billing_email::text AS billing_email,
                c.currency_code, c.timezone, c.gstin, c.state_code, c.notes,
                c.custom_attributes, c.created_at, c.updated_at
         FROM crm_customers AS c
         WHERE c.tenant_id = $1 AND c.deleted_at IS NULL
           AND ${scope.sql} AND ${filterRes.sql} AND ${cursorSql}
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT $${params.length}`,
        params,
      );

      const hasMore = rows.length > opts.limit;
      const sliced = hasMore ? rows.slice(0, opts.limit) : rows;
      const last = sliced.at(-1);

      return {
        data: sliced.map((r) =>
          filterFields(ctx, "crm_customer", {
            id: r.id,
            tenantId: r.tenant_id,
            name: r.name,
            legalName: r.legal_name,
            slug: r.slug,
            statusKey: r.status_key,
            accountOwnerUserId: r.account_owner_user_id,
            billingEmail: r.billing_email,
            currencyCode: r.currency_code,
            timezone: r.timezone,
            gstin: r.gstin,
            stateCode: r.state_code,
            notes: r.notes,
            customAttributes: r.custom_attributes,
            createdAt: r.created_at.toISOString(),
            updatedAt: r.updated_at.toISOString(),
          }),
        ),
        nextCursor: hasMore && last ? last.created_at.toISOString() : null,
      };
    });
  }

  async getCustomer(ctx: RequestContext, id: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_customer", "c", "customers.read", 3);
      const { rows } = await client.query<{
        id: string;
        tenant_id: string;
        name: string;
        legal_name: string | null;
        slug: string | null;
        status_key: string;
        account_owner_user_id: string | null;
        billing_email: string | null;
        currency_code: string;
        timezone: string;
        gstin: string | null;
        state_code: string | null;
        notes: string | null;
        custom_attributes: Record<string, unknown>;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT c.id, c.tenant_id, c.name, c.legal_name, c.slug, c.status_key,
                c.account_owner_user_id, c.billing_email::text AS billing_email,
                c.currency_code, c.timezone, c.gstin, c.state_code, c.notes,
                c.custom_attributes, c.created_at, c.updated_at
         FROM crm_customers AS c
         WHERE c.tenant_id = $1 AND c.id = $2 AND c.deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, id, ...scope.params],
      );
      const r = rows[0];
      if (!r) {
        throw new AppError(404, "NOT_FOUND", "Customer not found");
      }
      return filterFields(ctx, "crm_customer", {
        id: r.id,
        tenantId: r.tenant_id,
        name: r.name,
        legalName: r.legal_name,
        slug: r.slug,
        statusKey: r.status_key,
        accountOwnerUserId: r.account_owner_user_id,
        billingEmail: r.billing_email,
        currencyCode: r.currency_code,
        timezone: r.timezone,
        gstin: r.gstin,
        stateCode: r.state_code,
        notes: r.notes,
        customAttributes: r.custom_attributes,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      });
    });
  }

  async createCustomer(
    ctx: RequestContext,
    input: {
      name: string;
      legalName?: string | null | undefined;
      slug?: string | null | undefined;
      statusKey?: string | undefined;
      accountOwnerUserId?: string | null | undefined;
      billingEmail?: string | null | undefined;
      currencyCode?: string | undefined;
      timezone?: string | undefined;
      gstin?: string | null | undefined;
      stateCode?: string | null | undefined;
      notes?: string | null | undefined;
      customAttributes?: Record<string, unknown> | undefined;
    },
  ) {
    assertWritableFields(ctx, "crm_customer", input);

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const defs = await this.dynamicEngine.getActiveDefinitions(client, ctx.tenantId, "crm_customer");
      const merged = mergeCustomAttributes({
        definitions: defs,
        stored: {},
        patch: input.customAttributes,
        mode: "create",
        clientVisibleOnly: ctx.customerId !== null,
        fieldAccessResolver: (fk) => getFieldAccess(ctx, "crm_customer", fk),
      });

      const statusRes = await client.query<{ key: string }>(
        `SELECT key FROM status_definitions
         WHERE tenant_id = $1 AND entity_type = 'crm_customer' AND is_initial = true AND archived_at IS NULL`,
        [ctx.tenantId],
      );
      const statusKey = input.statusKey ?? statusRes.rows[0]?.key ?? "prospect";

      const { rows } = await client.query<{
        id: string;
        tenant_id: string;
        name: string;
        status_key: string;
        currency_code: string;
        timezone: string;
        custom_attributes: Record<string, unknown>;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO crm_customers (
           tenant_id, name, legal_name, slug, status_key, account_owner_user_id,
           billing_email, currency_code, timezone, gstin, state_code, notes,
           custom_attributes, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14)
         RETURNING id, tenant_id, name, status_key, currency_code, timezone, custom_attributes, created_at, updated_at`,
        [
          ctx.tenantId,
          input.name,
          input.legalName ?? null,
          input.slug ?? null,
          statusKey,
          input.accountOwnerUserId ?? ctx.userId,
          input.billingEmail ?? null,
          input.currencyCode ?? "INR",
          input.timezone ?? "Asia/Kolkata",
          input.gstin ?? null,
          input.stateCode ?? null,
          input.notes ?? null,
          JSON.stringify(merged),
          ctx.userId,
        ],
      );

      const r = rows[0]!;
      const result = {
        id: r.id,
        tenantId: r.tenant_id,
        name: r.name,
        statusKey: r.status_key,
        currencyCode: r.currency_code,
        timezone: r.timezone,
        customAttributes: r.custom_attributes,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      };

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.customer.create",
        entityType: "crm_customer",
        entityId: r.id,
        beforeState: null,
        afterState: result,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return filterFields(ctx, "crm_customer", result);
    });
  }

  async createContact(
    ctx: RequestContext,
    customerId: string,
    input: {
      fullName: string;
      email?: string | null | undefined;
      phone?: string | null | undefined;
      jobTitle?: string | null | undefined;
      isPrimary?: boolean | undefined;
      customAttributes?: Record<string, unknown> | undefined;
    },
  ) {
    assertWritableFields(ctx, "crm_contact", input);

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const custRes = await client.query(
        "SELECT id FROM crm_customers WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
        [ctx.tenantId, customerId],
      );
      if (custRes.rowCount === 0) {
        throw new AppError(404, "NOT_FOUND", "Customer not found");
      }

      if (input.isPrimary) {
        await client.query(
          "UPDATE crm_contacts SET is_primary = false WHERE tenant_id = $1 AND customer_id = $2 AND is_primary = true AND deleted_at IS NULL",
          [ctx.tenantId, customerId],
        );
      }

      const defs = await this.dynamicEngine.getActiveDefinitions(client, ctx.tenantId, "crm_contact");
      const merged = mergeCustomAttributes({
        definitions: defs,
        stored: {},
        patch: input.customAttributes,
        mode: "create",
        clientVisibleOnly: ctx.customerId !== null,
      });

      const { rows } = await client.query<{
        id: string;
        customer_id: string;
        full_name: string;
        email: string | null;
        is_primary: boolean;
        custom_attributes: Record<string, unknown>;
      }>(
        `INSERT INTO crm_contacts (tenant_id, customer_id, full_name, email, phone, job_title, is_primary, custom_attributes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         RETURNING id, customer_id, full_name, email::text AS email, is_primary, custom_attributes`,
        [
          ctx.tenantId,
          customerId,
          input.fullName,
          input.email ?? null,
          input.phone ?? null,
          input.jobTitle ?? null,
          input.isPrimary ?? false,
          JSON.stringify(merged),
        ],
      );

      const r = rows[0]!;
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.contact.create",
        entityType: "crm_contact",
        entityId: r.id,
        beforeState: null,
        afterState: r,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return filterFields(ctx, "crm_contact", {
        id: r.id,
        customerId: r.customer_id,
        fullName: r.full_name,
        email: r.email,
        isPrimary: r.is_primary,
        customAttributes: r.custom_attributes,
      });
    });
  }

  async createLead(
    ctx: RequestContext,
    input: {
      fullName: string;
      companyName?: string | null | undefined;
      email?: string | null | undefined;
      phone?: string | null | undefined;
      source?: string | undefined;
      customAttributes?: Record<string, unknown> | undefined;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        full_name: string;
        company_name: string | null;
        email: string | null;
        status_key: string;
      }>(
        `INSERT INTO crm_leads (tenant_id, owner_user_id, full_name, company_name, email, phone, source, custom_attributes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
         RETURNING id, full_name, company_name, email::text AS email, status_key`,
        [
          ctx.tenantId,
          ctx.userId,
          input.fullName,
          input.companyName ?? null,
          input.email ?? null,
          input.phone ?? null,
          input.source ?? "manual",
          JSON.stringify(input.customAttributes ?? {}),
          ctx.userId,
        ],
      );

      const r = rows[0]!;
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.lead.create",
        entityType: "crm_lead",
        entityId: r.id,
        beforeState: null,
        afterState: r,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return filterFields(ctx, "crm_lead", {
        id: r.id,
        fullName: r.full_name,
        companyName: r.company_name,
        email: r.email,
        statusKey: r.status_key,
      });
    });
  }

  async convertLead(
    ctx: RequestContext,
    leadId: string,
    opts: { createOpportunity?: boolean | undefined; opportunityName?: string | undefined; amountMinor?: number | undefined },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_lead", "", "leads.convert", 3);
      const leadRes = await client.query<{
        id: string;
        full_name: string;
        company_name: string | null;
        email: string | null;
        phone: string | null;
        converted_at: Date | null;
      }>(
        `SELECT id, full_name, company_name, email::text AS email, phone, converted_at
         FROM crm_leads
         WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, leadId, ...scope.params],
      );
      const lead = leadRes.rows[0];
      if (!lead) {
        throw new AppError(404, "NOT_FOUND", "Lead not found");
      }
      if (lead.converted_at) {
        throw new AppError(409, "CONFLICT", "Lead already converted");
      }

      const custRes = await client.query<{ id: string }>(
        `INSERT INTO crm_customers (tenant_id, name, status_key, account_owner_user_id, created_by)
         VALUES ($1, $2, 'active', $3, $3)
         RETURNING id`,
        [ctx.tenantId, lead.company_name || lead.full_name, ctx.userId],
      );
      const customerId = custRes.rows[0]!.id;

      const contRes = await client.query<{ id: string }>(
        `INSERT INTO crm_contacts (tenant_id, customer_id, full_name, email, phone, is_primary)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        [ctx.tenantId, customerId, lead.full_name, lead.email, lead.phone],
      );
      const contactId = contRes.rows[0]!.id;

      let opportunityId: string | null = null;
      if (opts.createOpportunity) {
        const oppRes = await client.query<{ id: string }>(
          `INSERT INTO crm_opportunities (tenant_id, customer_id, owner_user_id, name, status_key, amount_minor, currency_code, created_by)
           VALUES ($1, $2, $3, $4, 'lead', $5, 'INR', $3)
           RETURNING id`,
          [
            ctx.tenantId,
            customerId,
            ctx.userId,
            opts.opportunityName ?? `${lead.company_name || lead.full_name} Deal`,
            opts.amountMinor ?? null,
          ],
        );
        opportunityId = oppRes.rows[0]!.id;
      }

      await client.query(
        `UPDATE crm_leads
         SET status_key = 'converted',
             converted_at = now(),
             converted_customer_id = $3,
             converted_contact_id = $4,
             converted_opportunity_id = $5
         WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, leadId, customerId, contactId, opportunityId],
      );

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.lead.convert",
        entityType: "crm_lead",
        entityId: leadId,
        beforeState: { statusKey: "new" },
        afterState: { customerId, contactId, opportunityId },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return { customerId, contactId, opportunityId };
    });
  }

  async captureWebToLead(
    tenantSlug: string,
    input: { fullName: string; companyName?: string | null | undefined; email?: string | null | undefined; phone?: string | null | undefined },
    ip: string,
    requestId: string,
  ): Promise<{ accepted: boolean; leadId: string }> {
    const tenantId = await lookupActiveTenantBySlug(this.pool, tenantSlug);
    if (!tenantId) {
      throw new AppError(404, "NOT_FOUND", "Tenant not found");
    }

    const leadId = await withTenant(this.pool, tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO crm_leads (tenant_id, full_name, company_name, email, phone, source)
         VALUES ($1, $2, $3, $4, $5, 'web_to_lead')
         RETURNING id`,
        [tenantId, input.fullName, input.companyName ?? null, input.email ?? null, input.phone ?? null],
      );
      await insertAuditLog(client, {
        tenantId,
        actorUserId: null,
        action: "crm.lead.web_capture",
        entityType: "crm_lead",
        entityId: rows[0]!.id,
        beforeState: null,
        afterState: { source: "web_to_lead" },
        ip,
        requestId,
      });
      return rows[0]!.id;
    });

    return { accepted: true, leadId };
  }

  async createActivity(
    ctx: RequestContext,
    input: {
      entityType: string;
      entityId: string;
      customerId?: string | null | undefined;
      kind: "note" | "task" | "reminder" | "call" | "meeting";
      subject: string;
      body?: string | undefined;
      dueAt?: string | null | undefined;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        kind: string;
        subject: string;
        body: string;
        created_at: Date;
      }>(
        `INSERT INTO crm_activities (tenant_id, entity_type, entity_id, customer_id, owner_user_id, kind, subject, body, due_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $5)
         RETURNING id, kind, subject, body, created_at`,
        [
          ctx.tenantId,
          input.entityType,
          input.entityId,
          input.customerId ?? null,
          ctx.userId,
          input.kind,
          input.subject,
          input.body ?? "",
          input.dueAt ?? null,
        ],
      );

      const r = rows[0]!;
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.activity.create",
        entityType: "crm_activity",
        entityId: r.id,
        beforeState: null,
        afterState: r,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return {
        id: r.id,
        kind: r.kind,
        subject: r.subject,
        body: r.body,
        createdAt: r.created_at.toISOString(),
      };
    });
  }

  async updateCustomer(
    ctx: RequestContext,
    id: string,
    input: {
      name?: string | undefined;
      legalName?: string | null | undefined;
      statusKey?: string | undefined;
      billingEmail?: string | null | undefined;
      notes?: string | null | undefined;
      gstin?: string | null | undefined;
      stateCode?: string | null | undefined;
      customAttributes?: Record<string, unknown> | undefined;
    },
  ) {
    assertWritableFields(ctx, "crm_customer", input);
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_customer", "c", "customers.update", 3);
      const existing = await client.query<{
        id: string;
        name: string;
        legal_name: string | null;
        status_key: string;
        billing_email: string | null;
        notes: string | null;
        gstin: string | null;
        state_code: string | null;
        custom_attributes: Record<string, unknown>;
      }>(
        `SELECT c.id, c.name, c.legal_name, c.status_key, c.billing_email::text AS billing_email,
                c.notes, c.gstin, c.state_code, c.custom_attributes
         FROM crm_customers AS c
         WHERE c.tenant_id = $1 AND c.id = $2 AND c.deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, id, ...scope.params],
      );
      const row = existing.rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Customer not found");
      const defs = await this.dynamicEngine.getActiveDefinitions(client, ctx.tenantId, "crm_customer");
      const merged = mergeCustomAttributes({
        definitions: defs,
        stored: row.custom_attributes,
        patch: input.customAttributes,
        mode: "update",
        clientVisibleOnly: ctx.customerId !== null,
        fieldAccessResolver: (fk) => getFieldAccess(ctx, "crm_customer", fk),
      });
      const { rows } = await client.query(
        `UPDATE crm_customers
         SET name = $3, legal_name = $4, status_key = $5, billing_email = $6, notes = $7,
             gstin = $8, state_code = $9, custom_attributes = $10::jsonb
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, name, status_key, custom_attributes, updated_at`,
        [
          ctx.tenantId,
          id,
          input.name ?? row.name,
          input.legalName !== undefined ? input.legalName : row.legal_name,
          input.statusKey ?? row.status_key,
          input.billingEmail !== undefined ? input.billingEmail : row.billing_email,
          input.notes !== undefined ? input.notes : row.notes,
          input.gstin !== undefined ? input.gstin : row.gstin,
          input.stateCode !== undefined ? input.stateCode : row.state_code,
          JSON.stringify(merged),
        ],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.customer.update",
        entityType: "crm_customer",
        entityId: id,
        beforeState: row,
        afterState: rows[0],
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return filterFields(ctx, "crm_customer", {
        id,
        name: rows[0].name,
        statusKey: rows[0].status_key,
        customAttributes: rows[0].custom_attributes,
      });
    });
  }

  async deleteCustomer(ctx: RequestContext, id: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_customer", "c", "customers.delete", 3);
      const { rows } = await client.query<{ id: string }>(
        `UPDATE crm_customers AS c SET deleted_at = now()
         WHERE c.tenant_id = $1 AND c.id = $2 AND c.deleted_at IS NULL AND ${scope.sql}
         RETURNING c.id`,
        [ctx.tenantId, id, ...scope.params],
      );
      if (!rows[0]) throw new AppError(404, "NOT_FOUND", "Customer not found");
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.customer.delete",
        entityType: "crm_customer",
        entityId: id,
        beforeState: { id },
        afterState: { deleted: true },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id, deleted: true };
    });
  }

  async updateContact(
    ctx: RequestContext,
    customerId: string,
    contactId: string,
    input: {
      fullName?: string | undefined;
      email?: string | null | undefined;
      phone?: string | null | undefined;
      jobTitle?: string | null | undefined;
      isPrimary?: boolean | undefined;
      customAttributes?: Record<string, unknown> | undefined;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_contact", "c", "contacts.update", 4);
      const existing = await client.query(
        `SELECT c.id, c.full_name, c.email::text AS email, c.phone, c.job_title, c.is_primary
         FROM crm_contacts AS c
         WHERE c.tenant_id = $1 AND c.customer_id = $2 AND c.id = $3 AND c.deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, customerId, contactId, ...scope.params],
      );
      const row = existing.rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Contact not found");
      if (input.isPrimary) {
        await client.query(
          "UPDATE crm_contacts SET is_primary = false WHERE tenant_id = $1 AND customer_id = $2 AND is_primary = true AND deleted_at IS NULL",
          [ctx.tenantId, customerId],
        );
      }
      const { rows } = await client.query(
        `UPDATE crm_contacts
         SET full_name = $4, email = $5, phone = $6, job_title = $7, is_primary = $8
         WHERE tenant_id = $1 AND customer_id = $2 AND id = $3
         RETURNING id, customer_id, full_name, email::text AS email, phone, job_title, is_primary`,
        [
          ctx.tenantId,
          customerId,
          contactId,
          input.fullName ?? row.full_name,
          input.email === undefined ? row.email : input.email,
          input.phone === undefined ? row.phone : input.phone,
          input.jobTitle === undefined ? row.job_title : input.jobTitle,
          input.isPrimary ?? row.is_primary,
        ],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.contact.update",
        entityType: "crm_contact",
        entityId: contactId,
        beforeState: row,
        afterState: rows[0],
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return filterFields(ctx, "crm_contact", {
        id: rows[0].id,
        customerId: rows[0].customer_id,
        fullName: rows[0].full_name,
        email: rows[0].email,
        phone: rows[0].phone,
        jobTitle: rows[0].job_title,
        isPrimary: rows[0].is_primary,
      });
    });
  }

  async listContacts(ctx: RequestContext, customerId: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_contact", "c", "contacts.read", 3);
      const { rows } = await client.query(
        `SELECT c.id, c.customer_id, c.full_name, c.email::text AS email, c.phone, c.job_title, c.is_primary, c.custom_attributes
         FROM crm_contacts AS c
         WHERE c.tenant_id = $1 AND c.customer_id = $2 AND c.deleted_at IS NULL AND ${scope.sql}
         ORDER BY c.is_primary DESC, c.full_name ASC`,
        [ctx.tenantId, customerId, ...scope.params],
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_contact", {
          id: r.id,
          customerId: r.customer_id,
          fullName: r.full_name,
          email: r.email,
          phone: r.phone,
          jobTitle: r.job_title,
          isPrimary: r.is_primary,
          customAttributes: r.custom_attributes,
        }),
      );
    });
  }

  async listLeads(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_lead", "l", "leads.read", 2);
      const { rows } = await client.query(
        `SELECT l.id, l.full_name, l.company_name, l.email::text AS email, l.phone, l.status_key, l.source, l.converted_at
         FROM crm_leads AS l
         WHERE l.tenant_id = $1 AND l.deleted_at IS NULL AND ${scope.sql}
         ORDER BY l.created_at DESC
         LIMIT 200`,
        [ctx.tenantId, ...scope.params],
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_lead", {
          id: r.id,
          fullName: r.full_name,
          companyName: r.company_name,
          email: r.email,
          phone: r.phone,
          statusKey: r.status_key,
          source: r.source,
          convertedAt: r.converted_at,
        }),
      );
    });
  }

  async listOpportunities(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_opportunity", "o", "opportunities.read", 2);
      const { rows } = await client.query(
        `SELECT o.id, o.customer_id, o.name, o.status_key, o.amount_minor, o.currency_code, o.owner_user_id, o.custom_attributes
         FROM crm_opportunities AS o
         WHERE o.tenant_id = $1 AND o.deleted_at IS NULL AND ${scope.sql}
         ORDER BY o.created_at DESC
         LIMIT 200`,
        [ctx.tenantId, ...scope.params],
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_opportunity", {
          id: r.id,
          customerId: r.customer_id,
          name: r.name,
          statusKey: r.status_key,
          amountMinor: r.amount_minor === null ? null : Number(r.amount_minor),
          currencyCode: r.currency_code,
          ownerUserId: r.owner_user_id,
          customAttributes: r.custom_attributes,
        }),
      );
    });
  }

  async createOpportunity(
    ctx: RequestContext,
    input: {
      customerId: string;
      name: string;
      statusKey?: string | undefined;
      amountMinor?: number | null | undefined;
      currencyCode?: string | undefined;
      customAttributes?: Record<string, unknown> | undefined;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const statusRes = await client.query<{ key: string }>(
        `SELECT key FROM status_definitions
         WHERE tenant_id = $1 AND entity_type = 'crm_opportunity' AND is_initial = true AND archived_at IS NULL`,
        [ctx.tenantId],
      );
      const statusKey = input.statusKey ?? statusRes.rows[0]?.key ?? "lead";
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO crm_opportunities (tenant_id, customer_id, owner_user_id, name, status_key, amount_minor, currency_code, custom_attributes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $3)
         RETURNING id`,
        [
          ctx.tenantId,
          input.customerId,
          ctx.userId,
          input.name,
          statusKey,
          input.amountMinor ?? null,
          input.currencyCode ?? "INR",
          JSON.stringify(input.customAttributes ?? {}),
        ],
      );
      const id = rows[0]!.id;
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.opportunity.create",
        entityType: "crm_opportunity",
        entityId: id,
        beforeState: null,
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id, ...input, statusKey };
    });
  }

  async updateOpportunity(
    ctx: RequestContext,
    id: string,
    input: { name?: string | undefined; statusKey?: string | undefined; amountMinor?: number | null | undefined },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_opportunity", "o", "opportunities.update", 3);
      const existing = await client.query<{ id: string; name: string; status_key: string; amount_minor: string | null }>(
        `SELECT o.id, o.name, o.status_key, o.amount_minor
         FROM crm_opportunities AS o
         WHERE o.tenant_id = $1 AND o.id = $2 AND o.deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, id, ...scope.params],
      );
      const row = existing.rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Opportunity not found");
      if (input.statusKey && input.statusKey !== row.status_key) {
        const allowed = await client.query(
          `SELECT 1 FROM status_transitions
           WHERE tenant_id = $1 AND entity_type = 'crm_opportunity' AND from_key = $2 AND to_key = $3`,
          [ctx.tenantId, row.status_key, input.statusKey],
        );
        if ((allowed.rowCount ?? 0) === 0) {
          throw new AppError(422, "VALIDATION_ERROR", "Invalid opportunity status transition");
        }
      }
      const { rows } = await client.query(
        `UPDATE crm_opportunities
         SET name = $3, status_key = $4, amount_minor = $5
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, name, status_key, amount_minor`,
        [
          ctx.tenantId,
          id,
          input.name ?? row.name,
          input.statusKey ?? row.status_key,
          input.amountMinor !== undefined ? input.amountMinor : row.amount_minor,
        ],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.opportunity.update",
        entityType: "crm_opportunity",
        entityId: id,
        beforeState: row,
        afterState: rows[0],
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return {
        id,
        name: rows[0].name,
        statusKey: rows[0].status_key,
        amountMinor: rows[0].amount_minor === null ? null : Number(rows[0].amount_minor),
      };
    });
  }

  async listActivities(ctx: RequestContext, entityType?: string, entityId?: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_activity", "a", "activities.read", 2);
      const params: unknown[] = [ctx.tenantId, ...scope.params];
      let extra = "TRUE";
      if (entityType && entityId) {
        params.push(entityType, entityId);
        extra = `a.entity_type = $${params.length - 1} AND a.entity_id = $${params.length}`;
      }
      const { rows } = await client.query(
        `SELECT a.id, a.entity_type, a.entity_id, a.customer_id, a.kind, a.subject, a.body, a.due_at, a.completed_at, a.created_at
         FROM crm_activities AS a
         WHERE a.tenant_id = $1 AND a.deleted_at IS NULL AND ${scope.sql} AND ${extra}
         ORDER BY a.created_at DESC
         LIMIT 200`,
        params,
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_activity", {
          id: r.id,
          entityType: r.entity_type,
          entityId: r.entity_id,
          customerId: r.customer_id,
          kind: r.kind,
          subject: r.subject,
          body: r.body,
          dueAt: r.due_at,
          completedAt: r.completed_at,
          createdAt: r.created_at,
        }),
      );
    });
  }

  async updateActivity(
    ctx: RequestContext,
    id: string,
    input: {
      subject?: string | undefined;
      body?: string | null | undefined;
      dueAt?: string | null | undefined;
      completedAt?: string | null | undefined;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_activity", "a", "activities.update", 3);
      const existing = await client.query(
        `SELECT a.id, a.subject, a.body, a.due_at, a.completed_at
         FROM crm_activities AS a
         WHERE a.tenant_id = $1 AND a.id = $2 AND a.deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, id, ...scope.params],
      );
      const row = existing.rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Activity not found");
      const { rows } = await client.query(
        `UPDATE crm_activities
         SET subject = $3, body = $4, due_at = $5, completed_at = $6
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, subject, body, due_at, completed_at`,
        [
          ctx.tenantId,
          id,
          input.subject ?? row.subject,
          input.body === undefined ? row.body : input.body,
          input.dueAt === undefined ? row.due_at : input.dueAt,
          input.completedAt === undefined ? row.completed_at : input.completedAt,
        ],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.activity.update",
        entityType: "crm_activity",
        entityId: id,
        beforeState: row,
        afterState: rows[0],
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return filterFields(ctx, "crm_activity", {
        id: rows[0].id,
        subject: rows[0].subject,
        body: rows[0].body,
        dueAt: rows[0].due_at,
        completedAt: rows[0].completed_at,
      });
    });
  }
}
