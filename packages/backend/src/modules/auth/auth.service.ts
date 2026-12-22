import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { RequestContext } from "../../context/als.js";
import {
  loadSession,
  lookupAuthToken,
  lookupRefreshToken,
  lookupUserByEmail,
} from "../../db/privileged.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import type { AppQueue } from "../../jobs/queue.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import type { RbacCache } from "../rbac/rbac-cache.js";
import { loadRolesForEvaluation } from "../rbac/rbac.repository.js";
import type { JwtService } from "./jwt.js";
import { hashPassword, verifyDummyPassword, verifyPassword } from "./password.js";
import {
  buildOtpAuthUri,
  decryptMfaSecret,
  encryptMfaSecret,
  generateOpaqueToken,
  generateRecoveryCodes,
  generateTotpSecret,
  sha256Hex,
  verifyTotpCode,
} from "./totp.js";

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;

export interface AuthServiceDeps {
  pool: Pool;
  jwt: JwtService;
  queue: AppQueue;
  rbacCache: RbacCache;
  refreshTtlSeconds: number;
  mfaEncryptionKey: string;
}

export type LoginResult =
  | {
      status: "authenticated";
      accessToken: string;
      refreshToken: string;
      user: { id: string; tenantId: string; fullName: string; customerId: string | null };
    }
  | {
      status: "mfa_required";
      challengeToken: string;
    }
  | {
      status: "mfa_enrollment_required";
      enrollmentToken: string;
    };

export class AuthService {
  constructor(private readonly deps: AuthServiceDeps) {}

  async login(
    email: string,
    password: string,
    ip: string,
    requestId: string,
  ): Promise<LoginResult> {
    const user = await lookupUserByEmail(this.deps.pool, email.trim().toLowerCase());
    if (!user) {
      await verifyDummyPassword(password);
      throw new AppError(401, "UNAUTHENTICATED", "Invalid email or password");
    }

    if (user.tenant_status !== "active") {
      await verifyDummyPassword(password);
      throw new AppError(401, "UNAUTHENTICATED", "Invalid email or password");
    }

    const passwordOk = await verifyPassword(user.password_hash, password);
    if (!passwordOk) {
      await withTenant(this.deps.pool, user.tenant_id, async (client) => {
        const nextCount = user.failed_login_count + 1;
        const lockSql =
          nextCount >= MAX_FAILED_LOGINS
            ? `now() + interval '${LOCKOUT_MINUTES} minutes'`
            : "locked_until";
        await client.query(
          `UPDATE users
           SET failed_login_count = $2,
               locked_until = ${lockSql}
           WHERE tenant_id = $1 AND id = $3`,
          [user.tenant_id, nextCount, user.id],
        );
      });
      throw new AppError(401, "UNAUTHENTICATED", "Invalid email or password");
    }

    if (user.locked_until && user.locked_until.getTime() > Date.now()) {
      throw new AppError(423, "ACCOUNT_LOCKED", "Account temporarily locked due to failed logins");
    }

    if (user.status !== "active") {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid email or password");
    }

    if (user.mfa_enabled) {
      const challengeToken = await this.deps.jwt.signAccessToken(
        {
          sub: user.id,
          tid: user.tenant_id,
          cid: user.customer_id,
          ver: user.token_version,
          kind: "mfa_pending",
        },
        300,
      );
      return { status: "mfa_required", challengeToken };
    }

    if (user.mfa_required) {
      const enrollmentToken = await this.deps.jwt.signAccessToken(
        {
          sub: user.id,
          tid: user.tenant_id,
          cid: user.customer_id,
          ver: user.token_version,
          kind: "mfa_enroll",
        },
        600,
      );
      return { status: "mfa_enrollment_required", enrollmentToken };
    }

    return this.issueFullSession(user, ip, requestId, undefined);
  }

  async verifyMfaLogin(
    challengeToken: string,
    code: string,
    ip: string,
    requestId: string,
  ): Promise<LoginResult> {
    const claims = await this.deps.jwt.verifyAccessToken(challengeToken, "mfa_pending");
    const session = await loadSession(this.deps.pool, claims.sub);
    if (
      !session ||
      session.tenant_status !== "active" ||
      session.status !== "active" ||
      session.token_version !== claims.ver
    ) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid MFA session");
    }

    const verified = await withTenant(this.deps.pool, session.tenant_id, async (client) => {
      const userRes = await client.query<{
        id: string;
        full_name: string;
        mfa_enabled: boolean;
        mfa_secret_encrypted: string | null;
      }>(
        "SELECT id, full_name, mfa_enabled, mfa_secret_encrypted FROM users WHERE tenant_id = $1 AND id = $2",
        [session.tenant_id, session.id],
      );
      const row = userRes.rows[0];
      if (!row || !row.mfa_enabled || !row.mfa_secret_encrypted) {
        return null;
      }

      const secret = decryptMfaSecret(row.mfa_secret_encrypted, this.deps.mfaEncryptionKey);
      if (verifyTotpCode(secret, code.trim())) {
        return { fullName: row.full_name };
      }

      const codeHash = sha256Hex(code.trim().toUpperCase());
      const recRes = await client.query<{ id: string }>(
        `UPDATE mfa_recovery_codes
         SET used_at = now()
         WHERE tenant_id = $1 AND user_id = $2 AND code_hash = $3 AND used_at IS NULL
         RETURNING id`,
        [session.tenant_id, session.id, codeHash],
      );
      if (recRes.rowCount && recRes.rowCount > 0) {
        return { fullName: row.full_name };
      }
      return null;
    });

    if (!verified) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid MFA code");
    }

    return this.issueFullSession(
      {
        id: session.id,
        tenant_id: session.tenant_id,
        customer_id: session.customer_id,
        full_name: verified.fullName,
        token_version: session.token_version,
      },
      ip,
      requestId,
      Math.floor(Date.now() / 1000),
    );
  }

  async startMfaEnrollment(ctxOrToken: {
    userId: string;
    tenantId: string;
  }): Promise<{ secret: string; otpAuthUri: string }> {
    const secret = generateTotpSecret();
    const encrypted = encryptMfaSecret(secret, this.deps.mfaEncryptionKey);

    const email = await withTenant(this.deps.pool, ctxOrToken.tenantId, async (client) => {
      const res = await client.query<{ email: string }>(
        `UPDATE users SET mfa_secret_encrypted = $3
         WHERE tenant_id = $1 AND id = $2
         RETURNING email::text AS email`,
        [ctxOrToken.tenantId, ctxOrToken.userId, encrypted],
      );
      return res.rows[0]?.email;
    });

    if (!email) {
      throw new AppError(404, "NOT_FOUND", "User not found");
    }

    return {
      secret,
      otpAuthUri: buildOtpAuthUri(secret, email),
    };
  }

  async confirmMfaEnrollment(
    input: { userId: string; tenantId: string; ip: string; requestId: string },
    code: string,
  ): Promise<{ recoveryCodes: string[] } & Extract<LoginResult, { status: "authenticated" }>> {
    const recoveryCodes = generateRecoveryCodes(8);

    const userRow = await withTenant(this.deps.pool, input.tenantId, async (client) => {
      const res = await client.query<{
        id: string;
        customer_id: string | null;
        full_name: string;
        token_version: number;
        mfa_secret_encrypted: string | null;
      }>(
        `SELECT id, customer_id, full_name, token_version, mfa_secret_encrypted
         FROM users WHERE tenant_id = $1 AND id = $2`,
        [input.tenantId, input.userId],
      );
      const u = res.rows[0];
      if (!u || !u.mfa_secret_encrypted) {
        throw new AppError(422, "VALIDATION_ERROR", "MFA enrollment has not been started");
      }
      const secret = decryptMfaSecret(u.mfa_secret_encrypted, this.deps.mfaEncryptionKey);
      if (!verifyTotpCode(secret, code.trim())) {
        throw new AppError(422, "VALIDATION_ERROR", "Invalid TOTP verification code");
      }

      await client.query(
        "UPDATE users SET mfa_enabled = true WHERE tenant_id = $1 AND id = $2",
        [input.tenantId, input.userId],
      );
      await client.query(
        "DELETE FROM mfa_recovery_codes WHERE tenant_id = $1 AND user_id = $2",
        [input.tenantId, input.userId],
      );
      for (const rc of recoveryCodes) {
        await client.query(
          `INSERT INTO mfa_recovery_codes (tenant_id, user_id, code_hash)
           VALUES ($1, $2, $3)`,
          [input.tenantId, input.userId, sha256Hex(rc)],
        );
      }

      await insertAuditLog(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        action: "auth.mfa.enable",
        entityType: "user",
        entityId: input.userId,
        beforeState: { mfaEnabled: false },
        afterState: { mfaEnabled: true },
        ip: input.ip,
        requestId: input.requestId,
      });

      return u;
    });

    const sessionResult = await this.issueFullSession(
      {
        id: userRow.id,
        tenant_id: input.tenantId,
        customer_id: userRow.customer_id,
        full_name: userRow.full_name,
        token_version: userRow.token_version,
      },
      input.ip,
      input.requestId,
      Math.floor(Date.now() / 1000),
    );

    if (sessionResult.status !== "authenticated") {
      throw new AppError(500, "INTERNAL", "Unexpected session result");
    }

    return {
      ...sessionResult,
      recoveryCodes,
    };
  }

  async refresh(rawRefreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    const tokenHash = sha256Hex(rawRefreshToken);
    const row = await lookupRefreshToken(this.deps.pool, tokenHash);
    if (!row) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid refresh token");
    }

    // Reuse detection: presenting an already-rotated token revokes the entire token family.
    if (row.replaced_by !== null || row.revoked_at !== null) {
      await withTenant(this.deps.pool, row.tenant_id, async (client) => {
        await client.query(
          `UPDATE refresh_tokens
           SET revoked_at = COALESCE(revoked_at, now())
           WHERE tenant_id = $1 AND family_id = $2`,
          [row.tenant_id, row.family_id],
        );
      });
      throw new AppError(401, "UNAUTHENTICATED", "Refresh token reuse detected");
    }

    if (row.expires_at.getTime() <= Date.now()) {
      throw new AppError(401, "UNAUTHENTICATED", "Refresh token expired");
    }

    const session = await loadSession(this.deps.pool, row.user_id);
    if (!session || session.tenant_status !== "active" || session.status !== "active") {
      throw new AppError(401, "UNAUTHENTICATED", "Session no longer active");
    }

    const nextRawToken = generateOpaqueToken(32);
    const nextHash = sha256Hex(nextRawToken);

    await withTenant(this.deps.pool, row.tenant_id, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO refresh_tokens (tenant_id, user_id, family_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
         RETURNING id`,
        [row.tenant_id, row.user_id, row.family_id, nextHash, this.deps.refreshTtlSeconds],
      );
      await client.query(
        `UPDATE refresh_tokens SET replaced_by = $3 WHERE tenant_id = $1 AND id = $2`,
        [row.tenant_id, row.id, inserted.rows[0]!.id],
      );
    });

    const accessToken = await this.deps.jwt.signAccessToken({
      sub: session.id,
      tid: session.tenant_id,
      cid: session.customer_id,
      ver: session.token_version,
      kind: "access",
    });

    return { accessToken, refreshToken: nextRawToken };
  }

  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) return;
    const tokenHash = sha256Hex(rawRefreshToken);
    const row = await lookupRefreshToken(this.deps.pool, tokenHash);
    if (!row) return;
    await withTenant(this.deps.pool, row.tenant_id, async (client) => {
      await client.query(
        "UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE tenant_id = $1 AND id = $2",
        [row.tenant_id, row.id],
      );
    });
  }

  async forgotPassword(email: string): Promise<void> {
    const user = await lookupUserByEmail(this.deps.pool, email.trim().toLowerCase());
    if (!user || user.tenant_status !== "active" || user.status === "disabled") {
      // Identical response for known and unknown emails (FR-AUTH-03 / AC-18)
      return;
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);

    await withTenant(this.deps.pool, user.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO auth_tokens (tenant_id, user_id, purpose, token_hash, expires_at)
         VALUES ($1, $2, 'password_reset', $3, now() + interval '1 hour')`,
        [user.tenant_id, user.id, tokenHash],
      );
    });

    await this.deps.queue.enqueueEmail({
      to: email.trim().toLowerCase(),
      subject: "Reset your Dynamic CRM password",
      text: `Use this reset token within 60 minutes: ${rawToken}`,
    });
  }

  async resetPassword(rawToken: string, newPassword: string, ip: string, requestId: string): Promise<void> {
    const tokenHash = sha256Hex(rawToken);
    const tok = await lookupAuthToken(this.deps.pool, tokenHash, "password_reset");
    if (!tok || tok.consumed_at !== null || tok.expires_at.getTime() <= Date.now()) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid or expired reset token");
    }

    const newHash = await hashPassword(newPassword);

    await withTenant(this.deps.pool, tok.tenant_id, async (client) => {
      const updated = await client.query(
        `UPDATE auth_tokens
         SET consumed_at = now()
         WHERE tenant_id = $1 AND id = $2 AND consumed_at IS NULL`,
        [tok.tenant_id, tok.id],
      );
      if (updated.rowCount !== 1) {
        throw new AppError(400, "VALIDATION_ERROR", "Reset token already used");
      }

      await client.query(
        `UPDATE users
         SET password_hash = $3,
             token_version = token_version + 1,
             failed_login_count = 0,
             locked_until = NULL
         WHERE tenant_id = $1 AND id = $2`,
        [tok.tenant_id, tok.user_id, newHash],
      );
      await client.query(
        "UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE tenant_id = $1 AND user_id = $2",
        [tok.tenant_id, tok.user_id],
      );
      await insertAuditLog(client, {
        tenantId: tok.tenant_id,
        actorUserId: tok.user_id,
        action: "auth.password.reset",
        entityType: "user",
        entityId: tok.user_id,
        beforeState: null,
        afterState: { reset: true },
        ip,
        requestId,
      });
    });
  }

  async verifyEmail(rawToken: string): Promise<void> {
    const tok = await lookupAuthToken(this.deps.pool, sha256Hex(rawToken), "email_verify");
    if (!tok || tok.consumed_at !== null || tok.expires_at.getTime() <= Date.now()) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid or expired verification token");
    }

    await withTenant(this.deps.pool, tok.tenant_id, async (client) => {
      const res = await client.query(
        `UPDATE auth_tokens SET consumed_at = now()
         WHERE tenant_id = $1 AND id = $2 AND consumed_at IS NULL`,
        [tok.tenant_id, tok.id],
      );
      if (res.rowCount !== 1) {
        throw new AppError(400, "VALIDATION_ERROR", "Verification token already used");
      }
      await client.query(
        "UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE tenant_id = $1 AND id = $2",
        [tok.tenant_id, tok.user_id],
      );
    });
  }

  async inviteUser(
    ctx: RequestContext,
    input: { email: string; fullName: string; roleIds: readonly string[]; customerId?: string | null },
  ): Promise<{ userId: string }> {
    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);
    const placeholderHash = await hashPassword(generateOpaqueToken(24));

    const userId = await withTenant(this.deps.pool, ctx.tenantId, async (client) => {
      const planRes = await client.query<{ limits: { maxUsers?: number } }>(
        `SELECT p.limits FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = $1`,
        [ctx.tenantId],
      );
      const maxUsers = planRes.rows[0]?.limits?.maxUsers;
      if (typeof maxUsers === "number") {
        const cntRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM users WHERE tenant_id = $1 AND status IN ('active', 'invited')`,
          [ctx.tenantId],
        );
        if ((cntRes.rows[0]?.cnt ?? 0) >= maxUsers) {
          throw new AppError(402, "PLAN_LIMIT_EXCEEDED", `Plan limit reached: maxUsers (${maxUsers})`);
        }
      }

      const targetRoles = await loadRolesForEvaluation(client, ctx.tenantId, input.roleIds);
      if (targetRoles.length !== new Set(input.roleIds).size || targetRoles.length === 0) {
        throw new AppError(404, "NOT_FOUND", "One or more roles not found");
      }
      if (!ctx.effectivePermissions?.isOwner && targetRoles.some((r) => r.isOwner)) {
        throw new AppError(403, "PRIVILEGE_ESCALATION", "Cannot invite an Owner user");
      }

      if (input.customerId) {
        const custCheck = await client.query(
          "SELECT id FROM crm_customers WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
          [ctx.tenantId, input.customerId],
        );
        if (custCheck.rowCount === 0) {
          throw new AppError(422, "VALIDATION_ERROR", "Invalid customerId");
        }
      }

      const uRes = await client.query<{ id: string }>(
        `INSERT INTO users (tenant_id, customer_id, email, full_name, password_hash, status)
         VALUES ($1, $2, $3, $4, $5, 'invited')
         RETURNING id`,
        [ctx.tenantId, input.customerId ?? null, input.email.trim().toLowerCase(), input.fullName, placeholderHash],
      );
      const newUserId = uRes.rows[0]!.id;

      for (const roleId of new Set(input.roleIds)) {
        await client.query(
          "INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES ($1, $2, $3)",
          [ctx.tenantId, newUserId, roleId],
        );
      }

      await client.query(
        `INSERT INTO auth_tokens (tenant_id, user_id, purpose, token_hash, expires_at)
         VALUES ($1, $2, 'invite', $3, now() + interval '7 days')`,
        [ctx.tenantId, newUserId, tokenHash],
      );

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "auth.user.invite",
        entityType: "user",
        entityId: newUserId,
        beforeState: null,
        afterState: { email: input.email, roleIds: input.roleIds },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return newUserId;
    });

    await this.deps.queue.enqueueEmail({
      to: input.email.trim().toLowerCase(),
      subject: "You have been invited to Dynamic CRM",
      text: `Accept your invitation with token: ${rawToken}`,
    });

    return { userId };
  }

  async acceptInvitation(rawToken: string, password: string): Promise<void> {
    const tok = await lookupAuthToken(this.deps.pool, sha256Hex(rawToken), "invite");
    if (!tok || tok.consumed_at !== null || tok.expires_at.getTime() <= Date.now()) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid or expired invitation token");
    }

    const passwordHash = await hashPassword(password);
    await withTenant(this.deps.pool, tok.tenant_id, async (client) => {
      const res = await client.query(
        `UPDATE auth_tokens SET consumed_at = now()
         WHERE tenant_id = $1 AND id = $2 AND consumed_at IS NULL`,
        [tok.tenant_id, tok.id],
      );
      if (res.rowCount !== 1) {
        throw new AppError(400, "VALIDATION_ERROR", "Invitation already accepted");
      }
      await client.query(
        `UPDATE users
         SET password_hash = $3, status = 'active', email_verified_at = COALESCE(email_verified_at, now())
         WHERE tenant_id = $1 AND id = $2`,
        [tok.tenant_id, tok.user_id, passwordHash],
      );
    });
  }

  async getMe(ctx: RequestContext) {
    return withTenant(this.deps.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        email: string;
        full_name: string;
        locale: string;
        timezone: string;
        customer_id: string | null;
      }>(
        `SELECT id, email::text, full_name, locale, timezone, customer_id
         FROM users WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, ctx.userId],
      );
      const row = rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "User not found");
      return {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        locale: row.locale,
        timezone: row.timezone,
        customerId: row.customer_id,
      };
    });
  }

  async updateMe(
    ctx: RequestContext,
    input: { fullName?: string | undefined; locale?: string | undefined; timezone?: string | undefined },
  ) {
    return withTenant(this.deps.pool, ctx.tenantId, async (client) => {
      const before = await client.query(
        `SELECT full_name, locale, timezone FROM users WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, ctx.userId],
      );
      if (!before.rows[0]) throw new AppError(404, "NOT_FOUND", "User not found");
      const { rows } = await client.query<{
        id: string;
        email: string;
        full_name: string;
        locale: string;
        timezone: string;
      }>(
        `UPDATE users
         SET full_name = COALESCE($3, full_name),
             locale = COALESCE($4, locale),
             timezone = COALESCE($5, timezone)
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, email::text, full_name, locale, timezone`,
        [ctx.tenantId, ctx.userId, input.fullName ?? null, input.locale ?? null, input.timezone ?? null],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "auth.me.update",
        entityType: "user",
        entityId: ctx.userId,
        beforeState: before.rows[0],
        afterState: rows[0],
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      const row = rows[0]!;
      return {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        locale: row.locale,
        timezone: row.timezone,
      };
    });
  }

  async listSessions(ctx: RequestContext) {
    return withTenant(this.deps.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        family_id: string;
        expires_at: Date;
        created_at: Date;
      }>(
        `SELECT id, family_id, expires_at, created_at
         FROM refresh_tokens
         WHERE tenant_id = $1 AND user_id = $2
           AND revoked_at IS NULL AND replaced_by IS NULL AND expires_at > now()
         ORDER BY created_at DESC`,
        [ctx.tenantId, ctx.userId],
      );
      return rows.map((r) => ({
        id: r.id,
        familyId: r.family_id,
        expiresAt: r.expires_at.toISOString(),
        createdAt: r.created_at.toISOString(),
      }));
    });
  }

  async revokeSession(ctx: RequestContext, sessionId: string): Promise<void> {
    await withTenant(this.deps.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE refresh_tokens
         SET revoked_at = COALESCE(revoked_at, now())
         WHERE tenant_id = $1 AND user_id = $2 AND id = $3`,
        [ctx.tenantId, ctx.userId, sessionId],
      );
      if (res.rowCount === 0) {
        throw new AppError(404, "NOT_FOUND", "Session not found");
      }
    });
  }

  private async issueFullSession(
    user: {
      id: string;
      tenant_id: string;
      customer_id: string | null;
      full_name: string;
      token_version: number;
    },
    ip: string,
    requestId: string,
    mfaAt: number | undefined,
  ): Promise<Extract<LoginResult, { status: "authenticated" }>> {
    const rawRefresh = generateOpaqueToken(32);
    const refreshHash = sha256Hex(rawRefresh);
    const familyId = randomUUID();

    await withTenant(this.deps.pool, user.tenant_id, async (client) => {
      await client.query(
        `UPDATE users SET failed_login_count = 0, locked_until = NULL
         WHERE tenant_id = $1 AND id = $2`,
        [user.tenant_id, user.id],
      );
      await client.query(
        `INSERT INTO refresh_tokens (tenant_id, user_id, family_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
        [user.tenant_id, user.id, familyId, refreshHash, this.deps.refreshTtlSeconds],
      );
      await insertAuditLog(client, {
        tenantId: user.tenant_id,
        actorUserId: user.id,
        action: "auth.login",
        entityType: "user",
        entityId: user.id,
        beforeState: null,
        afterState: { familyId },
        ip,
        requestId,
      });
    });

    const accessToken = await this.deps.jwt.signAccessToken({
      sub: user.id,
      tid: user.tenant_id,
      cid: user.customer_id,
      ver: user.token_version,
      kind: "access",
      ...(mfaAt !== undefined ? { mfaAt } : {}),
    });

    return {
      status: "authenticated",
      accessToken,
      refreshToken: rawRefresh,
      user: {
        id: user.id,
        tenantId: user.tenant_id,
        fullName: user.full_name,
        customerId: user.customer_id,
      },
    };
  }
}
