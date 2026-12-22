import PgBoss from "pg-boss";
import type { EmailMessage, Notifier } from "../modules/notifications/notifier.js";

export const QUEUE_EMAIL_SEND = "email.send";

export class AppQueue {
  private readonly boss: PgBoss;
  private started = false;

  constructor(
    databaseUrl: string,
    private readonly notifier: Notifier,
  ) {
    this.boss = new PgBoss({
      connectionString: databaseUrl,
      schema: "pgboss",
      migrate: false,
    });
  }

  async start(): Promise<void> {
    if (this.started) return;
    await this.boss.start();
    await this.boss.createQueue(QUEUE_EMAIL_SEND);
    await this.boss.work<EmailMessage>(QUEUE_EMAIL_SEND, async (jobs) => {
      for (const job of jobs) {
        await this.notifier.sendEmail(job.data);
      }
    });
    this.started = true;
  }

  async enqueueEmail(msg: EmailMessage): Promise<void> {
    if (!this.started) {
      await this.notifier.sendEmail(msg);
      return;
    }
    await this.boss.send(QUEUE_EMAIL_SEND, msg, {
      retryLimit: 5,
      retryBackoff: true,
    });
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    await this.boss.stop({ graceful: true, timeout: 5_000 });
    this.started = false;
  }
}
