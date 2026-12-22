import pg, { type Client } from "pg";
import type { SchemaCache } from "../modules/dynamic-engine/compiler.js";
import type { RbacCache } from "../modules/rbac/rbac-cache.js";

interface NotifyPayload {
  type?: string;
  tenantId?: string;
  roleId?: string;
  entityKey?: string;
}

/**
 * Direct unpooled PostgreSQL LISTEN connection for dynamic_crm_events.
 * Bypasses any transaction pooler per docs/02_ARCHITECTURE.md §2.
 */
export class NotifyListener {
  private client: Client | null = null;
  private connected = false;
  private stopped = false;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly directDatabaseUrl: string,
    private readonly rbacCache: RbacCache,
    private readonly schemaCache?: SchemaCache,
    private readonly onEvent?: (event: NotifyPayload) => void,
  ) {}

  isConnected(): boolean {
    return this.connected;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connected = false;
    if (this.client) {
      try {
        await this.client.end();
      } catch {
        // ignore close errors during shutdown
      }
      this.client = null;
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const client = new pg.Client({ connectionString: this.directDatabaseUrl });
    this.client = client;

    client.on("notification", (msg) => {
      if (msg.channel !== "dynamic_crm_events" || !msg.payload) return;
      try {
        const event = JSON.parse(msg.payload) as NotifyPayload;
        if (event.type === "rbac.invalidated" && event.tenantId) {
          this.rbacCache.invalidateTenant(event.tenantId);
        }
        if (event.type === "schema.invalidated" && event.tenantId) {
          this.schemaCache?.invalidate(event.tenantId, event.entityKey);
        }
        this.onEvent?.(event);
      } catch {
        // ignore malformed notify payloads
      }
    });

    client.on("error", () => {
      this.connected = false;
      this.scheduleReconnect();
    });

    client.on("end", () => {
      this.connected = false;
      this.scheduleReconnect();
    });

    await client.connect();
    await client.query("LISTEN dynamic_crm_events");
    this.connected = true;
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(() => {
        this.scheduleReconnect();
      });
    }, 2_000);
  }
}
