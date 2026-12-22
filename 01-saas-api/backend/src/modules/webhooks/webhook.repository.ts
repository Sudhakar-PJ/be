import { type PoolClient } from "pg";
import { withTenantTransaction } from "../../config/database";
import {
  buildKeysetPage,
  resolveKeysetParams,
  type KeysetOptions,
  type PaginatedResult,
} from "../../lib/pagination";
import {
  type WebhookSubscriptionResponse,
  type WebhookSubscriptionWithSecretResponse,
  type WebhookDeliveryResponse,
} from "./webhook.schema";

export interface WebhookSubscriptionRecord {
  id: string;
  tenant_id: string;
  created_by: string;
  url: string;
  secret: string;
  events: string[];
  is_active: boolean;
  consecutive_failures: number;
  created_at: Date;
  updated_at: Date;
}

export interface WebhookDeliveryRecord {
  id: string;
  tenant_id: string;
  subscription_id: string;
  event: string;
  payload: Record<string, unknown>;
  request_headers: Record<string, string>;
  response_status: number | null;
  response_body: string | null;
  error_message: string | null;
  duration_ms: number;
  attempt_number: number;
  delivered_at: Date;
}

export interface CreateWebhookSubscriptionRepoInput {
  id: string;
  createdBy: string;
  url: string;
  secret: string;
  events: string[];
}

export interface UpdateWebhookSubscriptionRepoInput {
  url?: string | undefined;
  events?: string[] | undefined;
  isActive?: boolean | undefined;
}

export interface RecordDeliveryRepoInput {
  id: string;
  subscriptionId: string;
  event: string;
  payload: Record<string, unknown>;
  requestHeaders: Record<string, string>;
  responseStatus?: number | null | undefined;
  responseBody?: string | null | undefined;
  errorMessage?: string | null | undefined;
  durationMs: number;
  attemptNumber: number;
}

/**
 * Transforms a raw snake_case record into a public DTO, excluding the signing secret.
 */
export function toWebhookSubscriptionResponse(
  row: WebhookSubscriptionRecord,
): WebhookSubscriptionResponse {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    createdBy: row.created_by,
    url: row.url,
    events: row.events,
    isActive: row.is_active,
    consecutiveFailures: row.consecutive_failures,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * Transforms a raw record into a response containing the signing secret.
 * Used exclusively upon initial creation or explicit secret rotation.
 */
export function toWebhookSubscriptionWithSecretResponse(
  row: WebhookSubscriptionRecord,
): WebhookSubscriptionWithSecretResponse {
  return {
    ...toWebhookSubscriptionResponse(row),
    secret: row.secret,
  };
}

/**
 * Transforms a delivery log record into a camelCase response DTO.
 */
export function toWebhookDeliveryResponse(row: WebhookDeliveryRecord): WebhookDeliveryResponse {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    subscriptionId: row.subscription_id,
    event: row.event,
    payload: row.payload,
    requestHeaders: row.request_headers,
    responseStatus: row.response_status,
    responseBody: row.response_body,
    errorMessage: row.error_message,
    durationMs: row.duration_ms,
    attemptNumber: row.attempt_number,
    deliveredAt: row.delivered_at.toISOString(),
  };
}

export class WebhookRepository {
  /**
   * Persists a new webhook subscription under the tenant workspace.
   */
  async create(
    tenantId: string,
    input: CreateWebhookSubscriptionRepoInput,
    client?: PoolClient,
  ): Promise<WebhookSubscriptionRecord> {
    const run = async (c: PoolClient): Promise<WebhookSubscriptionRecord> => {
      const sql = `
        INSERT INTO webhook_subscriptions (
          id,
          tenant_id,
          created_by,
          url,
          secret,
          events
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING
          id,
          tenant_id,
          created_by,
          url,
          secret,
          events,
          is_active,
          consecutive_failures,
          created_at,
          updated_at;
      `;

      const result = await c.query<WebhookSubscriptionRecord>(sql, [
        input.id,
        tenantId,
        input.createdBy,
        input.url,
        input.secret,
        input.events,
      ]);

      const row = result.rows[0];
      if (!row) {
        throw new Error("Failed to insert webhook subscription record");
      }
      return row;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Retrieves a single subscription by ID strictly within the tenant scope.
   */
  async findById(
    tenantId: string,
    id: string,
    client?: PoolClient,
  ): Promise<WebhookSubscriptionRecord | null> {
    const run = async (c: PoolClient): Promise<WebhookSubscriptionRecord | null> => {
      const sql = `
        SELECT
          id,
          tenant_id,
          created_by,
          url,
          secret,
          events,
          is_active,
          consecutive_failures,
          created_at,
          updated_at
        FROM webhook_subscriptions
        WHERE id = $1 AND tenant_id = $2
        LIMIT 1;
      `;

      const result = await c.query<WebhookSubscriptionRecord>(sql, [id, tenantId]);
      return result.rows[0] ?? null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Lists webhook subscriptions registered for a tenant using bounded keyset pagination.
   */
  async findAll(
    tenantId: string,
    options: KeysetOptions = {},
    client?: PoolClient,
  ): Promise<PaginatedResult<WebhookSubscriptionResponse>> {
    interface WebhookKeysetRow extends WebhookSubscriptionRecord {
      cursor_ts: string;
    }

    const { cursorPayload, limit, fetchLimit } = resolveKeysetParams(options);

    const run = async (c: PoolClient): Promise<PaginatedResult<WebhookSubscriptionResponse>> => {
      const conditions: string[] = ["tenant_id = $1"];
      const values: unknown[] = [tenantId];
      let paramIndex = 2;

      if (cursorPayload) {
        conditions.push(
          `(created_at, id) < ($${paramIndex++}::timestamptz, $${paramIndex++}::uuid)`,
        );
        values.push(cursorPayload.createdAt, cursorPayload.id);
      }

      values.push(fetchLimit);

      const sql = `
        SELECT
          id,
          tenant_id,
          created_by,
          url,
          secret,
          events,
          is_active,
          consecutive_failures,
          created_at,
          updated_at,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
        FROM webhook_subscriptions
        WHERE ${conditions.join(" AND ")}
        ORDER BY created_at DESC, id DESC
        LIMIT $${paramIndex};
      `;

      const result = await c.query<WebhookKeysetRow>(sql, values);
      return buildKeysetPage(result.rows, limit, toWebhookSubscriptionResponse);
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Finds all active subscriptions within a tenant that match a given event topic or '*'.
   */
  async findSubscribersForEvent(
    tenantId: string,
    event: string,
    client?: PoolClient,
  ): Promise<WebhookSubscriptionRecord[]> {
    const run = async (c: PoolClient): Promise<WebhookSubscriptionRecord[]> => {
      const sql = `
        SELECT
          id,
          tenant_id,
          created_by,
          url,
          secret,
          events,
          is_active,
          consecutive_failures,
          created_at,
          updated_at
        FROM webhook_subscriptions
        WHERE tenant_id = $1
          AND is_active = TRUE
          AND (events @> ARRAY[$2]::text[] OR '*' = ANY(events))
        ORDER BY created_at ASC;
      `;

      const result = await c.query<WebhookSubscriptionRecord>(sql, [tenantId, event]);
      return result.rows;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Dynamically updates subscription fields (url, events, isActive) strictly within tenant scope.
   */
  async update(
    tenantId: string,
    id: string,
    updates: UpdateWebhookSubscriptionRepoInput,
    client?: PoolClient,
  ): Promise<WebhookSubscriptionRecord | null> {
    const run = async (c: PoolClient): Promise<WebhookSubscriptionRecord | null> => {
      const setClauses: string[] = ["updated_at = CURRENT_TIMESTAMP"];
      const values: unknown[] = [id, tenantId];
      let paramIndex = 3;

      if (updates.url !== undefined) {
        setClauses.push(`url = $${paramIndex++}`);
        values.push(updates.url);
      }

      if (updates.events !== undefined) {
        setClauses.push(`events = $${paramIndex++}`);
        values.push(updates.events);
      }

      if (updates.isActive !== undefined) {
        setClauses.push(`is_active = $${paramIndex++}`);
        values.push(updates.isActive);

        // If explicitly re-enabling, reset consecutive failures counter
        if (updates.isActive === true) {
          setClauses.push("consecutive_failures = 0");
        }
      }

      const sql = `
        UPDATE webhook_subscriptions
        SET ${setClauses.join(", ")}
        WHERE id = $1 AND tenant_id = $2
        RETURNING
          id,
          tenant_id,
          created_by,
          url,
          secret,
          events,
          is_active,
          consecutive_failures,
          created_at,
          updated_at;
      `;

      const result = await c.query<WebhookSubscriptionRecord>(sql, values);
      return result.rows[0] ?? null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Rotates the HMAC signing secret for a subscription strictly within tenant scope.
   */
  async rotateSecret(
    tenantId: string,
    id: string,
    newSecret: string,
    client?: PoolClient,
  ): Promise<WebhookSubscriptionRecord | null> {
    const run = async (c: PoolClient): Promise<WebhookSubscriptionRecord | null> => {
      const sql = `
        UPDATE webhook_subscriptions
        SET
          secret = $3,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND tenant_id = $2
        RETURNING
          id,
          tenant_id,
          created_by,
          url,
          secret,
          events,
          is_active,
          consecutive_failures,
          created_at,
          updated_at;
      `;

      const result = await c.query<WebhookSubscriptionRecord>(sql, [id, tenantId, newSecret]);
      return result.rows[0] ?? null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Permanently deletes a webhook subscription strictly within tenant scope. Returns the
   * deleted subscription's URL, or null when there was none.
   */
  async delete(tenantId: string, id: string, client?: PoolClient): Promise<{ url: string } | null> {
    const run = async (c: PoolClient): Promise<{ url: string } | null> => {
      const sql = `DELETE FROM webhook_subscriptions WHERE id = $1 AND tenant_id = $2 RETURNING url;`;
      const result = await c.query<{ url: string }>(sql, [id, tenantId]);
      return result.rows[0] ?? null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Records a webhook delivery attempt in the audit history.
   */
  async recordDelivery(
    tenantId: string,
    input: RecordDeliveryRepoInput,
    client?: PoolClient,
  ): Promise<WebhookDeliveryRecord> {
    const run = async (c: PoolClient): Promise<WebhookDeliveryRecord> => {
      const sql = `
        INSERT INTO webhook_deliveries (
          id,
          tenant_id,
          subscription_id,
          event,
          payload,
          request_headers,
          response_status,
          response_body,
          error_message,
          duration_ms,
          attempt_number
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING
          id,
          tenant_id,
          subscription_id,
          event,
          payload,
          request_headers,
          response_status,
          response_body,
          error_message,
          duration_ms,
          attempt_number,
          delivered_at;
      `;

      const result = await c.query<WebhookDeliveryRecord>(sql, [
        input.id,
        tenantId,
        input.subscriptionId,
        input.event,
        JSON.stringify(input.payload),
        JSON.stringify(input.requestHeaders),
        input.responseStatus ?? null,
        input.responseBody ?? null,
        input.errorMessage ?? null,
        input.durationMs,
        input.attemptNumber,
      ]);

      const row = result.rows[0];
      if (!row) {
        throw new Error("Failed to insert webhook delivery audit record");
      }
      return row;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Lists delivery audit logs for a specific subscription using bounded keyset pagination.
   */
  async listDeliveries(
    tenantId: string,
    subscriptionId: string,
    options: KeysetOptions = {},
    client?: PoolClient,
  ): Promise<PaginatedResult<WebhookDeliveryResponse>> {
    interface DeliveryKeysetRow extends WebhookDeliveryRecord {
      cursor_ts: string;
    }

    const { cursorPayload, limit, fetchLimit } = resolveKeysetParams(options);

    const run = async (c: PoolClient): Promise<PaginatedResult<WebhookDeliveryResponse>> => {
      const conditions: string[] = ["subscription_id = $1", "tenant_id = $2"];
      const values: unknown[] = [subscriptionId, tenantId];
      let paramIndex = 3;

      if (cursorPayload) {
        conditions.push(
          `(delivered_at, id) < ($${paramIndex++}::timestamptz, $${paramIndex++}::uuid)`,
        );
        values.push(cursorPayload.createdAt, cursorPayload.id);
      }

      values.push(fetchLimit);

      const sql = `
        SELECT
          id,
          tenant_id,
          subscription_id,
          event,
          payload,
          request_headers,
          response_status,
          response_body,
          error_message,
          duration_ms,
          attempt_number,
          delivered_at,
          to_char(delivered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
        FROM webhook_deliveries
        WHERE ${conditions.join(" AND ")}
        ORDER BY delivered_at DESC, id DESC
        LIMIT $${paramIndex};
      `;

      const result = await c.query<DeliveryKeysetRow>(sql, values);
      return buildKeysetPage(result.rows, limit, toWebhookDeliveryResponse);
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Resets consecutive_failures to 0 after a successful delivery strictly within tenant scope.
   */
  async recordDeliverySuccess(
    tenantId: string,
    subscriptionId: string,
    client?: PoolClient,
  ): Promise<void> {
    const run = async (c: PoolClient): Promise<void> => {
      const sql = `
        UPDATE webhook_subscriptions
        SET
          consecutive_failures = 0,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND tenant_id = $2
          AND consecutive_failures > 0;
      `;
      await c.query(sql, [subscriptionId, tenantId]);
    };
    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Atomically increments consecutive_failures and trips the circuit breaker
   * strictly within tenant scope.
   */
  async recordDeliveryFailure(
    tenantId: string,
    subscriptionId: string,
    maxFailuresThreshold: number,
    client?: PoolClient,
  ): Promise<WebhookSubscriptionRecord | null> {
    const run = async (c: PoolClient): Promise<WebhookSubscriptionRecord | null> => {
      const sql = `
        UPDATE webhook_subscriptions
        SET
          consecutive_failures = consecutive_failures + 1,
          is_active = CASE
            WHEN consecutive_failures + 1 >= $3 THEN FALSE
            ELSE is_active
          END,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND tenant_id = $2
        RETURNING
          id,
          tenant_id,
          created_by,
          url,
          secret,
          events,
          is_active,
          consecutive_failures,
          created_at,
          updated_at;
      `;
      const result = await c.query<WebhookSubscriptionRecord>(sql, [
        subscriptionId,
        tenantId,
        maxFailuresThreshold,
      ]);
      return result.rows[0] ?? null;
    };
    return client ? run(client) : withTenantTransaction(tenantId, run);
  }
}

export const webhookRepository = new WebhookRepository();
