import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { authorize } from "../../middleware/authorize.js";
import { AppError } from "../../errors/app-error.js";
import { withTenant } from "../../db/with-tenant.js";
import { sha256Hex } from "../auth/totp.js";
import type { MonitoringService } from "./monitoring.service.js";

const createNodeSchema = z
  .object({
    customerId: z.string().uuid().nullable().optional(),
    name: z.string().min(1).max(200),
    kind: z.enum(["server", "network_switch", "website", "api_endpoint", "ssl_certificate", "cloud_instance", "application"]),
    checkType: z.enum(["heartbeat", "ping", "http", "tcp", "ssl", "resource"]),
    target: z.string().min(1).max(500),
    checkIntervalSeconds: z.number().int().min(15).max(86400),
  })
  .strict();

const ingestMetricsSchema = z
  .object({
    nodeId: z.string().uuid(),
    idempotencyKey: z.string().min(8).max(200),
    samples: z
      .array(
        z
          .object({
            metricName: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/),
            value: z.number().finite(),
            recordedAt: z.string().datetime().optional(),
            unit: z.string().max(32).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

const heartbeatSchema = z
  .object({
    nodeId: z.string().uuid(),
    idempotencyKey: z.string().min(8).max(200),
  })
  .strict();

export function createMonitoringRouter(deps: {
  authenticate: RequestHandler;
  moduleGuard: RequestHandler;
  service: MonitoringService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);
  router.use(["/nodes", "/alert-rules", "/incidents", "/ingest/credentials"], deps.moduleGuard);

  router.get("/nodes", authorize("nodes.read"), async (_req, res, next) => {
    try {
      res.json({ data: await deps.service.listNodes(requireContext()) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/nodes", authorize("nodes.create"), async (req, res, next) => {
    try {
      const body = createNodeSchema.parse(req.body);
      res.status(201).json(await deps.service.createNode(requireContext(), body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/nodes/:id/metrics", authorize("nodes.read"), async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params["id"]);
      const metric = z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/).parse(req.query["metric"] ?? "cpu.util_pct");
      res.json({ data: await deps.service.metricBuckets(requireContext(), id, metric) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/ingest/credentials", authorize("ingest_credentials.create"), async (req, res, next) => {
    try {
      const body = z.object({ name: z.string().min(1).max(120), nodeId: z.string().uuid().nullable().optional() }).strict().parse(req.body);
      res.status(201).json(await deps.service.createIngestCredential(requireContext(), body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/ingest/credentials/:id/revoke", authorize("ingest_credentials.revoke"), async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params["id"]);
      res.json(await deps.service.revokeIngestCredential(requireContext(), id));
    } catch (err) {
      next(err);
    }
  });

  router.get("/alert-rules", authorize("alert_rules.read"), async (_req, res, next) => {
    try {
      res.json({ data: await deps.service.listAlertRules(requireContext()) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/alert-rules", authorize("alert_rules.manage"), async (req, res, next) => {
    try {
      const body = z
        .object({
          name: z.string().min(1).max(160),
          metricName: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/),
          comparator: z.enum(["gt", "gte", "lt", "lte", "eq", "neq"]),
          threshold: z.number().finite(),
          severity: z.enum(["info", "warning", "critical"]),
          nodeId: z.string().uuid().nullable().optional(),
        })
        .strict()
        .parse(req.body);
      res.status(201).json(await deps.service.createAlertRule(requireContext(), body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/incidents", authorize("incidents.read"), async (_req, res, next) => {
    try {
      res.json({ data: await deps.service.listIncidents(requireContext()) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createIngestRouter(deps: { pool: Pool; service: MonitoringService }): Router {
  const router = Router();

  async function resolveCredential(authHeader: string | undefined) {
    if (!authHeader?.startsWith("Bearer ")) {
      throw new AppError(401, "UNAUTHENTICATED", "Missing ingest credential");
    }
    const token = authHeader.slice("Bearer ".length).trim();
    const { rows } = await deps.pool.query<{ id: string; tenant_id: string; node_id: string | null }>(
      "SELECT * FROM lookup_ingest_credential($1)",
      [sha256Hex(token)],
    );
    const cred = rows[0];
    if (!cred) throw new AppError(401, "UNAUTHENTICATED", "Invalid ingest credential");
    const tenant = await withTenant(deps.pool, cred.tenant_id, async (client) => {
      const status = await client.query<{ status: string }>(`SELECT status FROM tenants WHERE id = $1`, [cred.tenant_id]);
      const module = await client.query<{ enabled: boolean }>(
        `SELECT enabled FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'monitoring'`,
        [cred.tenant_id],
      );
      return { status: status.rows[0]?.status, enabled: module.rows[0] ? module.rows[0].enabled : true };
    });
    if (tenant.status !== "active") {
      throw new AppError(403, "TENANT_SUSPENDED", "Tenant is not active");
    }
    if (!tenant.enabled) {
      throw new AppError(404, "NOT_FOUND", "Module not enabled");
    }
    return cred;
  }

  router.post("/ingest/metrics", async (req, res, next) => {
    try {
      const cred = await resolveCredential(req.header("authorization"));
      const body = ingestMetricsSchema.parse(req.body);
      res.status(202).json(
        await deps.service.ingestMetrics({
          tenantId: cred.tenant_id,
          credentialNodeId: cred.node_id,
          idempotencyKey: body.idempotencyKey,
          nodeId: body.nodeId,
          samples: body.samples,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.post("/ingest/heartbeats", async (req, res, next) => {
    try {
      const cred = await resolveCredential(req.header("authorization"));
      const body = heartbeatSchema.parse(req.body);
      res.status(202).json(
        await deps.service.ingestHeartbeat({
          tenantId: cred.tenant_id,
          credentialNodeId: cred.node_id,
          nodeId: body.nodeId,
          idempotencyKey: body.idempotencyKey,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  return router;
}
