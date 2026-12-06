import dns from "dns/promises";
import net from "net";
import { UnrecoverableError } from "bullmq";
import {
  Agent,
  fetch as undiciFetch,
  type Dispatcher,
  type Response as UndiciResponse,
} from "undici";
import { uuidv7 } from "uuidv7";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { type WebhookDeliveryPayload } from "../jobs/contracts";
import { signWebhookPayload } from "../lib/webhook-signature";
import { webhookRepository, WebhookRepository } from "../modules/webhooks/webhook.repository";
import { decryptSecret, encryptSecret } from "../lib/envelope-encryption";

const DELIVERY_TIMEOUT_MS = 5000;
const MAX_RESPONSE_BODY_BYTES = 2048;
export const DEFAULT_CIRCUIT_BREAKER_THRESHOLD = 10;

/**
 * Non-public address ranges (SSRF defense). net.BlockList canonicalizes addresses, so
 * expanded IPv6 ("0:0:0:0:0:0:0:1") and IPv4-mapped IPv6 in any notation
 * ("::ffff:127.0.0.1", "::ffff:7f00:1") are matched against these rules too.
 */
const NON_PUBLIC_RANGES: ReadonlyArray<[string, number, "ipv4" | "ipv6"]> = [
  ["0.0.0.0", 8, "ipv4"], // "this network"
  ["10.0.0.0", 8, "ipv4"], // RFC 1918 private
  ["100.64.0.0", 10, "ipv4"], // CGNAT (also some cloud internal services)
  ["127.0.0.0", 8, "ipv4"], // loopback
  ["169.254.0.0", 16, "ipv4"], // link-local, cloud metadata, ECS credentials
  ["172.16.0.0", 12, "ipv4"], // RFC 1918 private
  ["192.0.0.0", 24, "ipv4"], // IETF protocol assignments
  ["192.0.2.0", 24, "ipv4"], // TEST-NET-1
  ["192.168.0.0", 16, "ipv4"], // RFC 1918 private
  ["198.18.0.0", 15, "ipv4"], // benchmarking
  ["198.51.100.0", 24, "ipv4"], // TEST-NET-2
  ["203.0.113.0", 24, "ipv4"], // TEST-NET-3
  ["224.0.0.0", 4, "ipv4"], // multicast
  ["240.0.0.0", 4, "ipv4"], // reserved + broadcast
  ["::", 128, "ipv6"], // unspecified
  ["::1", 128, "ipv6"], // loopback
  ["::", 96, "ipv6"], // IPv4-compatible (deprecated; can embed private IPv4)
  ["64:ff9b::", 96, "ipv6"], // NAT64 (embeds IPv4)
  ["64:ff9b:1::", 48, "ipv6"], // local-use NAT64
  ["100::", 64, "ipv6"], // discard-only
  ["2001::", 32, "ipv6"], // Teredo (embeds IPv4)
  ["2001:db8::", 32, "ipv6"], // documentation
  ["2002::", 16, "ipv6"], // 6to4 (embeds IPv4)
  ["fc00::", 7, "ipv6"], // unique local (incl. AWS fd00:ec2::254 metadata)
  ["fe80::", 10, "ipv6"], // link-local
  ["fec0::", 10, "ipv6"], // site-local (deprecated)
  ["ff00::", 8, "ipv6"], // multicast
];

const nonPublicBlockList = (() => {
  const list = new net.BlockList();
  for (const [network, prefix, family] of NON_PUBLIC_RANGES) {
    list.addSubnet(network, prefix, family);
  }
  return list;
})();

/** Removes the brackets WHATWG URL keeps around IPv6 hostnames ("[::1]" -> "::1"). */
export function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to a private, loopback,
 * link-local, reserved, or cloud metadata range (SSRF defense).
 * Anything that is not a valid IP address is treated as non-public (fail closed).
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const address = stripIpv6Brackets(ip.trim());
  const family = net.isIP(address);
  if (family === 4) return nonPublicBlockList.check(address, "ipv4");
  if (family === 6) return nonPublicBlockList.check(address, "ipv6");
  return true;
}

/**
 * Rejects a webhook URL whose host is a literal non-public IP address.
 *
 * This must be checked explicitly before connecting: when the host is already an IP,
 * Node's net/tls connect skips the custom `lookup` in createSsrfSafeAgent entirely,
 * so that DNS-time check never sees literal IPs. Hostnames are still vetted (and
 * pinned) by the agent's lookup at connect time.
 */
export function assertWebhookHostAllowed(
  rawUrl: string,
  allowPrivate = env.ALLOW_PRIVATE_WEBHOOK_URLS,
): void {
  if (allowPrivate) return;
  const host = stripIpv6Brackets(new URL(rawUrl).hostname);
  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    throw new UnrecoverableError(`SSRF protection blocked delivery to private IP: ${host}`);
  }
}

/**
 * Creates an undici Agent whose custom `lookup` resolves DNS once, validates
 * every returned IP against private/reserved ranges, and pins the validated IP
 * directly into the socket connection (eliminating DNS-rebinding TOCTOU windows).
 */
export function createSsrfSafeAgent(allowPrivate = env.ALLOW_PRIVATE_WEBHOOK_URLS): Agent {
  return new Agent({
    connect: {
      lookup: (hostname, options, callback) => {
        // Node >= 20 connects with autoSelectFamily ("happy eyeballs") by default and then
        // calls lookup with { all: true }, expecting an ARRAY of { address, family }.
        // Answering with the single-address form makes net iterate the address string and
        // fail with ERR_INVALID_IP_ADDRESS for every hostname URL, so honour `all`.
        const wantAll = (options as { all?: boolean } | undefined)?.all === true;
        const succeed = (records: { address: string; family: number }[]): void => {
          if (wantAll) {
            (callback as unknown as (err: null, addresses: typeof records) => void)(null, records);
          } else {
            callback(null, records[0]!.address, records[0]!.family);
          }
        };

        if (net.isIP(hostname)) {
          if (!allowPrivate && isPrivateOrReservedIp(hostname)) {
            callback(
              new UnrecoverableError(`SSRF protection blocked delivery to private IP: ${hostname}`),
              "",
              4,
            );
            return;
          }
          succeed([{ address: hostname, family: net.isIPv6(hostname) ? 6 : 4 }]);
          return;
        }

        dns
          .lookup(hostname, { all: true })
          .then((records) => {
            if (records.length === 0) {
              callback(new Error(`DNS resolution returned no records for ${hostname}`), "", 4);
              return;
            }

            for (const record of records) {
              if (!allowPrivate && isPrivateOrReservedIp(record.address)) {
                callback(
                  new UnrecoverableError(
                    `SSRF protection blocked delivery: ${hostname} resolved to private IP ${record.address}`,
                  ),
                  "",
                  4,
                );
                return;
              }
            }

            // Every record was validated above, so handing all of them to happy eyeballs
            // keeps the SSRF pin: the socket can only connect to an address we checked.
            succeed(records);
          })
          .catch((err: unknown) => {
            callback(err instanceof Error ? err : new Error(String(err)), "", 4);
          });
      },
    },
  });
}

/**
 * Reads at most `maxBytes` from a fetch Response stream so oversized
 * responses cannot exhaust worker memory.
 */
async function readTruncatedResponseBody(
  response: UndiciResponse,
  maxBytes = MAX_RESPONSE_BODY_BYTES,
): Promise<string | null> {
  if (!response.body) {
    return null;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let collected = "";
  let totalBytes = 0;

  try {
    while (totalBytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) {
        break;
      }

      const remaining = maxBytes - totalBytes;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      collected += decoder.decode(slice, { stream: true });
      totalBytes += slice.byteLength;

      if (value.byteLength >= remaining) {
        collected += "...[truncated]";
        await reader.cancel();
        break;
      }
    }
    collected += decoder.decode();
    return collected.length > 0 ? collected : null;
  } catch {
    return collected.length > 0 ? collected : null;
  }
}

/**
 * Determines whether an HTTP status code represents a transient failure
 * worth retrying with exponential backoff.
 */
function isRetryableHttpStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

export class WebhookDeliveryService {
  constructor(
    private readonly repo: WebhookRepository = webhookRepository,
    private readonly circuitBreakerThreshold: number = DEFAULT_CIRCUIT_BREAKER_THRESHOLD,
    private readonly dispatcher: Dispatcher = createSsrfSafeAgent(),
  ) {}

  /**
   * Executes a single outbound webhook delivery attempt:
   * 1. Fetches fresh subscription state (honors mid-retry deletions, pauses, or secret rotations).
   * 2. Runs DNS-rebinding SSRF checks in production.
   * 3. Signs the exact raw JSON body with HMAC-SHA256 (`t=...,v1=...`).
   * 4. Sends HTTP POST with 5s timeout and `redirect: "manual"`.
   * 5. Records attempt in `webhook_deliveries` and updates circuit breaker state.
   */
  async deliver(
    jobPayload: WebhookDeliveryPayload,
    attemptNumber: number,
    maxAttempts: number,
  ): Promise<void> {
    const subscription = await this.repo.findById(jobPayload.tenantId, jobPayload.subscriptionId);

    if (!subscription) {
      logger.warn(
        {
          deliveryId: jobPayload.deliveryId,
          subscriptionId: jobPayload.subscriptionId,
        },
        "Skipping webhook delivery: subscription no longer exists",
      );
      return;
    }

    if (!subscription.is_active) {
      logger.warn(
        {
          deliveryId: jobPayload.deliveryId,
          subscriptionId: jobPayload.subscriptionId,
        },
        "Skipping webhook delivery: subscription is inactive (paused or circuit-broken)",
      );
      return;
    }

    const rawBody = JSON.stringify(jobPayload.payload);
    const secretAad = `${subscription.tenant_id}:${subscription.id}`;
    const isLegacyPlaintextSecret = !subscription.secret.startsWith("v1:");

    const requestHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "SaaS-API-Webhooks/1.0",
      "X-Webhook-Event": jobPayload.event,
      "X-Webhook-Delivery": jobPayload.deliveryId,
    };

    const startTime = performance.now();
    let responseStatus: number | null = null;
    let responseBody: string | null = null;
    let errorMessage: string | null = null;
    let isPermanentFailure = false;

    try {
      // Literal-IP hosts bypass the agent's DNS-time check (see assertWebhookHostAllowed),
      // and rows created before stricter validation may still hold one: block here.
      assertWebhookHostAllowed(subscription.url);

      // A secret that cannot be decrypted (rotated master key, corrupted row) used to
      // throw before anything was recorded: BullMQ retried blindly and the tenant saw
      // no delivery at all. Now it is a recorded, permanent (non-retryable) failure.
      let signingSecret: string;
      try {
        signingSecret = isLegacyPlaintextSecret
          ? subscription.secret
          : decryptSecret(subscription.secret, secretAad);
      } catch {
        throw new UnrecoverableError(
          "Webhook signing secret could not be decrypted; rotate the subscription secret",
        );
      }
      requestHeaders["X-Webhook-Signature"] = signWebhookPayload(rawBody, signingSecret).header;

      // Legacy rows created before envelope encryption: upgrade in place, best-effort.
      if (isLegacyPlaintextSecret) {
        this.repo
          .rotateSecret(
            subscription.tenant_id,
            subscription.id,
            encryptSecret(subscription.secret, secretAad),
          )
          .catch((err: unknown) =>
            logger.warn(
              { err, subscriptionId: subscription.id },
              "Legacy webhook secret upgrade failed",
            ),
          );
      }

      const response = await undiciFetch(subscription.url, {
        method: "POST",
        headers: requestHeaders,
        body: rawBody,
        redirect: "manual", // Prevent 302 redirect SSRF bypasses
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
        dispatcher: this.dispatcher,
      });

      responseStatus = response.status;
      responseBody = await readTruncatedResponseBody(response);

      if (response.ok) {
        const durationMs = Math.round(performance.now() - startTime);

        await this.repo.recordDelivery(jobPayload.tenantId, {
          id: uuidv7(),
          subscriptionId: subscription.id,
          event: jobPayload.event,
          payload: jobPayload.payload,
          requestHeaders,
          responseStatus,
          responseBody,
          errorMessage: null,
          durationMs,
          attemptNumber,
        });

        await this.repo.recordDeliverySuccess(jobPayload.tenantId, subscription.id);

        logger.info(
          {
            deliveryId: jobPayload.deliveryId,
            subscriptionId: subscription.id,
            status: responseStatus,
            durationMs,
            attemptNumber,
          },
          "Webhook delivered successfully",
        );
        return;
      }

      if (responseStatus >= 300 && responseStatus < 400) {
        errorMessage = `Webhook endpoint returned redirect status ${responseStatus} (redirects are disallowed)`;
        isPermanentFailure = true;
      } else if (!isRetryableHttpStatus(responseStatus)) {
        errorMessage = `Webhook endpoint rejected payload with non-retryable HTTP ${responseStatus}`;
        isPermanentFailure = true;
      } else {
        errorMessage = `Webhook endpoint failed with HTTP ${responseStatus}`;
      }
    } catch (err) {
      if (err instanceof UnrecoverableError) {
        isPermanentFailure = true;
        errorMessage = err.message;
      } else if (err instanceof Error) {
        errorMessage =
          err.name === "TimeoutError"
            ? `Webhook delivery timed out after ${DELIVERY_TIMEOUT_MS}ms`
            : err.message;
      } else {
        errorMessage = "Unknown network error during webhook delivery";
      }
    }

    // Failure path: record attempt audit log
    const durationMs = Math.round(performance.now() - startTime);

    await this.repo.recordDelivery(jobPayload.tenantId, {
      id: uuidv7(),
      subscriptionId: subscription.id,
      event: jobPayload.event,
      payload: jobPayload.payload,
      requestHeaders,
      responseStatus,
      responseBody,
      errorMessage,
      durationMs,
      attemptNumber,
    });

    const isFinalAttempt = attemptNumber >= maxAttempts;

    // Increment circuit breaker only once per exhausted event delivery (or permanent failure)
    if (isPermanentFailure || isFinalAttempt) {
      const updated = await this.repo.recordDeliveryFailure(
        jobPayload.tenantId,
        subscription.id,
        this.circuitBreakerThreshold,
      );

      if (updated && !updated.is_active) {
        logger.error(
          {
            subscriptionId: subscription.id,
            tenantId: jobPayload.tenantId,
            consecutiveFailures: updated.consecutive_failures,
            threshold: this.circuitBreakerThreshold,
          },
          "Circuit breaker TRIPPED: webhook subscription automatically deactivated",
        );
      }
    }

    if (isPermanentFailure) {
      throw new UnrecoverableError(errorMessage ?? "Permanent webhook failure");
    }

    throw new Error(errorMessage ?? "Webhook delivery failed");
  }
}

export const webhookDeliveryService = new WebhookDeliveryService();
