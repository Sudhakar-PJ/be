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
  other_id?: string;
  other_number?: number;
  other_title?: string;
  other_status?: string;
  other_project_id?: string;
  other_project_key?: string;
}

export function toTaskRelationResponse(row: TaskRelationRecord): TaskRelationResponse {
  const other =
    row.other_id !== undefined
      ? {
          otherTask: {
            id: row.other_id,
            number: row.other_number!,
            title: row.other_title!,
            status: row.other_status!,
            projectId: row.other_project_id!,
            projectKey: row.other_project_key!,
          },
        }
      : {};
  return {
    ...other,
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
        -- Full reachability over node ids. UNION (not UNION ALL) visits each node
        -- once, so it terminates without a depth cap; the old cap of 50 let a cycle be
        -- closed through a blocker chain longer than 50.
        reachable AS (
          SELECT $2::uuid AS node_id
          UNION
          SELECT e.blocked_id
          FROM blocking_edges e
          INNER JOIN reachable r ON e.blocker_id = r.node_id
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
        -- Both endpoints must be live and visible to the caller. tasks is under the
        -- two-tier RLS policy, so the joins drop links to tasks in PRIVATE projects the
        -- caller cannot see (which would otherwise leak their ids) and trashed tasks.
        SELECT r.id, r.tenant_id, r.source_task_id, r.target_task_id, r.relation_type,
               r.created_by, r.created_at,
               o.id AS other_id, o.number AS other_number, o.title AS other_title,
               o.status AS other_status, o.project_id AS other_project_id,
               op.key AS other_project_key
        FROM task_relations r
        INNER JOIN tasks s ON s.tenant_id = r.tenant_id AND s.id = r.source_task_id
                          AND s.deleted_at IS NULL
        INNER JOIN tasks t ON t.tenant_id = r.tenant_id AND t.id = r.target_task_id
                          AND t.deleted_at IS NULL
        INNER JOIN tasks o ON o.id = CASE WHEN r.source_task_id = $2 THEN t.id ELSE s.id END
        INNER JOIN projects op ON op.tenant_id = o.tenant_id AND op.id = o.project_id
        WHERE r.tenant_id = $1 AND (r.source_task_id = $2 OR r.target_task_id = $2)
        ORDER BY r.created_at ASC, r.id ASC;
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
  ): Promise<{ sourceTaskId: string; targetTaskId: string } | null> {
    const run = async (
      c: PoolClient,
    ): Promise<{ sourceTaskId: string; targetTaskId: string } | null> => {
      const sql = `
        DELETE FROM task_relations
        WHERE tenant_id = $1 AND id = $2 AND (source_task_id = $3 OR target_task_id = $3)
          -- the caller must be able to see the task (RLS) and it must not be trashed
          AND EXISTS (
            SELECT 1 FROM tasks WHERE tenant_id = $1 AND id = $3 AND deleted_at IS NULL
          )
        RETURNING source_task_id, target_task_id;
      `;
      const result = await c.query<{ source_task_id: string; target_task_id: string }>(sql, [
        tenantId,
        relationId,
        taskId,
      ]);
      const row = result.rows[0];
      return row ? { sourceTaskId: row.source_task_id, targetTaskId: row.target_task_id } : null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }
}

export const taskRelationRepository = new TaskRelationRepository();
