import { uuidv7 } from "uuidv7";
import { withTenantTransaction } from "../../config/database";
import { logger } from "../../config/logger";
import { ForbiddenError, NotFoundError } from "../../lib/apiError";
import { generatePat } from "../../lib/pat";
import { TenantRole } from "../../types/express";
import {
  type CreatePatInput,
  type PatCreatedResponse,
  type PatSummaryResponse,
} from "./pat.schema";
import { PatRepository, patRepository, toPatSummaryResponse } from "./pat.repository";
import { patsCreatedTotal } from "../../metrics/business.metrics";
import { type KeysetOptions, type PaginatedResult } from "../../lib/pagination";
import { invalidateCache, patCacheKey } from "../../lib/cache";
import { auditService } from "../audit/audit.service";
import { outboxRelayService } from "../../services/outbox-relay.service";

export class PatService {
  constructor(private readonly patRepo: PatRepository = patRepository) {}

  /**
   * Mints a new Personal Access Token for the user within the tenant workspace.
   * Exposes the plaintext token exactly once upon creation.
   */
  async createPat(
    tenantId: string,
    userId: string,
    input: CreatePatInput,
    tenantRole: TenantRole,
  ): Promise<PatCreatedResponse> {
    // 1. Generate CSPRNG token, SHA-256 hash, and safe preview
    const { rawToken, tokenHash, tokenPreview } = generatePat();

    // 2. Generate UUID v7 identifier for the record
    const patId = uuidv7();

    // 3. Persist token hash and metadata under RLS transaction
    const record = await withTenantTransaction(tenantId, async (client) => {
      if (tenantRole === "MEMBER" || tenantRole === "VIEWER") {
        const policy = await client.query<{ members_can_create_tokens: boolean }>(
          `SELECT members_can_create_tokens FROM tenants WHERE id = $1;`,
          [tenantId],
        );
        if (policy.rows[0]?.members_can_create_tokens === false) {
          throw new ForbiddenError(
            "Owners of this workspace have limited access tokens to admins and owners.",
            "MEMBER_TOKENS_DISABLED",
          );
        }
      }
      const created = await this.patRepo.create(
        tenantId,
        {
          id: patId,
          userId,
          name: input.name,
          tokenHash,
          tokenPreview,
          scopes: input.scopes,
          expiresAt: input.expiresAt,
        },
        client,
      );
      // Preview (non-secret prefix) only; never the token or its hash.
      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: userId,
        action: "pat.created",
        resourceType: "pat",
        resourceId: patId,
        payload: {
          name: input.name,
          scopes: input.scopes,
          tokenPreview,
          expiresAt: input.expiresAt ?? null,
        },
      });
      return created;
    });
    outboxRelayService.kick();

    logger.info(
      { patId, tenantId, userId, tokenPreview, scopes: input.scopes },
      "Personal Access Token minted successfully",
    );

    patsCreatedTotal.inc();

    // 4. Return one-time response containing rawToken
    return {
      ...toPatSummaryResponse(record),
      rawToken,
    };
  }

  /**
   * Lists tokens within the tenant workspace.
   * OWNER and ADMIN can see all workspace tokens; standard members see only their own.
   */
  async listPats(
    tenantId: string,
    userId: string,
    userRole: TenantRole,
    options: KeysetOptions = {},
  ): Promise<PaginatedResult<PatSummaryResponse>> {
    const isElevated = userRole === "OWNER" || userRole === "ADMIN";
    const filterUserId = isElevated ? undefined : userId;

    return this.patRepo.findAll(tenantId, filterUserId, options);
  }

  /**
   * Retrieves metadata for a specific token by ID.
   */
  async getPatById(
    tenantId: string,
    userId: string,
    userRole: TenantRole,
    patId: string,
  ): Promise<PatSummaryResponse> {
    const record = await this.patRepo.findById(tenantId, patId);
    if (!record) {
      throw new NotFoundError(
        `Personal Access Token with ID '${patId}' was not found in this workspace`,
        "PAT_NOT_FOUND",
      );
    }

    const isElevated = userRole === "OWNER" || userRole === "ADMIN";
    if (!isElevated && record.user_id !== userId) {
      throw new ForbiddenError(
        "You are not authorized to view this token",
        "INSUFFICIENT_PERMISSIONS",
      );
    }

    return toPatSummaryResponse(record);
  }

  /**
   * Revokes a token.
   * Can be performed by the token owner or an OWNER/ADMIN of the tenant.
   */
  async revokePat(
    tenantId: string,
    userId: string,
    userRole: TenantRole,
    patId: string,
  ): Promise<void> {
    const record = await this.patRepo.findById(tenantId, patId);
    if (!record) {
      throw new NotFoundError(
        `Personal Access Token with ID '${patId}' was not found in this workspace`,
        "PAT_NOT_FOUND",
      );
    }

    // If already revoked, operation is an idempotent no-op
    if (record.revoked_at) {
      return;
    }

    const isElevated = userRole === "OWNER" || userRole === "ADMIN";
    if (!isElevated && record.user_id !== userId) {
      throw new ForbiddenError(
        "You are not authorized to revoke this token",
        "INSUFFICIENT_PERMISSIONS",
      );
    }

    await withTenantTransaction(tenantId, async (client) => {
      const revoked = await this.patRepo.revoke(tenantId, patId, client);
      if (revoked) {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId: userId,
          action: "pat.revoked",
          resourceType: "pat",
          resourceId: patId,
          payload: {
            ownerId: record.user_id,
            tokenPreview: record.token_preview,
            tokenName: record.name,
          },
        });
      }
    });
    outboxRelayService.kick();
    await invalidateCache(patCacheKey(record.token_hash));

    logger.info(
      { patId, tenantId, revokedBy: userId, ownerId: record.user_id },
      "Personal Access Token revoked",
    );
  }
}

export const patService = new PatService();
