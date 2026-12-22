import type { Pool } from "pg";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { verifyPassword } from "../auth/password.js";
import { decryptMfaSecret, verifyTotpCode } from "../auth/totp.js";
import type { PlatformJwtService } from "./platform-jwt.js";

export interface PlatformLoginInput {
  email: string;
  password: string;
  totpCode: string;
}

export class PlatformService {
  constructor(
    private readonly pool: Pool,
    private readonly platformJwt: PlatformJwtService,
    private readonly mfaKey: string,
  ) {}

  async login(input: PlatformLoginInput) {
    const res = await this.pool.query<{
      id: string;
      email: string;
      full_name: string;
      password_hash: string;
      totp_secret_encrypted: string;
      status: string;
    }>(
      `SELECT id, email::text, full_name, password_hash, totp_secret_encrypted, status
       FROM platform_admins
       WHERE email = $1`,
      [input.email],
    );
    const admin = res.rows[0];
    if (!admin || admin.status !== "active") {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid credentials");
    }
    const okPassword = await verifyPassword(admin.password_hash, input.password);
    if (!okPassword) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid credentials");
    }
    const secret = decryptMfaSecret(admin.totp_secret_encrypted, this.mfaKey);
    if (!verifyTotpCode(secret, input.totpCode)) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid TOTP code");
    }

    const accessToken = await this.platformJwt.sign({
      sub: admin.id,
      email: admin.email,
      kind: "platform_admin",
    });

    return {
      accessToken,
      admin: {
        id: admin.id,
        email: admin.email,
        fullName: admin.full_name,
      },
    };
  }

  async listTenants() {
    const res = await this.pool.query(`SELECT * FROM platform_list_tenants()`);
    return res.rows;
  }

  async suspendTenant(tenantId: string) {
    await this.pool.query(
      `SELECT platform_set_tenant_status($1, 'suspended', 'suspended', NULL)`,
      [tenantId],
    );
    return { tenantId, status: "suspended", subscriptionStatus: "suspended" };
  }

  async unsuspendTenant(tenantId: string) {
    await this.pool.query(
      `SELECT platform_set_tenant_status($1, 'active', 'active', NULL)`,
      [tenantId],
    );
    return { tenantId, status: "active", subscriptionStatus: "active" };
  }

  async openSupportSession(
    platformAdminId: string,
    tenantId: string,
    supportGrantId: string,
    ip: string | null,
    requestId: string | null,
  ) {
    const grantRes = await this.pool.query<{
      id: string;
      tenant_id: string;
      allow_write: boolean;
      expires_at: string;
    }>(`SELECT * FROM verify_support_access_grant($1, $2)`, [supportGrantId, tenantId]);
    const grant = grantRes.rows[0];
    if (!grant) {
      throw new AppError(403, "FORBIDDEN", "Active support access grant required for tenant access");
    }

    return withTenant(this.pool, tenantId, async (client) => {
      const tenantRes = await client.query(
        `SELECT id, slug::text, name, status, subscription_status, industry_template
         FROM tenants WHERE id = $1`,
        [tenantId],
      );
      const tenant = tenantRes.rows[0];
      if (!tenant) {
        throw new AppError(404, "NOT_FOUND", "Tenant not found");
      }

      await insertAuditLog(client, {
        tenantId,
        actorUserId: null,
        action: "platform.support_session.access",
        entityType: "support_access_grants",
        entityId: grant.id,
        beforeState: null,
        afterState: { platformAdminId, supportGrantId: grant.id, allowWrite: grant.allow_write },
        ip,
        requestId,
      });

      return { grant, tenant };
    });
  }
}
