import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { withTenantTransaction } from "../../config/database";
import { buildPaginatedResult, type PaginatedResult } from "../../lib/pagination";

export interface TaskActivityRecord {
  id: string;
  tenant_id: string;
  task_id: string;
  actor_id: string | null;
  action: string;
  field_name: string | null;
  old_value: string | null;
  new_value: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
}

export interface TaskActivityResponse {
  id: string;
  tenantId: string;
  taskId: string;
  actorId: string | null;
  action: string;
  fieldName: string | null;
  oldValue: string | null;
  newValue: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CreateActivityInput {
  taskId: string;
  actorId: string | null;
  action: string;
  fieldName?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
  metadata?: Record<string, unknown>;
}

export interface MentionedMember {
  id: string;
  email: string;
  fullName: string | null;
}

export interface TaskDiffSnapshot {
  title: string;
  description: string | null;
  status: string;
  priority: string;
  issue_type: string;
  parent_task_id: string | null;
  assignee_id: string | null;
  start_date: Date | null;
  due_date: Date | null;
  estimated_hours: string | number | null;
  logged_hours: string | number;
}

export function toTaskActivityResponse(row: TaskActivityRecord): TaskActivityResponse {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    taskId: row.task_id,
    actorId: row.actor_id,
    action: row.action,
    fieldName: row.field_name,
    oldValue: row.old_value,
    newValue: row.new_value,
    metadata: row.metadata ?? {},
    createdAt: row.created_at.toISOString(),
  };
}

function serializeDiffValue(val: unknown): string | null {
  if (val === null || val === undefined) {
    return null;
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  return String(val);
}

const TRACKED_FIELDS: Array<{
  key: keyof TaskDiffSnapshot;
  fieldName: string;
  action: string;
}> = [
  { key: "title", fieldName: "title", action: "TITLE_UPDATED" },
  { key: "description", fieldName: "description", action: "DESCRIPTION_UPDATED" },
  { key: "status", fieldName: "status", action: "STATUS_CHANGED" },
  { key: "priority", fieldName: "priority", action: "PRIORITY_CHANGED" },
  { key: "issue_type", fieldName: "issueType", action: "ISSUE_TYPE_CHANGED" },
  { key: "parent_task_id", fieldName: "parentTaskId", action: "PARENT_UPDATED" },
  { key: "assignee_id", fieldName: "assigneeId", action: "ASSIGNEE_UPDATED" },
  { key: "start_date", fieldName: "startDate", action: "START_DATE_CHANGED" },
  { key: "due_date", fieldName: "dueDate", action: "DUE_DATE_CHANGED" },
  { key: "estimated_hours", fieldName: "estimatedHours", action: "ESTIMATE_UPDATED" },
  { key: "logged_hours", fieldName: "loggedHours", action: "LOGGED_HOURS_UPDATED" },
];

/**
 * Computes human-readable field-level diffs between atomic before/after task snapshots.
 */
export function computeTaskFieldDiffs(
  taskId: string,
  actorId: string,
  before: TaskDiffSnapshot,
  after: TaskDiffSnapshot,
): CreateActivityInput[] {
  const entries: CreateActivityInput[] = [];

  for (const field of TRACKED_FIELDS) {
    const oldVal = serializeDiffValue(before[field.key]);
    const newVal = serializeDiffValue(after[field.key]);

    if (oldVal !== newVal) {
      entries.push({
        taskId,
        actorId,
        action: field.action,
        fieldName: field.fieldName,
        oldValue: oldVal,
        newValue: newVal,
      });
    }
  }

  return entries;
}

export class TaskActivityRepository {
  async insertMany(
    tenantId: string,
    entries: CreateActivityInput[],
    client?: PoolClient,
  ): Promise<void> {
    if (entries.length === 0) {
      return;
    }

    const run = async (c: PoolClient): Promise<void> => {
      const values: unknown[] = [];
      const placeholders: string[] = [];
      let idx = 1;

      for (const entry of entries) {
        placeholders.push(
          `($${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}::jsonb)`,
        );
        values.push(
          uuidv7(),
          tenantId,
          entry.taskId,
          entry.actorId,
          entry.action,
          entry.fieldName ?? null,
          entry.oldValue ?? null,
          entry.newValue ?? null,
          JSON.stringify(entry.metadata ?? {}),
        );
      }

      const sql = `
        INSERT INTO task_activities (
          id, tenant_id, task_id, actor_id, action, field_name, old_value, new_value, metadata
        )
        VALUES ${placeholders.join(", ")};
      `;
      await c.query(sql, values);
    };

    if (client) {
      await run(client);
    } else {
      await withTenantTransaction(tenantId, run);
    }
  }

  async listByTask(
    tenantId: string,
    taskId: string,
    options: { cursorPayload?: { createdAt: string; id: string } | undefined; limit: number },
    client?: PoolClient,
  ): Promise<PaginatedResult<TaskActivityResponse>> {
    interface ActivityKeysetRow extends TaskActivityRecord {
      created_at_cursor: string;
    }

    const run = async (c: PoolClient): Promise<PaginatedResult<TaskActivityResponse>> => {
      const conditions = ["tenant_id = $1", "task_id = $2"];
      const values: unknown[] = [tenantId, taskId];
      let paramIndex = 3;

      if (options.cursorPayload) {
        conditions.push(
          `(created_at, id) < ($${paramIndex++}::timestamptz, $${paramIndex++}::uuid)`,
        );
        values.push(options.cursorPayload.createdAt);
        values.push(options.cursorPayload.id);
      }

      const safeLimit = options.limit && !isNaN(options.limit) ? options.limit : 20;
      values.push(safeLimit + 1);

      const sql = `
        SELECT
          id, tenant_id, task_id, actor_id, action, field_name, old_value, new_value, metadata, created_at,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
        FROM task_activities
        WHERE ${conditions.join(" AND ")}
        ORDER BY created_at DESC, id DESC
        LIMIT $${paramIndex};
      `;

      const result = await c.query<ActivityKeysetRow>(sql, values);
      const responses = result.rows.map(toTaskActivityResponse);
      const lastIndex = Math.min(result.rows.length, safeLimit) - 1;
      const lastRecord = lastIndex >= 0 ? result.rows[lastIndex] : undefined;

      return buildPaginatedResult(responses, safeLimit, (lastItem) => ({
        createdAt: lastRecord?.created_at_cursor ?? lastItem.createdAt,
        id: lastItem.id,
      }));
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Resolves @mention tokens (email or email local-part) strictly within the current workspace,
   * excluding the author so users never self-notify.
   */
  async resolveMentionedMembers(
    tenantId: string,
    tokens: string[],
    excludeUserId: string,
    client?: PoolClient,
    projectId?: string,
  ): Promise<MentionedMember[]> {
    if (tokens.length === 0) {
      return [];
    }

    const run = async (c: PoolClient): Promise<MentionedMember[]> => {
      const sql = `
        -- Only members who can actually see the task's project are notified;
        -- mentioning someone on a PRIVATE project must not leak its content to them.
        SELECT DISTINCT u.id, u.email, u.full_name
        FROM users u
        INNER JOIN tenant_members tm ON tm.user_id = u.id
        WHERE tm.tenant_id = $1
          AND u.id <> $2
          AND (
            LOWER(u.email) = ANY($3::text[])
            OR LOWER(SPLIT_PART(u.email, '@', 1)) = ANY($3::text[])
          )
          AND (
            $4::uuid IS NULL
            OR tm.role IN ('OWNER', 'ADMIN')
            OR EXISTS (
              SELECT 1 FROM projects p
              WHERE p.tenant_id = $1 AND p.id = $4::uuid AND p.visibility = 'WORKSPACE'
            )
            OR EXISTS (
              SELECT 1 FROM project_members pm
              WHERE pm.tenant_id = $1 AND pm.project_id = $4::uuid AND pm.user_id = u.id
            )
          );
      `;
      const result = await c.query<{ id: string; email: string; full_name: string | null }>(sql, [
        tenantId,
        excludeUserId,
        tokens,
        projectId ?? null,
      ]);

      return result.rows.map((r) => ({
        id: r.id,
        email: r.email,
        fullName: r.full_name,
      }));
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }
}

export const taskActivityRepository = new TaskActivityRepository();
