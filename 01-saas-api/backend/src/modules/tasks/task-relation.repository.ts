import { type PoolClient } from "pg";
import { withTenantTransaction } from "../../config/database";
import { type RelationType, type TaskRelationResponse } from "./task-relation.schema";

export interface TaskRelationRecord {
  id: string;
  tenant_id: string;
  source_task_id: string;
  target_task_id: string;
  relation_type: RelationType;
  created_by: string | null;
  created_at: Date;
}

export function toTaskRelationResponse(row: TaskRelationRecord): TaskRelationResponse {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    sourceTaskId: row.source_task_id,
    targetTaskId: row.target_task_id,
    relationType: row.relation_type,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

export class TaskRelationRepository {
  /**
   * Acquires a transaction-scoped advisory lock per tenant for relation mutations
   * to prevent concurrent read-check-insert DAG cycles.
   */
  async acquireRelationWriteLock(tenantId: string, client: PoolClient): Promise<void> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('task_relations:' || $1::text));`, [
      tenantId,
    ]);
  }

  /**
   * Checks whether adding a directed edge `blockerId -> blockedId` would create a cycle
   * (i.e. `blockerId` is already reachable from `blockedId` along BLOCKS / BLOCKED_BY edges).
   */
  async wouldCreateBlockerCycle(
    tenantId: string,
    blockerId: string,
    blockedId: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const run = async (c: PoolClient): Promise<boolean> => {
      const sql = `
        WITH RECURSIVE blocking_edges AS (
          SELECT source_task_id AS blocker_id, target_task_id AS blocked_id
          FROM task_relations
          WHERE tenant_id = $1 AND relation_type = 'BLOCKS'
          UNION ALL
          SELECT target_task_id AS blocker_id, source_task_id AS blocked_id
          FROM task_relations
          WHERE tenant_id = $1 AND relation_type = 'BLOCKED_BY'
        ),
        reachable AS (
          SELECT $2::uuid AS node_id, 0 AS depth
          UNION ALL
          SELECT e.blocked_id, r.depth + 1
          FROM blocking_edges e
          INNER JOIN reachable r ON e.blocker_id = r.node_id
          WHERE r.depth < 50
        )
        SELECT EXISTS (
          SELECT 1 FROM reachable WHERE node_id = $3
        ) AS has_cycle;
      `;
      const result = await c.query<{ has_cycle: boolean }>(sql, [tenantId, blockedId, blockerId]);
      return result.rows[0]?.has_cycle ?? false;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  async create(
    tenantId: string,
    input: {
      id: string;
      sourceTaskId: string;
      targetTaskId: string;
      relationType: RelationType;
      createdBy: string;
    },
    client?: PoolClient,
  ): Promise<TaskRelationRecord> {
    const run = async (c: PoolClient): Promise<TaskRelationRecord> => {
      const sql = `
        INSERT INTO task_relations (
          id, tenant_id, source_task_id, target_task_id, relation_type, created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, tenant_id, source_task_id, target_task_id, relation_type, created_by, created_at;
      `;
      const result = await c.query<TaskRelationRecord>(sql, [
        input.id,
        tenantId,
        input.sourceTaskId,
        input.targetTaskId,
        input.relationType,
        input.createdBy,
      ]);

      const row = result.rows[0];
      if (!row) {
        throw new Error("Failed to insert task relation");
      }
      return row;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  async listForTask(
    tenantId: string,
    taskId: string,
    client?: PoolClient,
  ): Promise<TaskRelationRecord[]> {
    const run = async (c: PoolClient): Promise<TaskRelationRecord[]> => {
      const sql = `
        SELECT id, tenant_id, source_task_id, target_task_id, relation_type, created_by, created_at
        FROM task_relations
        WHERE tenant_id = $1 AND (source_task_id = $2 OR target_task_id = $2)
        ORDER BY created_at ASC, id ASC;
      `;
      const result = await c.query<TaskRelationRecord>(sql, [tenantId, taskId]);
      return result.rows;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  async delete(
    tenantId: string,
    taskId: string,
    relationId: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const run = async (c: PoolClient): Promise<boolean> => {
      const sql = `
        DELETE FROM task_relations
        WHERE tenant_id = $1 AND id = $2 AND (source_task_id = $3 OR target_task_id = $3);
      `;
      const result = await c.query(sql, [tenantId, relationId, taskId]);
      return (result.rowCount ?? 0) > 0;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }
}

export const taskRelationRepository = new TaskRelationRepository();
