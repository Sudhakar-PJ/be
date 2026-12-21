import { env } from "../config/env";
import {
  EMAIL_CHANGE_TOKEN_HOURS,
  EMAIL_VERIFICATION_TOKEN_HOURS,
  PASSWORD_RESET_TOKEN_MINUTES,
} from "../modules/auth/token-lifetimes";
import {
  type EmailChangeNoticePayload,
  TaskAssignedPayload,
  WelcomeEmailPayload,
  AuthTokenEmailPayload,
  WorkspaceInvitationPayload,
} from "../jobs/contracts";
import { emailsSentTotal, emailSendDurationSeconds } from "../metrics/queue.metrics";
import { authTokenAad, decryptSecret, inviteTokenAad } from "../lib/envelope-encryption";
import {
  type BrandConfig,
  type EmailTemplateName,
  type RenderedEmail,
  renderEmailChangeConfirmEmail,
  renderEmailChangeNoticeEmail,
  renderPasswordResetEmail,
  renderTaskAssignedEmail,
  renderVerificationEmail,
  renderWelcomeEmail,
  renderWorkspaceInvitationEmail,
} from "./email/templates";
import {
  type EmailTransport,
  MockEmailTransport,
  ResendEmailTransport,
  type SentEmailRecord,
} from "./email/transports";

export type { SentEmailRecord } from "./email/transports";

export interface SendOptions {
  /** Stable per-message key (the BullMQ job id) so provider retries never double-send. */
  idempotencyKey?: string;
}

/** Invitation details resolved from the database by the worker at send time. */
export interface WorkspaceInvitationEmailInput {
  email: string;
  workspaceName: string;
  inviterName: string | null;
  role: string;
  expiresAt: Date;
}

export interface IEmailService {
  sendTaskAssignedEmail(payload: TaskAssignedPayload, options?: SendOptions): Promise<void>;
  sendWelcomeEmail(payload: WelcomeEmailPayload, options?: SendOptions): Promise<void>;
  sendVerificationEmail(payload: AuthTokenEmailPayload, options?: SendOptions): Promise<void>;
  sendPasswordResetEmail(payload: AuthTokenEmailPayload, options?: SendOptions): Promise<void>;
  sendEmailChangeConfirmEmail(payload: AuthTokenEmailPayload, options?: SendOptions): Promise<void>;
  sendEmailChangeNoticeEmail(
    payload: EmailChangeNoticePayload,
    options?: SendOptions,
  ): Promise<void>;
  sendWorkspaceInvitationEmail(
    payload: WorkspaceInvitationPayload,
    invitation: WorkspaceInvitationEmailInput,
    options?: SendOptions,
  ): Promise<void>;
}

/**
 * Renders transactional emails and hands them to the configured transport
 * (EMAIL_PROVIDER: "mock" in development/tests, "resend" in deployed environments).
 */
export class EmailService implements IEmailService {
  constructor(
    private readonly transport: EmailTransport,
    private readonly brand: BrandConfig,
  ) {}

  get providerName(): EmailTransport["name"] {
    return this.transport.name;
  }

  async sendTaskAssignedEmail(payload: TaskAssignedPayload, options?: SendOptions): Promise<void> {
    const rendered = renderTaskAssignedEmail(this.brand, payload);
    await this.deliver("task-assigned", payload.assigneeEmail, rendered, { ...payload }, options);
  }

  async sendWelcomeEmail(payload: WelcomeEmailPayload, options?: SendOptions): Promise<void> {
    const rendered = renderWelcomeEmail(this.brand, { name: payload.name });
    await this.deliver("welcome-email", payload.email, rendered, { ...payload }, options);
  }

  async sendVerificationEmail(
    payload: AuthTokenEmailPayload,
    options?: SendOptions,
  ): Promise<void> {
    // The decrypted one-time token goes into the rendered message only, never back into
    // queues, logs, or the database.
    const token = decryptSecret(payload.tokenEnvelope, authTokenAad(payload.userId));
    const rendered = renderVerificationEmail(this.brand, {
      name: payload.name,
      token,
      expiresInHours: EMAIL_VERIFICATION_TOKEN_HOURS,
    });
    await this.deliver(
      "email-verification",
      payload.email,
      rendered,
      { userId: payload.userId, name: payload.name, token },
      options,
    );
  }

  async sendPasswordResetEmail(
    payload: AuthTokenEmailPayload,
    options?: SendOptions,
  ): Promise<void> {
    const token = decryptSecret(payload.tokenEnvelope, authTokenAad(payload.userId));
    const rendered = renderPasswordResetEmail(this.brand, {
      name: payload.name,
      token,
      expiresInMinutes: PASSWORD_RESET_TOKEN_MINUTES,
    });
    await this.deliver(
      "password-reset",
      payload.email,
      rendered,
      { userId: payload.userId, name: payload.name, token },
      options,
    );
  }

  /** To the NEW address: following the link proves the user owns it. */
  async sendEmailChangeConfirmEmail(
    payload: AuthTokenEmailPayload,
    options?: SendOptions,
  ): Promise<void> {
    const token = decryptSecret(payload.tokenEnvelope, authTokenAad(payload.userId));
    const rendered = renderEmailChangeConfirmEmail(this.brand, {
      name: payload.name,
      token,
      expiresInHours: EMAIL_CHANGE_TOKEN_HOURS,
    });
    await this.deliver(
      "email-change-confirm",
      payload.email,
      rendered,
      { userId: payload.userId, name: payload.name, token },
      options,
    );
  }

  /** To the CURRENT address: a change was requested, or has happened. */
  async sendEmailChangeNoticeEmail(
    payload: EmailChangeNoticePayload,
    options?: SendOptions,
  ): Promise<void> {
    const rendered = renderEmailChangeNoticeEmail(this.brand, {
      name: payload.name,
      stage: payload.stage,
    });
    await this.deliver(
      "email-change-notice",
      payload.email,
      rendered,
      { userId: payload.userId, name: payload.name, stage: payload.stage },
      options,
    );
  }

  async sendWorkspaceInvitationEmail(
    payload: WorkspaceInvitationPayload,
    invitation: WorkspaceInvitationEmailInput,
    options?: SendOptions,
  ): Promise<void> {
    const token = decryptSecret(payload.tokenEnvelope, inviteTokenAad(payload.invitationId));
    const rendered = renderWorkspaceInvitationEmail(this.brand, {
      workspaceName: invitation.workspaceName,
      inviterName: invitation.inviterName,
      role: invitation.role,
      token,
      expiresAt: invitation.expiresAt,
    });
    await this.deliver(
      "workspace-invitation",
      invitation.email,
      rendered,
      { tenantId: payload.tenantId, invitationId: payload.invitationId, token },
      options,
    );
  }

  private async deliver(
    template: EmailTemplateName,
    to: string,
    rendered: RenderedEmail,
    data: Record<string, unknown>,
    options?: SendOptions,
  ): Promise<void> {
    const start = process.hrtime.bigint();
    try {
      await this.transport.send({
        to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        template,
        ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        data,
      });
      emailsSentTotal.inc({ template, status: "success" });
    } catch (err) {
      emailsSentTotal.inc({ template, status: "failure" });
      throw err;
    } finally {
      emailSendDurationSeconds.observe({ template }, Number(process.hrtime.bigint() - start) / 1e9);
    }
  }

  /**
   * Test assertion helpers (mock transport only; empty for real providers).
   */
  getSentEmails(): readonly SentEmailRecord[] {
    return this.transport instanceof MockEmailTransport ? this.transport.getSent() : [];
  }

  clearSentEmails(): void {
    if (this.transport instanceof MockEmailTransport) this.transport.clear();
  }
}

function createTransport(): EmailTransport {
  if (env.EMAIL_PROVIDER === "resend") {
    // env.ts guarantees RESEND_API_KEY is set when EMAIL_PROVIDER=resend.
    return new ResendEmailTransport({
      apiKey: env.RESEND_API_KEY!,
      from: env.EMAIL_FROM,
      ...(env.EMAIL_REPLY_TO ? { replyTo: env.EMAIL_REPLY_TO } : {}),
      ...(env.RESEND_BASE_URL ? { baseUrl: env.RESEND_BASE_URL } : {}),
    });
  }
  return new MockEmailTransport();
}

export const emailService = new EmailService(createTransport(), {
  appName: env.APP_NAME,
  appBaseUrl: env.APP_BASE_URL,
});
