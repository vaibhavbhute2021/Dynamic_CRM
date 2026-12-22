import type { Pool } from "pg";
import { isEmailSuppressed } from "../../db/privileged.js";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Notifier {
  sendEmail(msg: EmailMessage): Promise<{ delivered: boolean; suppressed?: boolean }>;
}

export class ConsoleEmailNotifier implements Notifier {
  readonly sent: EmailMessage[] = [];

  constructor(private readonly pool: Pool) {}

  async sendEmail(msg: EmailMessage): Promise<{ delivered: boolean; suppressed?: boolean }> {
    const suppressed = await isEmailSuppressed(this.pool, msg.to);
    if (suppressed) {
      return { delivered: false, suppressed: true };
    }
    this.sent.push(msg);
    if (process.env["NODE_ENV"] !== "test") {
      console.log(
        JSON.stringify({
          time: new Date().toISOString(),
          level: "info",
          msg: "Email queued/dispatched (console adapter)",
          to: msg.to,
          subject: msg.subject,
        }),
      );
    }
    return { delivered: true };
  }
}
