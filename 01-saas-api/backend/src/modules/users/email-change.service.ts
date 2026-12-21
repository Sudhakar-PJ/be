import { uuidv7 } from "uuidv7";
import { setSystemTenantContext, withTransaction } from "../../config/database";
import { BadRequestError, ConflictError, NotFoundError } from "../../lib/apiError";
import { invalidateCache, patCacheKey } from "../../lib/cache";
import { getCorrelationId } from "../../lib/context";
import { generateOpaqueToken, hashToken } from "../../lib/crypto";
import { authTokenAad, encryptSecret } from "../../lib/envelope-encryption";
import { revokeAllAccessTokensForUser } from "../../lib/revocation";
import { outboxRelayService } from "../../services/outbox-relay.service";
import { listUserPatHashesInCurrentTenant } from "../../services/user-access.service";
import { authTokenRepository } from "../auth/auth-token.repository";
import { EMAIL_CHANGE_TOKEN_TTL_MS } from "../auth/token-lifetimes";
import { outboxRepository } from "../outbox/outbox.repository";
import { securityEventService } from "../security-events/security-event.service";
import { userRepository } from "./user.repository";

/**
 * Changing the sign-in email, in two steps so a typo or a borrowed session can't take the
 * account somewhere else:
 *  1. request (signed in, password re-entered): a link goes to the NEW address, a notice to
 *     the current one. Nothing changes yet; a new request cancels the previous link.
 *  2. confirm (the link's token, from any browser): the address changes if it's still free,
 *     and the old address hears about it.
 */
export class EmailChangeService {
  async request(userId: string, newEmail: string): Promise<{ pendingEmail: string }> {
    const user = await userRepository.findById(userId);
    if (!user) throw new NotFoundError("User not found", "USER_NOT_FOUND");
    if (user.email.toLowerCase() === newEmail.toLowerCase()) {
      throw new BadRequestError("That's already your email address", "EMAIL_UNCHANGED");
    }
    if (await userRepository.findByEmail(newEmail)) {
      throw new ConflictError("Another account uses that email address", "EMAIL_ALREADY_IN_USE");
    }

    const { rawToken, tokenHash } = generateOpaqueToken();
    const correlationId = getCorrelationId() ?? userId;
    const meta = { correlationId, actorId: userId, enqueuedAt: new Date().toISOString() };

    await withTransaction(async (client) => {
      await authTokenRepository.invalidateActiveForUser(userId, "EMAIL_CHANGE", client);
      await authTokenRepository.create(
        {
          id: uuidv7(),
          userId,
          tokenHash,
          type: "EMAIL_CHANGE",
          expiresAt: new Date(Date.now() + EMAIL_CHANGE_TOKEN_TTL_MS),
          newEmail,
        },
        client,
      );
      await outboxRepository.insert(
        {
          eventType: "job.email_change_confirm",
          payload: {
            ...meta,
            userId,
            email: newEmail,
            name: user.full_name,
            tokenEnvelope: encryptSecret(rawToken, authTokenAad(userId)),
          },
        },
        client,
      );
      await outboxRepository.insert(
        {
          eventType: "job.email_change_notice",
          payload: { ...meta, userId, email: user.email, name: user.full_name, stage: "requested" },
        },
        client,
      );
      await securityEventService.recordInTransaction(client, {
        userId,
        eventType: "auth.email_change_requested",
      });
    });
    outboxRelayService.kick();
    return { pendingEmail: newEmail };
  }

  async confirm(rawToken: string): Promise<void> {
    const result = await withTransaction(async (client) => {
      const consumed = await authTokenRepository.consumeToken(
        hashToken(rawToken),
        "EMAIL_CHANGE",
        client,
      );
      if (!consumed || !consumed.new_email) {
        throw new BadRequestError(
          "This link is invalid or has expired. Ask for a new one from your account settings.",
          "INVALID_EMAIL_CHANGE_TOKEN",
        );
      }
      const userId = consumed.user_id;
      const user = await userRepository.findById(userId, client);
      if (!user) throw new NotFoundError("User not found", "USER_NOT_FOUND");

      // Someone may have signed up with it since the link went out; the unique index on
      // LOWER(email) is the final word (mapped to 409 by the error handler too).
      const taken = await userRepository.findByEmail(consumed.new_email, client);
      if (taken && taken.id !== userId) {
        throw new ConflictError(
          "Another account uses that email address now",
          "EMAIL_ALREADY_IN_USE",
        );
      }

      // Following the link proved they own the new address.
      await client.query(
        `UPDATE users SET email = $2, is_verified = TRUE, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND deleted_at IS NULL;`,
        [userId, consumed.new_email],
      );
      await outboxRepository.insert(
        {
          eventType: "job.email_change_notice",
          payload: {
            correlationId: getCorrelationId() ?? userId,
            actorId: userId,
            enqueuedAt: new Date().toISOString(),
            userId,
            email: user.email,
            name: user.full_name,
            stage: "completed",
          },
        },
        client,
      );
      await securityEventService.recordInTransaction(client, {
        userId,
        eventType: "auth.email_changed",
      });

      // Cached token lookups carry the old address (the SSO domain policy reads it).
      const tenants = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM tenant_members WHERE user_id = $1;`,
        [userId],
      );
      const patHashes: string[] = [];
      for (const { tenant_id } of tenants.rows) {
        await setSystemTenantContext(client, tenant_id);
        patHashes.push(...(await listUserPatHashesInCurrentTenant(client, tenant_id, userId)));
      }
      return { userId, patHashes };
    });

    outboxRelayService.kick();
    // Access tokens carry the email as a claim: retire them, so every device refreshes into
    // one with the new address. Sessions stay signed in.
    await revokeAllAccessTokensForUser(result.userId);
    await Promise.all(result.patHashes.map((hash) => invalidateCache(patCacheKey(hash))));
  }
}

export const emailChangeService = new EmailChangeService();
