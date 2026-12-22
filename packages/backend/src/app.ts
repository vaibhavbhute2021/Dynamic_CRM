import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Pool } from "pg";
import type { AppEnv } from "./config/env.js";
import { pingDatabase } from "./db/sql.js";
import { AppError } from "./errors/app-error.js";
import { AppQueue } from "./jobs/queue.js";
import { createAuthenticateMiddleware } from "./middleware/authenticate.js";
import { errorHandlerMiddleware } from "./middleware/error-handler.js";
import { createModuleGuard } from "./middleware/module-guard.js";
import { createRateLimitMiddleware } from "./middleware/rate-limit.js";
import { requestIdMiddleware } from "./middleware/request-id.js";
import { createApiKeysRouter } from "./modules/api-keys/api-keys.routes.js";
import { ApiKeysService } from "./modules/api-keys/api-keys.service.js";
import { createAuditRouter } from "./modules/audit/audit.routes.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { JwtService } from "./modules/auth/jwt.js";
import { createPublicBillingRouter, createTenantBillingRouter } from "./modules/billing/billing.routes.js";
import { BillingService } from "./modules/billing/billing.service.js";
import { createCrmRouter, createPublicCrmRouter } from "./modules/crm/crm.routes.js";
import { CrmService } from "./modules/crm/crm.service.js";
import { SchemaCache } from "./modules/dynamic-engine/compiler.js";
import { createDynamicEngineRouter } from "./modules/dynamic-engine/dynamic-engine.routes.js";
import { DynamicEngineService } from "./modules/dynamic-engine/dynamic-engine.service.js";
import { createImportExportRouter } from "./modules/import-export/import-export.routes.js";
import { createInventoryRouter } from "./modules/inventory/inventory.routes.js";
import { InventoryService } from "./modules/inventory/inventory.service.js";
import { ConsoleEmailNotifier, type Notifier } from "./modules/notifications/notifier.js";
import { createOrdersBillingRouter } from "./modules/orders-billing/orders-billing.routes.js";
import { OrdersBillingService } from "./modules/orders-billing/orders-billing.service.js";
import { PlatformJwtService } from "./modules/platform/platform-jwt.js";
import { createPlatformRouter } from "./modules/platform/platform.routes.js";
import { PlatformService } from "./modules/platform/platform.service.js";
import { createServiceDeskRouter } from "./modules/service-desk/service-desk.routes.js";
import { ServiceDeskService } from "./modules/service-desk/service-desk.service.js";
import { createWebhookRouter } from "./modules/webhooks/webhook.routes.js";
import { WebhookService, type WebhookHttpPoster } from "./modules/webhooks/webhook.service.js";
import { createWorkflowRouter } from "./modules/workflows/workflow.routes.js";
import { WorkflowService } from "./modules/workflows/workflow.service.js";
import { RbacCache } from "./modules/rbac/rbac-cache.js";
import { createRbacRouter } from "./modules/rbac/rbac.routes.js";
import { RbacService } from "./modules/rbac/rbac.service.js";
import { createSavedViewsRouter } from "./modules/reports/saved-views.routes.js";
import { createSearchRouter } from "./modules/search/search.routes.js";

export interface AppDependencies {
  env: AppEnv;
  pool: Pool;
  notifier?: Notifier;
  queue?: AppQueue;
  rbacCache?: RbacCache;
  schemaCache?: SchemaCache;
  jwt?: JwtService;
  platformJwt?: PlatformJwtService;
  webhookPoster?: WebhookHttpPoster;
  isNotifyConnected?: () => boolean;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();
  const rbacCache = deps.rbacCache ?? new RbacCache();
  const schemaCache = deps.schemaCache ?? new SchemaCache();
  const notifier = deps.notifier ?? new ConsoleEmailNotifier(deps.pool);
  const queue = deps.queue ?? new AppQueue(deps.env.DATABASE_URL, notifier);
  const jwt =
    deps.jwt ??
    new JwtService(
      deps.env.JWT_ED25519_ACTIVE_KID,
      deps.env.JWT_ED25519_KEYS,
      deps.env.ACCESS_TOKEN_TTL_SECONDS,
    );

  const mfaKey =
    deps.env.MFA_ENCRYPTION_KEY ??
    (deps.env.NODE_ENV === "production"
      ? (() => {
          throw new Error("MFA_ENCRYPTION_KEY is required in production");
        })()
      : "dev-only-mfa-encryption-key-do-not-use-in-prod-32bytes");

  const rbacService = new RbacService(deps.pool, rbacCache);
  const dynamicEngineService = new DynamicEngineService(deps.pool, schemaCache);
  const crmService = new CrmService(deps.pool, dynamicEngineService);
  const authService = new AuthService({
    pool: deps.pool,
    jwt,
    queue,
    rbacCache,
    refreshTtlSeconds: deps.env.REFRESH_TOKEN_TTL_SECONDS,
    mfaEncryptionKey: mfaKey,
  });

  const authenticate = createAuthenticateMiddleware({
    pool: deps.pool,
    jwt,
    rbac: rbacService,
  });

  const defaultLimiter = createRateLimitMiddleware({
    pool: deps.pool,
    bucketPrefix: "api_default",
    windowSeconds: 60,
    maxHits: 300,
  });

  app.set("trust proxy", deps.env.TRUST_PROXY_HOPS);
  app.use(requestIdMiddleware);
  app.use(
    helmet({
      hsts: deps.env.NODE_ENV === "production",
    }),
  );
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || deps.env.CORS_ORIGINS.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new AppError(403, "FORBIDDEN", "Origin not allowed"));
      },
      credentials: true,
    }),
  );
  app.use(
    express.json({
      limit: "64kb",
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  // Unauthenticated infrastructure probes (never touch tenant tables)
  app.get("/healthz", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });
  app.get("/api/v1/openapi.json", (_req, res) => {
    res.json({
      openapi: "3.1.0",
      info: { title: "Dynamic CRM API", version: "1.1.0" },
      paths: {
        "/api/v1/customers": { get: { summary: "List customers" }, post: { summary: "Create customer" } },
        "/api/v1/tickets": { get: { summary: "List tickets" }, post: { summary: "Create ticket" } },
        "/api/v1/products": { get: { summary: "List products" }, post: { summary: "Create product" } },
        "/api/v1/workflows": { get: { summary: "List workflow rules" }, post: { summary: "Create workflow rule" } },
        "/api/v1/webhooks": { get: { summary: "List webhook endpoints" }, post: { summary: "Create webhook endpoint" } },
      },
    });
  });

  app.get("/readyz", async (_req, res, next) => {
    try {
      const dbOk = await pingDatabase(deps.pool);
      const notifyOk = deps.isNotifyConnected ? deps.isNotifyConnected() : true;
      if (!dbOk || !notifyOk) {
        res.status(503).json({ status: "not_ready", dbOk, notifyOk });
        return;
      }
      res.status(200).json({ status: "ready" });
    } catch (err) {
      next(err);
    }
  });

  app.use("/api/v1", defaultLimiter);
  app.use(
    "/api/v1/public",
    createPublicCrmRouter({
      pool: deps.pool,
      crmService,
    }),
  );
  app.use(
    "/api/v1/auth",
    createAuthRouter({
      pool: deps.pool,
      authService,
      jwt,
      authenticate,
      refreshTtlSeconds: deps.env.REFRESH_TOKEN_TTL_SECONDS,
      cookieSecure: deps.env.COOKIE_SECURE,
    }),
  );
  app.use(
    "/api/v1",
    createRbacRouter({
      authenticate,
      rbacService,
      authService,
    }),
  );
  app.use(
    "/api/v1",
    createAuditRouter({
      pool: deps.pool,
      authenticate,
    }),
  );
  app.use(
    "/api/v1",
    createDynamicEngineRouter({
      authenticate,
      service: dynamicEngineService,
    }),
  );
  app.use(
    "/api/v1",
    createCrmRouter({
      authenticate,
      crmService,
    }),
  );
  app.use(
    "/api/v1",
    createImportExportRouter({
      pool: deps.pool,
      authenticate,
      dynamicEngine: dynamicEngineService,
    }),
  );
  app.use(
    "/api/v1",
    createSearchRouter({
      pool: deps.pool,
      authenticate,
    }),
  );
  app.use(
    "/api/v1",
    createSavedViewsRouter({
      pool: deps.pool,
      authenticate,
    }),
  );

  const moduleGuard = createModuleGuard(deps.pool);

  const platformJwt =
    deps.platformJwt ??
    new PlatformJwtService(
      deps.env.PLATFORM_JWT_ACTIVE_KID,
      deps.env.PLATFORM_JWT_KEYS,
      deps.env.ACCESS_TOKEN_TTL_SECONDS,
    );
  const platformService = new PlatformService(deps.pool, platformJwt, mfaKey);
  const billingService = new BillingService(deps.pool, notifier, deps.env.RAZORPAY_WEBHOOK_SECRET);

  app.use("/public", createPublicBillingRouter({ service: billingService }));
  app.use("/platform/v1", createPlatformRouter({ platformJwt, service: platformService }));
  app.use("/api/v1", createTenantBillingRouter({ authenticate, service: billingService }));

  const ordersBillingService = new OrdersBillingService(deps.pool);
  app.use(
    "/api/v1",
    createOrdersBillingRouter({
      authenticate,
      moduleGuard: moduleGuard("orders_billing"),
      service: ordersBillingService,
    }),
  );

  const inventoryService = new InventoryService(deps.pool);
  app.use(
    "/api/v1",
    createInventoryRouter({
      authenticate,
      moduleGuard: moduleGuard("inventory"),
      service: inventoryService,
    }),
  );

  const workflowService = new WorkflowService(deps.pool);
  const serviceDeskService = new ServiceDeskService(deps.pool, (client, tenantId, event, entityType, entityId, record) =>
    workflowService.evaluateTriggers(client, tenantId, event, entityType, entityId, record),
  );
  const webhookService = new WebhookService(deps.pool, mfaKey, deps.webhookPoster);
  const apiKeysService = new ApiKeysService(deps.pool);

  app.use(
    "/api/v1",
    createServiceDeskRouter({
      authenticate,
      moduleGuard: moduleGuard("service_desk"),
      service: serviceDeskService,
    }),
  );
  app.use(
    "/api/v1",
    createWorkflowRouter({
      authenticate,
      moduleGuard: moduleGuard("automation_reporting"),
      service: workflowService,
    }),
  );
  app.use("/api/v1", createWebhookRouter({ authenticate, service: webhookService }));
  app.use("/api/v1", createApiKeysRouter({ authenticate, service: apiKeysService }));

  app.use((_req, _res, next) => {
    next(new AppError(404, "NOT_FOUND", "Route not found"));
  });

  app.use(errorHandlerMiddleware);
  return app;
}
