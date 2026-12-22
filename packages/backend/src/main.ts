import { createServer } from "node:http";
import { createApp } from "./app.js";
import { parseEnv } from "./config/env.js";
import { assertNonPrivilegedDbRole } from "./db/boot-check.js";
import { createRuntimePool } from "./db/pool.js";
import { AppQueue } from "./jobs/queue.js";
import { ConsoleEmailNotifier } from "./modules/notifications/notifier.js";
import { RbacCache } from "./modules/rbac/rbac-cache.js";
import { NotifyListener } from "./realtime/notify-listener.js";

async function bootstrap(): Promise<void> {
  const env = parseEnv();
  const pool = createRuntimePool(env.DATABASE_URL);

  try {
    const roleCheck = await assertNonPrivilegedDbRole(pool);
    console.log(
      JSON.stringify({
        time: new Date().toISOString(),
        level: "info",
        msg: "Boot role assertion passed",
        dbUser: roleCheck.currentUser,
      }),
    );
  } catch (err) {
    console.error("FATAL:", err instanceof Error ? err.message : err);
    await pool.end();
    process.exit(1);
  }

  const rbacCache = new RbacCache();
  const notifier = new ConsoleEmailNotifier(pool);
  const queue = new AppQueue(env.DATABASE_URL, notifier);
  await queue.start();

  const notifyListener = new NotifyListener(env.DIRECT_DATABASE_URL ?? env.DATABASE_URL, rbacCache);
  await notifyListener.start();

  const app = createApp({
    env,
    pool,
    notifier,
    queue,
    rbacCache,
    isNotifyConnected: () => notifyListener.isConnected(),
  });
  const server = createServer(app);

  server.listen(env.PORT, () => {
    console.log(
      JSON.stringify({
        time: new Date().toISOString(),
        level: "info",
        msg: "Dynamic CRM backend listening",
        port: env.PORT,
        env: env.NODE_ENV,
      }),
    );
  });

  const shutdown = async (signal: string) => {
    console.log(
      JSON.stringify({
        time: new Date().toISOString(),
        level: "info",
        msg: `Received ${signal}, shutting down`,
      }),
    );
    server.close(async () => {
      await notifyListener.stop();
      await queue.stop();
      await pool.end();
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

bootstrap().catch((err) => {
  console.error("FATAL bootstrap error:", err);
  process.exit(1);
});
