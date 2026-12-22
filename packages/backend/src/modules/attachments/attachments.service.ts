import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import type { RequestContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { filterFields } from "../rbac/field-filter.js";

const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "text/plain",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const MAGIC: Array<{ mime: string; bytes: number[] }> = [
  { mime: "application/pdf", bytes: [0x25, 0x50, 0x44, 0x46] },
  { mime: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
];

export class AttachmentsService {
  constructor(
    private readonly pool: Pool,
    private readonly storageDir: string,
  ) {}

  async presign(
    ctx: RequestContext,
    input: {
      entityType: string;
      entityId: string;
      customerId?: string | null | undefined;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
    },
  ) {
    if (!ALLOWED_MIME.has(input.mimeType)) {
      throw new AppError(422, "VALIDATION_ERROR", "MIME type is not allowed");
    }
    if (input.sizeBytes <= 0 || input.sizeBytes > 26_214_400) {
      throw new AppError(422, "VALIDATION_ERROR", "Attachment exceeds the 25 MiB limit");
    }

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const objectKey = `${ctx.tenantId}/${randomUUID()}`;
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO attachments (
           tenant_id, entity_type, entity_id, customer_id, object_key, file_name, mime_type, size_bytes, scan_status, uploaded_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9)
         RETURNING id`,
        [
          ctx.tenantId,
          input.entityType,
          input.entityId,
          input.customerId ?? null,
          objectKey,
          input.fileName,
          input.mimeType,
          input.sizeBytes,
          ctx.userId,
        ],
      );
      const id = rows[0]!.id;
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "crm.attachment.presign",
        entityType: "attachment",
        entityId: id,
        beforeState: null,
        afterState: { fileName: input.fileName, mimeType: input.mimeType, sizeBytes: input.sizeBytes },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return {
        id,
        objectKey,
        uploadPath: `/api/v1/attachments/${id}/content`,
        method: "PUT",
      };
    });
  }

  async storeContent(ctx: RequestContext, id: string, body: Buffer, declaredMime: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        object_key: string;
        mime_type: string;
        size_bytes: string;
      }>(
        `SELECT id, object_key, mime_type, size_bytes::text
         FROM attachments WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, id],
      );
      const row = rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Attachment not found");
      if (body.length !== Number(row.size_bytes)) {
        throw new AppError(422, "VALIDATION_ERROR", "Uploaded size does not match the reserved size");
      }
      this.assertMagicBytes(row.mime_type, body);
      if (declaredMime && declaredMime !== row.mime_type) {
        throw new AppError(422, "VALIDATION_ERROR", "Declared MIME type does not match the reservation");
      }
      const dest = path.join(this.storageDir, row.object_key);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, body);
      await client.query(`UPDATE attachments SET scan_status = 'clean' WHERE tenant_id = $1 AND id = $2`, [
        ctx.tenantId,
        id,
      ]);
      return { id, scanStatus: "clean", sha256: createHash("sha256").update(body).digest("hex") };
    });
  }

  async download(ctx: RequestContext, id: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{
        id: string;
        object_key: string;
        file_name: string;
        mime_type: string;
        scan_status: string;
        customer_id: string | null;
      }>(
        `SELECT id, object_key, file_name, mime_type, scan_status, customer_id
         FROM attachments WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, id],
      );
      const row = rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Attachment not found");
      if (ctx.customerId && row.customer_id !== ctx.customerId) {
        throw new AppError(404, "NOT_FOUND", "Attachment not found");
      }
      if (row.scan_status !== "clean") {
        throw new AppError(409, "CONFLICT", "Attachment is not available for download");
      }
      const buf = await fs.readFile(path.join(this.storageDir, row.object_key));
      return {
        meta: filterFields(ctx, "attachment", {
          id: row.id,
          fileName: row.file_name,
          mimeType: row.mime_type,
        }),
        body: buf,
        mimeType: row.mime_type,
        fileName: row.file_name,
      };
    });
  }

  private assertMagicBytes(mime: string, body: Buffer): void {
    const rule = MAGIC.find((m) => m.mime === mime);
    if (!rule) return;
    const matches = rule.bytes.every((b, i) => body[i] === b);
    if (!matches) {
      throw new AppError(422, "VALIDATION_ERROR", "File content does not match the declared MIME type");
    }
  }
}
