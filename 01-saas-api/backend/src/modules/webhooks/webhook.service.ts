import crypto from "crypto";
import net from "net";
import { isPrivateOrReservedIp, stripIpv6Brackets } from "../../services/webhook-delivery.service";
import { uuidv7 } from "uuidv7";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { BadRequestError, NotFoundError } from "../../lib/apiError";
import { type KeysetOptions, type PaginatedResult } from "../../lib/pagination";
import {
  type CreateWebhookSubscriptionInput,
  type UpdateWebhookSubscriptionInput,
  type WebhookSubscriptionResponse,
  type WebhookSubscriptionWithSecretResponse,
  type WebhookDeliveryResponse,
} from "./webhook.schema";
import {
  WebhookRepository,
  webhookRepository,
  toWebhookSubscriptionResponse,
  toWebhookSubscriptionWithSecretResponse,
} from "./webhook.repository";
import { auditService } from "../audit/audit.service";
import { withTenantTransaction } from "../../config/database";
import { outboxRelayService } from "../../services/outbox-relay.service";
import { encryptSecret } from "../../lib/envelope-encryption";

export const WEBHOOK_SECRET_PREFIX = "whsec_";

/**
 * The webhook URL as the audit log (and the app log) keeps it: origin and path only.
 * Receivers often take a credential in the URL (`https://user:pass@host/...` or
 * `?token=...`), and the audit log is readable by every admin and kept for good, so the
 * userinfo, query string and fragment are dropped. A URL that doesn't parse (it can't: it
 * was validated on create) is not recorded.
 */
export function auditSafeWebhookUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Generates a cryptographically secure 256-bit secret for HMAC-SHA256 signing.
 */
export function generateWebhookSecret(): string {
  const entropy = crypto.randomBytes(32).toString("base64url");
  return `${WEBHOOK_SECRET_PREFIX}${entropy}`;
}

/**
 * Validates the destination URL to prevent Server-Side Request Forgery (SSRF).
 */
export function validateWebhookUrl(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl);
    // WHATWG URL already canonicalizes IP hosts (decimal/hex IPv4 -> dotted, IPv6
    // compressed); strip the brackets it keeps around IPv6 so net.isIP recognizes it.
    const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase()).replace(/\.$/, "");

    const blockedHostnames = ["localhost", "metadata.google.internal", "metadata"];
    const blockedSuffixes = [".localhost", ".internal", ".local"];

    if (!env.ALLOW_PRIVATE_WEBHOOK_URLS) {
      if (
        blockedHostnames.includes(hostname) ||
        blockedSuffixes.some((suffix) => hostname.endsWith(suffix))
      ) {
        throw new BadRequestError(
          "Webhook URL cannot target localhost or internal hostnames",
          "WEBHOOK_URL_NOT_PUBLIC",
        );
      }

      // Literal IPs: classify every private/reserved/metadata range (IPv4 and IPv6,
      // including IPv4-mapped forms). Hostnames are re-checked against their resolved
      // IPs at delivery time by the SSRF-safe agent.
      if (net.isIP(hostname) && isPrivateOrReservedIp(hostname)) {
        throw new BadRequestError(
          "Webhook URL cannot target private or reserved IP addresses",
          "WEBHOOK_URL_NOT_PUBLIC",
        );
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    throw new BadRequestError("Invalid webhook destination URL format", "INVALID_WEBHOOK_URL");
  }
}

export class WebhookService {
  constructor(private readonly repo: WebhookRepository = webhookRepository) {}

  /**
   * Registers a new webhook subscription and mints its HMAC signing secret.
   */
  async createSubscription(
    tenantId: string,
    userId: string,
    input: CreateWebhookSubscriptionInput,
  ): Promise<WebhookSubscriptionWithSecretResponse> {
    validateWebhookUrl(input.url);

    const subscriptionId = uuidv7();
    const secret = generateWebhookSecret();
    const encryptedSecret = encryptSecret(secret, `${tenantId}:${subscriptionId}`);

    const record = await withTenantTransaction(tenantId, async (client) => {
      const created = await this.repo.create(
        tenantId,
        {
          id: subscriptionId,
          createdBy: userId,
          url: input.url,
          secret: encryptedSecret,
          events: input.events,
        },
        client,
      );
      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: userId,
        action: "webhook.created",
        resourceType: "webhook",
        resourceId: subscriptionId,
        payload: { url: auditSafeWebhookUrl(input.url), events: input.events },
      });
      return created;
    });
    outboxRelayService.kick();

    logger.info(
      {
        subscriptionId,
        tenantId,
        userId,
        url: auditSafeWebhookUrl(input.url),
        events: input.events,
      },
      "Webhook subscription created successfully",
    );
    return { ...toWebhookSubscriptionWithSecretResponse(record), secret };
  }

  /**
   * Retrieves a single subscription by ID without the secret.
   */
  async getSubscription(tenantId: string, id: string): Promise<WebhookSubscriptionResponse> {
    const record = await this.repo.findById(tenantId, id);

    if (!record) {
      throw new NotFoundError(`Webhook subscription with ID '${id}' not found`);
    }

    return toWebhookSubscriptionResponse(record);
  }

  /**
   * Lists subscriptions registered for the tenant using bounded keyset pagination.
   */
  async listSubscriptions(
    tenantId: string,
    options: KeysetOptions = {},
  ): Promise<PaginatedResult<WebhookSubscriptionResponse>> {
    return this.repo.findAll(tenantId, options);
  }

  /**
   * Updates an existing webhook subscription (e.g. changing events, URL, or toggling active status).
   */
  async updateSubscription(
    tenantId: string,
    id: string,
    input: UpdateWebhookSubscriptionInput,
    actorId: string | null,
  ): Promise<WebhookSubscriptionResponse> {
    if (input.url) {
      validateWebhookUrl(input.url);
    }

    // Verify existence first
    const existing = await this.repo.findById(tenantId, id);
    if (!existing) {
      throw new NotFoundError(`Webhook subscription with ID '${id}' not found`);
    }

    const updated = await withTenantTransaction(tenantId, async (client) => {
      const row = await this.repo.update(
        tenantId,
        id,
        {
          ...(input.url !== undefined && { url: input.url }),
          ...(input.events !== undefined && { events: input.events }),
          ...(input.isActive !== undefined && { isActive: input.isActive }),
        },
        client,
      );
      if (row) {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "webhook.updated",
          resourceType: "webhook",
          resourceId: id,
          payload: {
            updates:
              input.url === undefined ? input : { ...input, url: auditSafeWebhookUrl(input.url) },
          },
        });
      }
      return row;
    });
    outboxRelayService.kick();

    if (!updated) {
      throw new NotFoundError(`Webhook subscription with ID '${id}' not found`);
    }

    logger.info(
      { subscriptionId: id, tenantId, updates: input },
      "Webhook subscription updated successfully",
    );

    return toWebhookSubscriptionResponse(updated);
  }

  /**
   * Rotates the HMAC-SHA256 signing secret for a subscription.
   */
  async rotateSecret(
    tenantId: string,
    id: string,
    actorId: string | null,
  ): Promise<WebhookSubscriptionWithSecretResponse> {
    const existing = await this.repo.findById(tenantId, id);
    if (!existing) {
      throw new NotFoundError(`Webhook subscription with ID '${id}' not found`);
    }

    const newSecret = generateWebhookSecret();
    const encryptedSecret = encryptSecret(newSecret, `${tenantId}:${id}`);
    const updated = await withTenantTransaction(tenantId, async (client) => {
      const row = await this.repo.rotateSecret(tenantId, id, encryptedSecret, client);
      if (row) {
        // Never put the secret (plain or encrypted) in the audit payload.
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "webhook.secret_rotated",
          resourceType: "webhook",
          resourceId: id,
        });
      }
      return row;
    });
    outboxRelayService.kick();

    if (!updated) {
      throw new NotFoundError(`Webhook subscription with ID '${id}' not found`);
    }

    logger.info({ subscriptionId: id, tenantId }, "Webhook signing secret rotated successfully");

    return {
      ...toWebhookSubscriptionWithSecretResponse(updated),
      secret: newSecret,
    };
  }

  /**
   * Permanently deletes a webhook subscription.
   */
  async deleteSubscription(tenantId: string, id: string, actorId: string | null): Promise<void> {
    const deleted = await withTenantTransaction(tenantId, async (client) => {
      const removed = await this.repo.delete(tenantId, id, client);
      if (removed) {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "webhook.deleted",
          resourceType: "webhook",
          resourceId: id,
          payload: { url: auditSafeWebhookUrl(removed.url) },
        });
      }
      return removed !== null;
    });
    outboxRelayService.kick();

    if (!deleted) {
      throw new NotFoundError(`Webhook subscription with ID '${id}' not found`);
    }

    logger.info({ subscriptionId: id, tenantId }, "Webhook subscription deleted successfully");
  }

  /**
   * Lists delivery audit logs for a subscription using bounded keyset pagination.
   */
  async listDeliveries(
    tenantId: string,
    subscriptionId: string,
    options: KeysetOptions = {},
  ): Promise<PaginatedResult<WebhookDeliveryResponse>> {
    // Verify subscription belongs to this tenant
    const existing = await this.repo.findById(tenantId, subscriptionId);
    if (!existing) {
      throw new NotFoundError(`Webhook subscription with ID '${subscriptionId}' not found`);
    }

    return this.repo.listDeliveries(tenantId, subscriptionId, options);
  }
}

export const webhookService = new WebhookService();
