import { UnrecoverableError } from "bullmq";
import { logger } from "../../config/logger";
import { type EmailTemplateName } from "./templates";

/** A fully rendered message, ready to hand to a provider. */
export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  template: EmailTemplateName;
  /**
   * Stable key for this logical message (the BullMQ job id). A retried job reuses it, so
   * the provider sends the email at most once even if a previous attempt timed out.
   */
  idempotencyKey?: string;
  /** Template data, kept by the mock transport for test assertions. Never sent anywhere. */
  data: Record<string, unknown>;
}

export interface EmailTransport {
  readonly name: "mock" | "resend";
  send(email: OutgoingEmail): Promise<void>;
}

export interface SentEmailRecord {
  to: string;
  subject: string;
  template: EmailTemplateName;
  payload: Record<string, unknown>;
  html: string;
  text: string;
  sentAt: Date;
}

/**
 * Development & test transport: keeps messages in memory for assertions and logs a summary.
 * Never logs bodies or tokens.
 */
export class MockEmailTransport implements EmailTransport {
  readonly name = "mock" as const;
  private sent: SentEmailRecord[] = [];

  async send(email: OutgoingEmail): Promise<void> {
    this.sent.push({
      to: email.to,
      subject: email.subject,
      template: email.template,
      payload: { ...email.data },
      html: email.html,
      text: email.text,
      sentAt: new Date(),
    });
    logger.info(
      { to: email.to, subject: email.subject, template: email.template },
      "📧 [MOCK EMAIL] Not sent (EMAIL_PROVIDER=mock); recorded in memory",
    );
  }

  getSent(): readonly SentEmailRecord[] {
    return [...this.sent];
  }

  clear(): void {
    this.sent = [];
  }
}

export interface ResendTransportOptions {
  apiKey: string;
  from: string;
  replyTo?: string;
  /** Override for tests. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
}

/**
 * Sends through the Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email).
 *
 * Failure handling, so BullMQ's retry policy does the right thing:
 * - 429 and 5xx, network errors and timeouts: thrown as normal errors, so the job retries
 *   with backoff.
 * - 409: an idempotency conflict (the same key is still being processed after a timed-out
 *   attempt, or was reused with a different body). Retried too: once the first request
 *   settles, the retry either returns the original result or the job fails after its
 *   attempts run out, instead of the email being dropped on the first conflict.
 * - Other 4xx (bad API key, unverified sender domain, invalid recipient): thrown as
 *   UnrecoverableError, because retrying cannot fix them.
 */
export class ResendEmailTransport implements EmailTransport {
  readonly name = "resend" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(private readonly options: ResendTransportOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.baseUrl = options.baseUrl ?? "https://api.resend.com";
  }

  async send(email: OutgoingEmail): Promise<void> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": "saas-api-email/1.0",
    };
    if (email.idempotencyKey) {
      // Resend keeps idempotency keys for 24h; max 256 chars.
      headers["Idempotency-Key"] = `${email.template}/${email.idempotencyKey}`.slice(0, 256);
    }

    const body = {
      from: this.options.from,
      to: [email.to],
      subject: email.subject,
      html: email.html,
      text: email.text,
      ...(this.options.replyTo ? { reply_to: this.options.replyTo } : {}),
      tags: [{ name: "template", value: email.template }],
    };

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/emails`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // Network failure or timeout: retryable.
      throw new Error(`Resend request failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (response.ok) {
      const result = (await response.json().catch(() => ({}))) as { id?: string };
      logger.info(
        { template: email.template, providerMessageId: result.id },
        "📧 Email accepted by Resend",
      );
      return;
    }

    const detail = await this.readError(response);
    const message = `Resend rejected email (${response.status}): ${detail}`;
    if (response.status === 409 || response.status === 429 || response.status >= 500) {
      throw new Error(message);
    }
    throw new UnrecoverableError(message);
  }

  private async readError(response: Response): Promise<string> {
    try {
      const json = (await response.json()) as { name?: string; message?: string };
      return [json.name, json.message].filter(Boolean).join(": ") || response.statusText;
    } catch {
      return response.statusText;
    }
  }
}
