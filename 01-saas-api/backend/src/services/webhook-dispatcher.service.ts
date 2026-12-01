import crypto from "crypto";
import { uuidv7 } from "uuidv7";
import { logger } from "../config/logger";
import { enqueueWebhookDelivery } from "../jobs/queues";
import { getCorrelationId } from "../lib/context";
import { webhookRepository, WebhookRepository } from "../modules/webhooks/webhook.repository";
import { type WebhookEvent } from "../modules/webhooks/webhook.schema";

/**
 * Only concrete domain events can be emitted; wildcard '*' is subscription-only.
 */
export type DispatchableWebhookEvent = Exclude<WebhookEvent, "*">;

export interface DispatchWebhookEventInput {
  tenantId: string;
  actorId?: string | undefined;
  event: DispatchableWebhookEvent;
  data: Record<string, unknown>;
  correlationId?: string | undefined;
  occurredAt?: string | undefined;
  outboxEventId?: string | undefined;
  throwOnFailure?: boolean | undefined;
}

/**
 * Derives a deterministic RFC 4122 UUID from a seed string so retried outbox
 * fan-outs produce identical BullMQ jobIds and never enqueue duplicates.
 */
function deterministicUuid(seed: string): string {
  const hex = crypto.createHash("sha256").update(seed).digest("hex");
  const part1 = hex.slice(0, 8);
  const part2 = hex.slice(8, 12);
  const part3 = `4${hex.slice(13, 16)}`;
  const variantNibble = ((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  const part4 = `${variantNibble}${hex.slice(17, 20)}`;
  const part5 = hex.slice(20, 32);
  return `${part1}-${part2}-${part3}-${part4}-${part5}`;
}

export class WebhookDispatcherService {
  constructor(private readonly repo: WebhookRepository = webhookRepository) {}

  /**
   * Queries active tenant subscriptions matching `event` (or '*') and
   * fans out one independent BullMQ delivery job per matching subscription.
   */
  async dispatch(input: DispatchWebhookEventInput): Promise<void> {
    try {
      const subscribers = await this.repo.findSubscribersForEvent(input.tenantId, input.event);

      if (subscribers.length === 0) {
        return;
      }

      const correlationId = input.correlationId ?? getCorrelationId() ?? uuidv7();
      const occurredAt = input.occurredAt ?? new Date().toISOString();

      const results = await Promise.allSettled(
        subscribers.map(async (sub) => {
          const deliveryId = input.outboxEventId
            ? deterministicUuid(`${input.outboxEventId}:${sub.id}`)
            : uuidv7();

          const payload: Record<string, unknown> = {
            id: deliveryId,
            event: input.event,
            tenantId: input.tenantId,
            createdAt: occurredAt,
            data: input.data,
          };

          await enqueueWebhookDelivery({
            correlationId,
            tenantId: input.tenantId,
            ...(input.actorId !== undefined ? { actorId: input.actorId } : {}),
            enqueuedAt: occurredAt,
            deliveryId,
            subscriptionId: sub.id,
            event: input.event,
            payload,
          });
        }),
      );

      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      if (rejected.length > 0) {
        logger.error(
          {
            tenantId: input.tenantId,
            event: input.event,
            totalSubscribers: subscribers.length,
            failedCount: rejected.length,
          },
          "One or more webhook delivery jobs failed to enqueue",
        );

        if (input.throwOnFailure) {
          const firstReason = rejected[0]?.reason;
          throw firstReason instanceof Error
            ? firstReason
            : new Error(String(firstReason ?? "Webhook enqueue failed"));
        }
      } else {
        logger.debug(
          {
            tenantId: input.tenantId,
            event: input.event,
            subscriberCount: subscribers.length,
          },
          "Fanned out webhook delivery jobs",
        );
      }
    } catch (err) {
      logger.error(
        {
          err,
          tenantId: input.tenantId,
          event: input.event,
        },
        "Failed to dispatch webhook event",
      );
      if (input.throwOnFailure) {
        throw err;
      }
    }
  }
}

export const webhookDispatcherService = new WebhookDispatcherService();
