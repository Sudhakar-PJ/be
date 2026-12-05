import { logger } from "../config/logger";
import { TaskAssignedPayload, WelcomeEmailPayload, AuthTokenEmailPayload } from "../jobs/contracts";
import { emailsSentTotal, emailSendDurationSeconds } from "../metrics/queue.metrics";
import { authTokenAad, decryptSecret } from "../lib/envelope-encryption";

export interface SentEmailRecord {
  to: string;
  subject: string;
  template: "task-assigned" | "welcome-email" | "email-verification" | "password-reset";
  payload: Record<string, unknown>;
  sentAt: Date;
}

export interface IEmailService {
  sendTaskAssignedEmail(payload: TaskAssignedPayload): Promise<void>;
  sendWelcomeEmail(payload: WelcomeEmailPayload): Promise<void>;
  sendVerificationEmail(payload: AuthTokenEmailPayload): Promise<void>;
  sendPasswordResetEmail(payload: AuthTokenEmailPayload): Promise<void>;
}

/**
 * In-memory Mock Email Service for Development & Automated Testing.
 * Stores dispatched emails in an array for test assertions.
 */
class MockEmailService implements IEmailService {
  private sentEmails: SentEmailRecord[] = [];

  async sendTaskAssignedEmail(payload: TaskAssignedPayload): Promise<void> {
    const start = process.hrtime.bigint();
    const subject = `[Task #${payload.taskNumber}] Assigned: ${payload.taskTitle}`;

    try {
      // Simulate network roundtrip latency
      await new Promise((resolve) => setTimeout(resolve, 50));

      this.sentEmails.push({
        to: payload.assigneeEmail,
        subject,
        template: "task-assigned",
        payload: { ...payload },
        sentAt: new Date(),
      });

      const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
      emailSendDurationSeconds.observe({ template: "task-assigned" }, durationSec);
      emailsSentTotal.inc({ template: "task-assigned", status: "success" });

      logger.info(
        {
          to: payload.assigneeEmail,
          taskId: payload.taskId,
          taskNumber: payload.taskNumber,
          subject,
        },
        "📧 [EMAIL DISPATCHED] Task assignment notification delivered",
      );
    } catch (err) {
      const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
      emailSendDurationSeconds.observe({ template: "task-assigned" }, durationSec);
      emailsSentTotal.inc({ template: "task-assigned", status: "failure" });
      throw err;
    }
  }

  async sendWelcomeEmail(payload: WelcomeEmailPayload): Promise<void> {
    const start = process.hrtime.bigint();
    const subject = `Welcome to the Platform, ${payload.name}!`;

    try {
      await new Promise((resolve) => setTimeout(resolve, 50));

      this.sentEmails.push({
        to: payload.email,
        subject,
        template: "welcome-email",
        payload: { ...payload },
        sentAt: new Date(),
      });

      const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
      emailSendDurationSeconds.observe({ template: "welcome-email" }, durationSec);
      emailsSentTotal.inc({ template: "welcome-email", status: "success" });

      logger.info(
        {
          to: payload.email,
          name: payload.name,
          subject,
        },
        "📧 [EMAIL DISPATCHED] Welcome email delivered",
      );
    } catch (err) {
      const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
      emailSendDurationSeconds.observe({ template: "welcome-email" }, durationSec);
      emailsSentTotal.inc({ template: "welcome-email", status: "failure" });
      throw err;
    }
  }

  private async recordMockEmail(
    template: SentEmailRecord["template"],
    to: string,
    subject: string,
    payload: Record<string, unknown>,
    logMessage: string,
  ): Promise<void> {
    const start = process.hrtime.bigint();
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      this.sentEmails.push({
        to,
        subject,
        template,
        payload,
        sentAt: new Date(),
      });
      const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
      emailSendDurationSeconds.observe({ template }, durationSec);
      emailsSentTotal.inc({ template, status: "success" });
      logger.info({ to, subject }, logMessage);
    } catch (err) {
      const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
      emailSendDurationSeconds.observe({ template }, durationSec);
      emailsSentTotal.inc({ template, status: "failure" });
      throw err;
    }
  }

  /**
   * Builds what the email body would carry: the decrypted one-time token goes into the
   * rendered message only, never back into queues, logs, or the database.
   */
  private renderAuthTokenEmail(payload: AuthTokenEmailPayload): Record<string, unknown> {
    const token = decryptSecret(payload.tokenEnvelope, authTokenAad(payload.userId));
    return { userId: payload.userId, name: payload.name, token };
  }

  async sendVerificationEmail(payload: AuthTokenEmailPayload): Promise<void> {
    await this.recordMockEmail(
      "email-verification",
      payload.email,
      "Verify your email address",
      this.renderAuthTokenEmail(payload),
      "📧 [EMAIL DISPATCHED] Email verification link delivered",
    );
  }

  async sendPasswordResetEmail(payload: AuthTokenEmailPayload): Promise<void> {
    await this.recordMockEmail(
      "password-reset",
      payload.email,
      "Reset your password",
      this.renderAuthTokenEmail(payload),
      "📧 [EMAIL DISPATCHED] Password reset link delivered",
    );
  }

  /**
   * Test assertion helpers
   */
  getSentEmails(): readonly SentEmailRecord[] {
    return [...this.sentEmails];
  }

  clearSentEmails(): void {
    this.sentEmails = [];
  }
}

export const emailService = new MockEmailService();
