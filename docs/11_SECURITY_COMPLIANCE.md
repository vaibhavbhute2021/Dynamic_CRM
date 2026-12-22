# Dynamic CRM — Security & Compliance Specification (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Governs | STRIDE threat model, data classification, retention, SSRF, upload/CSV hardening, key rotation, DPDP Act & GDPR |

Items tagged **`[NEEDS LAWYER CONFIRMATION]`** must be reviewed by qualified legal counsel prior to Phase 8 commercial launch.

---

## 1. STRIDE Threat Model (Summary by Boundary)

| Boundary / Module | Primary Threats | Controls Enforced |
| --- | --- | --- |
| **Multi-tenant Core & DB** | Cross-tenant read/write (Info Disclosure, Tampering) | `withTenant` `set_config(..., true)`, `FORCE ROW LEVEL SECURITY`, `NOBYPASSRLS` boot assertion, `reject_tenant_id_change` trigger, `404` on cross-tenant ID |
| **RBAC & Auth** | Privilege escalation, token replay, brute force (Elevation, Spoofing) | Anti-escalation check (`07_RBAC.md`), `roles.revision` + `token_version`, Argon2id, 5-attempt lockout, TOTP MFA, identical unknown/known email responses |
| **Platform / Support** | Unauthorized operator access (Info Disclosure, Repudiation) | Separate `platform_admins` realm + keys, time-limited `support_access_grants` from Owner, full audit trail |
| **Monitoring & Webhooks** | SSRF against AWS/Lightsail metadata (`169.254.169.254`) or internal VPC (Info Disclosure, Tampering) | Strict URL scheme (`http`/`https`), DNS pre-resolution IP blocklist (loopback, RFC1918, link-local, ULA, multicast), redirect re-validation |
| **Attachments & Exports** | Malware upload, XSS, CSV formula execution (Tampering, Elevation) | Presigned S3 upload, extension/MIME/magic-byte validation, `Content-Disposition: attachment`, CSP, CSV `= + - @ \t \r` prefix escaping |
| **Inventory & Orders** | Race-condition oversell, negative quantity tampering (Tampering) | `SELECT ... FOR UPDATE` deterministic lock, append-only `stock_movements`, server-authoritative GST & minor-unit math |

---

## 2. SSRF Protection Rules (Webhooks & HTTP Probes)

Applies identically to `monitoring` HTTP pull probes (`FR-MON-03`) and `webhooks` delivery (`FR-WHK-01`):
1. Reject URLs with userinfo (`user:pass@host`), non-`http`/`https` schemes, or non-standard localhost aliases.
2. Resolve hostname via `dns.lookup(..., { all: true })` **before** connecting; reject if **any** returned IP falls in:
   - IPv4 `0.0.0.0/8`, `10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16` (cloud metadata), `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`
   - IPv6 `::1`, `fe80::/10`, `fc00::/7`, `::ffff:0:0/96` mapped private IPv4
3. Connect directly to the validated IP (or re-verify socket remoteAddress on connect) with `redirect: 'manual'` and re-run the same IP check (plus same-registrable-domain check for HTTP probes) on every redirect (max 3).

---

## 3. Upload Hardening, HTML Sanitization & CSV Safety

- **Uploads (`attachments`):** Allowlisted MIME/extensions (`pdf`, `png`, `jpg`, `jpeg`, `webp`, `csv`, `txt`, `xlsx`, `docx`, `json`, `zip`); max 25 MiB; server checks magic bytes via streaming S3 head/byte-range job (`scan_status`: `pending` → `clean` | `blocked`); download serves presigned URL with `ResponseContentDisposition: attachment`.
- **HTML Sanitization:** Rich text/notes are stored as plain text/Markdown or sanitized with strict allowlist; Angular template binding escapes by default (`innerHTML` forbidden without sanitization).
- **CSV Export Injection (`FR-IMP-02`):** Any string cell beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` is prefixed with a single quote `'` before CSV quoting.

---

## 4. Signing Key Rotation (`kid`)

1. Access tokens carry `{ alg: 'EdDSA', typ: 'JWT', kid: '<active_kid>' }` in the JWT header.
2. `JWT_ED25519_KEYS` holds `{ "<kid_new>": { privateKey, publicKey }, "<kid_old>": { publicKey } }`.
3. **Rotation procedure:**
   - Step 1: Deploy new public key alongside old active key (`JWT_ED25519_ACTIVE_KID` stays on old).
   - Step 2: Switch `JWT_ED25519_ACTIVE_KID` to `<kid_new>` (both verify).
   - Step 3: Wait `> ACCESS_TOKEN_TTL_SECONDS` (15 minutes), then remove `<kid_old>`.
   - Tokens with unknown `kid` immediately fail `401 UNAUTHENTICATED`.

---

## 5. Data Classification & Retention

| Class | Examples | Storage & Controls | Retention |
| --- | --- | --- | --- |
| **Secrets** | Passwords, MFA TOTP secrets, webhook secrets, token hashes | Argon2id / AES-256-GCM env key / SHA-256; redacted in logs & audit | Until rotated/revoked |
| **PII / Customer Data** | Users, contacts, leads, tickets, attachments | Forced RLS, TLS in transit, encrypted Lightsail/S3 at rest | Active + 14-day deletion grace |
| **Financial / Tax** | `crm_invoices`, `platform_invoices`, `invoice_payments` | Immutable after issue; minor units | 8 years `[NEEDS LAWYER CONFIRMATION]` |
| **Audit & Telemetry** | `audit_logs`, `telemetry_metrics`, `ingest_receipts` | Append-only `audit_logs`; 48h `ingest_receipts`; 400d `telemetry_metrics` | Audit 2 years `[NEEDS LAWYER CONFIRMATION]` |

---

## 6. India DPDP Act 2023 & GDPR Compliance Mapping

| Obligation | Implementation in Dynamic CRM | Legal Check |
| --- | --- | --- |
| **Notice & Consent** | Explicit Terms/Privacy checkbox & version timestamp on `/public/signup` and web-to-lead forms | `[NEEDS LAWYER CONFIRMATION]` |
| **Data Principal Rights (Access & Erasure)** | Self-serve tenant export (`FR-PLAT-06`), contact/lead soft-delete + purge workflow | `[NEEDS LAWYER CONFIRMATION]` |
| **Breach Notification** | Structured audit logs, incident runbook, Data Protection / Grievance Officer contact in Privacy Policy & `security.txt` | `[NEEDS LAWYER CONFIRMATION]` |
| **Data Localization / Residency** | Primary AWS Lightsail Managed PG + S3 deployed in Mumbai (`ap-south-1`); EU customers require DPA + SCCs if hosted outside EEA | `[NEEDS LAWYER CONFIRMATION]` |
| **Subprocessor List** | AWS (Lightsail/S3/SES), Cloudflare (Pages/Turnstile), Razorpay (payments) published in `/legal/subprocessors` | `[NEEDS LAWYER CONFIRMATION]` |
