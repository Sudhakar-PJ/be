import { type PoolClient } from "pg";
import { withTenantTransaction } from "../../config/database";
import { BadRequestError } from "../../lib/apiError";
import {
  type IssueType,
  type PaginatedTasksResponse,
  type TaskPriority,
  type TaskProgressSummary,
  type TaskResponse,
  type TaskSort,
  type TaskStatus,
} from "./task.schema";
import { type TaskDiffSnapshot } from "./task-activity.repository";

export interface TaskRecord {
  id: string;
  tenant_id: string;
  project_id: string;
  number: number;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  issue_type: IssueType;
  parent_task_id: string | null;
  assignee_id: string | null;
  created_by: string;
  start_date: Date | null;
  due_date: Date | null;
  estimated_hours: string | number | null;
  logged_hours: string | number;
  version: number;
  created_at: Date;
  updated_at: Date;
  custom_field_values: Record<string, unknown>;
}

export interface CreateTaskRepoInput {
  id: string;
  projectId: string;
  number: number;
  title: string;
  description?: string | undefined;
  status: TaskStatus;
  priority: TaskPriority;
  issueType: IssueType;
  parentTaskId?: string | undefined;
  assigneeId?: string | undefined;
  createdBy: string;
  customFieldValues?: Record<string, unknown> | undefined;
  startDate?: string | undefined;
  dueDate?: string | undefined;
  estimatedHours?: number | undefined;
}

export interface UpdateTaskRepoInput {
  version: number;
  title?: string | undefined;
  description?: string | null | undefined;
  status?: TaskStatus | undefined;
  priority?: TaskPriority | undefined;
  assigneeId?: string | null | undefined;
  issueType?: IssueType | undefined;
  parentTaskId?: string | null | undefined;
  customFieldValues?: Record<string, unknown> | undefined;
  startDate?: string | null | undefined;
  dueDate?: string | null | undefined;
  estimatedHours?: number | null | undefined;
  loggedHours?: number | undefined;
  /** NUMERIC as text, from boardPositionFor. */
  boardPosition?: string | undefined;
}

/** Tasks assigned to any of `userIds`, or (with `unassigned`) to no one. */
export interface AssigneeFilter {
  userIds: string[];
  unassigned: boolean;
}

/** A custom-field option: matched exactly. */
export type CustomFieldOption = string | number | boolean;

export interface ListTasksFilter {
  projectId?: string | undefined;
  status?: TaskStatus[] | undefined;
  priority?: TaskPriority[] | undefined;
  issueType?: IssueType[] | undefined;
  sort?: TaskSort | undefined;
  includeTotal?: boolean | undefined;
  parentTaskId?: string | undefined;
  assigneeFilter?: AssigneeFilter | undefined;
  reporterId?: string | undefined;
  customFieldFilter?: Record<string, unknown> | undefined;
  /** Field key → options: any of them per field, every field. */
  customFieldAnyFilter?: Record<string, CustomFieldOption[]> | undefined;
  dueBefore?: string | undefined;
  dueAfter?: string | undefined;
  search?: string | undefined;
  cursor?: string | undefined;
  limit: number;
}

/**
 * Each sort orders by its key, then created_at and id in the same direction, so the row
 * comparison in the cursor condition matches the ORDER BY exactly. `keyText` renders the key
 * for the cursor; `keyCast` reads it back.
 */
const TASK_SORT_SPECS: Record<
  TaskSort,
  { dir: "ASC" | "DESC"; key?: { expr: string; keyText: string; keyCast: string } }
> = {
  newest: { dir: "DESC" },
  oldest: { dir: "ASC" },
  priority: {
    dir: "DESC",
    key: {
      expr: "(CASE priority WHEN 'URGENT' THEN 4 WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 ELSE 1 END)",
      keyText:
        "(CASE priority WHEN 'URGENT' THEN 4 WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 ELSE 1 END)::text",
      keyCast: "int",
    },
  },
  // Soonest first; tasks without a due date last.
  dueDate: {
    dir: "ASC",
    key: {
      expr: "COALESCE(due_date, 'infinity'::timestamptz)",
      keyText: `CASE WHEN due_date IS NULL THEN 'infinity'
        ELSE to_char(due_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`,
      keyCast: "timestamptz",
    },
  },
  // The board's hand-set order (lower first); equal positions oldest first.
  board: {
    dir: "ASC",
    key: {
      expr: "board_position",
      keyText: "board_position::text",
      keyCast: "numeric",
    },
  },
  updated: {
    dir: "DESC",
    key: {
      expr: "updated_at",
      keyText: `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      keyCast: "timestamptz",
    },
  },
};

interface TaskCursor {
  sort: TaskSort;
  key: string | null;
  createdAt: string;
  id: string;
}

function encodeTaskCursor(cursor: TaskCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

/** A cursor only continues the sort it came from. Older (createdAt, id) cursors mean newest. */
function decodeTaskCursor(raw: string, sort: TaskSort): TaskCursor {
  const invalid = () =>
    new BadRequestError("Invalid or corrupted pagination cursor", "INVALID_PAGINATION_CURSOR");
  let parsed: Partial<TaskCursor>;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<TaskCursor>;
  } catch {
    throw invalid();
  }
  const cursorSort = parsed.sort ?? "newest";
  if (
    cursorSort !== sort ||
    typeof parsed.createdAt !== "string" ||
    Number.isNaN(Date.parse(parsed.createdAt)) ||
    typeof parsed.id !== "string" ||
    !UUID_PATTERN.test(parsed.id)
  ) {
    throw invalid();
  }
  const spec = TASK_SORT_SPECS[sort] ?? TASK_SORT_SPECS.newest;
  if (spec.key && typeof parsed.key !== "string") throw invalid();
  return { sort, key: parsed.key ?? null, createdAt: parsed.createdAt, id: parsed.id };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UpdateTaskResult {
  record: TaskRecord | null;
  previousAssigneeId: string | null;
  previousSnapshot: TaskDiffSnapshot | null;
  concurrencyConflict: boolean;
}

const TASK_SELECT_COLUMNS = `
  id, tenant_id, project_id, number, title, description, status, priority,
  issue_type, parent_task_id, assignee_id, created_by,
  start_date, due_date, estimated_hours, logged_hours,
  version, created_at, updated_at, custom_field_values
`;

/**
 * Transforms a raw snake_case database row into the camelCase API response contract.
 */
export function toTaskResponse(row: TaskRecord): TaskResponse {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    number: row.number,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    issueType: row.issue_type,
    parentTaskId: row.parent_task_id,
    assigneeId: row.assignee_id,
    createdBy: row.created_by,
    customFieldValues: row.custom_field_values ?? {},
    startDate: row.start_date ? row.start_date.toISOString() : null,
    dueDate: row.due_date ? row.due_date.toISOString() : null,
    estimatedHours: row.estimated_hours !== null ? Number(row.estimated_hours) : null,
    loggedHours: Number(row.logged_hours),
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class TaskRepository {
  /**
   * Calculates the next sequential task number for a given project.
   * Leverages idx_tasks_project_number (project_id, number DESC) for an instant index-only scan.
   */
  async getNextTaskNumber(
    tenantId: string,
    projectId: string,
    client?: PoolClient,
  ): Promise<number> {
    const run = async (c: PoolClient): Promise<number> => {
      const sql = `
        SELECT COALESCE(MAX(number), 0) + 1 AS next_number
        FROM tasks
        WHERE tenant_id = $1 AND project_id = $2;
      `;
      const result = await c.query<{ next_number: string }>(sql, [tenantId, projectId]);
      return Number(result.rows[0]?.next_number ?? 1);
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Inserts a new task record.
   */
  async create(
    tenantId: string,
    input: CreateTaskRepoInput,
    client?: PoolClient,
  ): Promise<TaskRecord> {
    const run = async (c: PoolClient): Promise<TaskRecord> => {
      const sql = `
        INSERT INTO tasks (
          id, tenant_id, project_id, number, title, description, status, priority,
          issue_type, parent_task_id, assignee_id, created_by,
          start_date, due_date, estimated_hours, version, custom_field_values
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 1, $16::jsonb)
        RETURNING ${TASK_SELECT_COLUMNS};
      `;
      const result = await c.query<TaskRecord>(sql, [
        input.id,
        tenantId,
        input.projectId,
        input.number,
        input.title,
        input.description ?? null,
        input.status,
        input.priority,
        input.issueType,
        input.parentTaskId ?? null,
        input.assigneeId ?? null,
        input.createdBy,
        input.startDate ?? null,
        input.dueDate ?? null,
        input.estimatedHours ?? null,
        JSON.stringify(input.customFieldValues ?? {}),
      ]);

      const row = result.rows[0];
      if (!row) {
        throw new Error("Failed to insert task record");
      }
      return row;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Finds a task by UUID within the tenant workspace.
   */
  async findById(tenantId: string, id: string, client?: PoolClient): Promise<TaskRecord | null> {
    const run = async (c: PoolClient): Promise<TaskRecord | null> => {
      const sql = `
        SELECT ${TASK_SELECT_COLUMNS}
        FROM tasks
        WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
        LIMIT 1;
      `;
      const result = await c.query<TaskRecord>(sql, [tenantId, id]);
      return result.rows[0] ?? null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Walks upward from `proposedParentId` using a recursive CTE to detect whether
   * setting `taskId.parent_task_id = proposedParentId` would create a cycle.
   */
  async wouldCreateCycle(
    tenantId: string,
    taskId: string,
    proposedParentId: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const run = async (c: PoolClient): Promise<boolean> => {
      const sql = `
        -- Full ancestor walk (no depth cap: a 50-level cap let a cycle be created
        -- through a chain deeper than 50). UNION dedups rows, so even a corrupted
        -- cyclic chain terminates. Deleted ancestors are included on purpose: they can
        -- be restored from trash, which must not resurrect a cycle.
        WITH RECURSIVE ancestors AS (
          SELECT id, parent_task_id
          FROM tasks
          WHERE tenant_id = $1 AND id = $2
          UNION
          SELECT t.id, t.parent_task_id
          FROM tasks t
          INNER JOIN ancestors a ON t.id = a.parent_task_id AND t.tenant_id = $1
        )
        SELECT EXISTS (
          SELECT 1 FROM ancestors WHERE id = $3
        ) AS has_cycle;
      `;
      const result = await c.query<{ has_cycle: boolean }>(sql, [
        tenantId,
        proposedParentId,
        taskId,
      ]);
      return result.rows[0]?.has_cycle ?? false;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Serializes hierarchy mutations per tenant. Without it two concurrent reparents
   * (A under B, B under A) each pass the cycle check against the pre-commit state.
   */
  async acquireHierarchyWriteLock(tenantId: string, client: PoolClient): Promise<void> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('task_hierarchy:' || $1::text));`, [
      tenantId,
    ]);
  }

  async hasChildren(tenantId: string, taskId: string, client: PoolClient): Promise<boolean> {
    const res = await client.query(
      `SELECT 1 FROM tasks WHERE tenant_id = $1 AND parent_task_id = $2 AND deleted_at IS NULL LIMIT 1`,
      [tenantId, taskId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Checks whether any descendant task under `parentId` is still in a non-terminal status.
   */
  async hasOpenDescendants(
    tenantId: string,
    parentId: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const run = async (c: PoolClient): Promise<boolean> => {
      const sql = `
        WITH RECURSIVE descendants AS (
          SELECT id, status
          FROM tasks
          WHERE tenant_id = $1 AND parent_task_id = $2 AND deleted_at IS NULL
          UNION
          SELECT t.id, t.status
          FROM tasks t
          INNER JOIN descendants d ON t.parent_task_id = d.id AND t.tenant_id = $1
          WHERE t.deleted_at IS NULL
        )
        SELECT EXISTS (
          SELECT 1 FROM descendants WHERE status NOT IN ('DONE', 'CANCELED')
        ) AS has_open;
      `;
      const result = await c.query<{ has_open: boolean }>(sql, [tenantId, parentId]);
      return result.rows[0]?.has_open ?? false;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Lists direct subtasks of a parent task and computes a recursive progress rollup
   * across all descendants.
   */
  async findSubtasksWithRollup(
    tenantId: string,
    parentId: string,
    client?: PoolClient,
  ): Promise<{ items: TaskRecord[]; progress: TaskProgressSummary }> {
    const run = async (
      c: PoolClient,
    ): Promise<{ items: TaskRecord[]; progress: TaskProgressSummary }> => {
      const childrenSql = `
        SELECT ${TASK_SELECT_COLUMNS}
        FROM tasks
        WHERE tenant_id = $1 AND parent_task_id = $2 AND deleted_at IS NULL
        ORDER BY created_at ASC, id ASC;
      `;

      const rollupSql = `
        WITH RECURSIVE descendants AS (
          SELECT id, status
          FROM tasks
          WHERE tenant_id = $1 AND parent_task_id = $2 AND deleted_at IS NULL
          UNION
          SELECT t.id, t.status
          FROM tasks t
          INNER JOIN descendants d ON t.parent_task_id = d.id AND t.tenant_id = $1
          WHERE t.deleted_at IS NULL
        )
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status = 'DONE')::int AS done,
          COUNT(*) FILTER (WHERE status = 'CANCELED')::int AS canceled
        FROM descendants;
      `;

      const [childrenResult, rollupResult] = await Promise.all([
        c.query<TaskRecord>(childrenSql, [tenantId, parentId]),
        c.query<{ total: number; done: number; canceled: number }>(rollupSql, [tenantId, parentId]),
      ]);

      const stats = rollupResult.rows[0] ?? { total: 0, done: 0, canceled: 0 };
      const percentComplete = stats.total === 0 ? 0 : Math.round((stats.done / stats.total) * 100);

      return {
        items: childrenResult.rows,
        progress: {
          total: stats.total,
          done: stats.done,
          canceled: stats.canceled,
          percentComplete,
        },
      };
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Keyset pagination query supporting multi-dimensional filtering and Full-Text Search.
   * Fetches (limit + 1) rows to evaluate hasNextPage in a single round-trip.
   */
  async listWithKeyset(
    tenantId: string,
    filter: ListTasksFilter,
    client?: PoolClient,
  ): Promise<PaginatedTasksResponse> {
    interface TaskKeysetRow extends TaskRecord {
      created_at_cursor: string;
      sort_key: string | null;
    }
    const sort = filter.sort ?? "newest";
    const spec = TASK_SORT_SPECS[sort] ?? TASK_SORT_SPECS.newest;
    const cursor = filter.cursor ? decodeTaskCursor(filter.cursor, sort) : undefined;

    const run = async (c: PoolClient): Promise<PaginatedTasksResponse> => {
      const conditions: string[] = ["tenant_id = $1", "deleted_at IS NULL"];
      const values: unknown[] = [tenantId];
      let paramIndex = 2;

      if (filter.projectId) {
        conditions.push(`project_id = $${paramIndex++}`);
        values.push(filter.projectId);
      }

      if (filter.status && filter.status.length > 0) {
        conditions.push(`status = ANY($${paramIndex++})`);
        values.push(filter.status);
      }

      if (filter.priority && filter.priority.length > 0) {
        conditions.push(`priority = ANY($${paramIndex++})`);
        values.push(filter.priority);
      }

      if (filter.issueType && filter.issueType.length > 0) {
        conditions.push(`issue_type = ANY($${paramIndex++})`);
        values.push(filter.issueType);
      }

      if (filter.parentTaskId) {
        conditions.push(`parent_task_id = $${paramIndex++}`);
        values.push(filter.parentTaskId);
      }

      if (filter.assigneeFilter) {
        const { userIds, unassigned } = filter.assigneeFilter;
        const either: string[] = [];
        if (userIds.length > 0) {
          either.push(`assignee_id = ANY($${paramIndex++}::uuid[])`);
          values.push(userIds);
        }
        if (unassigned) either.push(`assignee_id IS NULL`);
        if (either.length > 0) conditions.push(`(${either.join(" OR ")})`);
      }

      if (filter.reporterId) {
        conditions.push(`created_by = $${paramIndex++}`);
        values.push(filter.reporterId);
      }

      if (filter.customFieldFilter) {
        conditions.push(`custom_field_values @> $${paramIndex++}::jsonb`);
        values.push(JSON.stringify(filter.customFieldFilter));
      }

      // One containment test per option, ORed within a field, so the GIN index on
      // custom_field_values (migration 036) serves each as a bitmap scan. Both shapes are
      // tried: a dropdown holds the option itself, a multi-select an array holding it.
      for (const [key, options] of Object.entries(filter.customFieldAnyFilter ?? {})) {
        const anyOf: string[] = [];
        for (const option of options) {
          anyOf.push(`custom_field_values @> $${paramIndex++}::jsonb`);
          values.push(JSON.stringify({ [key]: option }));
          anyOf.push(`custom_field_values @> $${paramIndex++}::jsonb`);
          values.push(JSON.stringify({ [key]: [option] }));
        }
        if (anyOf.length > 0) conditions.push(`(${anyOf.join(" OR ")})`);
      }

      if (filter.dueBefore) {
        conditions.push(`due_date <= $${paramIndex++}::timestamptz`);
        values.push(filter.dueBefore);
      }

      if (filter.dueAfter) {
        conditions.push(`due_date >= $${paramIndex++}::timestamptz`);
        values.push(filter.dueAfter);
      }

      if (filter.search) {
        conditions.push(
          `(tsv_search @@ websearch_to_tsquery('english', $${paramIndex}) OR title ILIKE $${paramIndex + 1} OR word_similarity($${paramIndex}, title) > 0.3)`,
        );
        values.push(filter.search);
        values.push(`%${filter.search}%`);
        paramIndex += 2;
      }

      // The total ignores the cursor: it's the whole filtered list.
      const totalSql = `SELECT COUNT(*)::int AS total FROM tasks WHERE ${conditions.join(" AND ")};`;
      const totalValues = [...values];

      const op = spec.dir === "DESC" ? "<" : ">";
      if (cursor) {
        if (spec.key) {
          conditions.push(
            `(${spec.key.expr}, created_at, id) ${op} ($${paramIndex++}::${spec.key.keyCast}, $${paramIndex++}::timestamptz, $${paramIndex++}::uuid)`,
          );
          values.push(cursor.key, cursor.createdAt, cursor.id);
        } else {
          conditions.push(
            `(created_at, id) ${op} ($${paramIndex++}::timestamptz, $${paramIndex++}::uuid)`,
          );
          values.push(cursor.createdAt, cursor.id);
        }
      }

      const safeLimit = filter.limit && !isNaN(filter.limit) ? filter.limit : 20;
      const fetchLimit = safeLimit + 1;
      values.push(fetchLimit);

      const orderBy = spec.key
        ? `${spec.key.expr} ${spec.dir}, created_at ${spec.dir}, id ${spec.dir}`
        : `created_at ${spec.dir}, id ${spec.dir}`;

      const sql = `
        SELECT
          ${TASK_SELECT_COLUMNS},
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor,
          ${spec.key ? spec.key.keyText : "NULL"} AS sort_key
        FROM tasks
        WHERE ${conditions.join(" AND ")}
        ORDER BY ${orderBy}
        LIMIT $${paramIndex};
      `;

      const result = await c.query<TaskKeysetRow>(sql, values);
      const rows = result.rows.slice(0, safeLimit);
      const hasNextPage = result.rows.length > safeLimit;
      const last = rows[rows.length - 1];
      const total = filter.includeTotal
        ? ((await c.query<{ total: number }>(totalSql, totalValues)).rows[0]?.total ?? 0)
        : undefined;

      return {
        items: rows.map(toTaskResponse),
        pageInfo: {
          hasNextPage,
          endCursor: last
            ? encodeTaskCursor({
                sort,
                key: last.sort_key,
                createdAt: last.created_at_cursor,
                id: last.id,
              })
            : null,
          ...(total !== undefined ? { total } : {}),
        },
      };
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * The board position for a card placed right after `above` / right before `below` in its
   * project's `status` column (the task itself left out). Returns null when a named neighbour
   * isn't in that column any more, or `above` and `below` aren't next to each other: the
   * caller's view of the board is stale.
   */
  async boardPositionFor(
    tenantId: string,
    task: { id: string; projectId: string },
    status: TaskStatus,
    placement: { above?: string | null | undefined; below?: string | null | undefined },
    client: PoolClient,
  ): Promise<string | null> {
    const column = `tenant_id = $1 AND project_id = $2 AND status = $3 AND deleted_at IS NULL AND id <> $4`;
    const base = [tenantId, task.projectId, status, task.id];

    const compute = async (): Promise<string | null | "RENUMBER"> => {
      const positionOf = async (id: string) => {
        const res = await client.query<{ pos: string }>(
          `SELECT board_position::text AS pos FROM tasks WHERE ${column} AND id = $5;`,
          [...base, id],
        );
        return res.rows[0]?.pos ?? null;
      };
      const neighbour = async (side: "after" | "before") => {
        const res = await client.query<{ id: string; pos: string }>(
          side === "after"
            ? `SELECT id, board_position::text AS pos FROM tasks WHERE ${column}
                 AND (board_position, created_at, id) >
                     (SELECT board_position, created_at, id FROM tasks WHERE id = $5)
               ORDER BY board_position, created_at, id LIMIT 1;`
            : `SELECT id, board_position::text AS pos FROM tasks WHERE ${column}
                 AND (board_position, created_at, id) <
                     (SELECT board_position, created_at, id FROM tasks WHERE id = $5)
               ORDER BY board_position DESC, created_at DESC, id DESC LIMIT 1;`,
          [...base, side === "after" ? placement.above : placement.below],
        );
        return res.rows[0] ?? null;
      };

      let lower: string | null;
      let upper: string | null;
      if (placement.above) {
        lower = await positionOf(placement.above);
        if (lower === null) return null;
        const next = await neighbour("after");
        if (placement.below !== undefined && (next?.id ?? null) !== placement.below) return null;
        upper = next?.pos ?? null;
      } else if (placement.below) {
        upper = await positionOf(placement.below);
        if (upper === null) return null;
        const previous = await neighbour("before");
        // `above: null` with a `below`: it goes first, so `below` must be first now.
        if (placement.above === null && previous) return null;
        lower = previous?.pos ?? null;
      } else {
        // The top of the column.
        const first = await client.query<{ pos: string | null }>(
          `SELECT MIN(board_position)::text AS pos FROM tasks WHERE ${column};`,
          base,
        );
        lower = null;
        upper = first.rows[0]?.pos ?? null;
      }

      const res = await client.query<{ pos: string; room: boolean }>(
        `SELECT pos::text AS pos,
                ($1::numeric IS NULL OR pos > $1::numeric) AND ($2::numeric IS NULL OR pos < $2::numeric) AS room
         FROM (SELECT CASE
                 WHEN $1::numeric IS NULL AND $2::numeric IS NULL THEN 0::numeric
                 WHEN $1::numeric IS NULL THEN $2::numeric - 1
                 WHEN $2::numeric IS NULL THEN $1::numeric + 1
                 ELSE ($1::numeric + $2::numeric) / 2
               END AS pos) AS p;`,
        [lower, upper],
      );
      const row = res.rows[0]!;
      return row.room ? row.pos : "RENUMBER";
    };

    const first = await compute();
    if (first !== "RENUMBER") return first;

    // Two neighbours too close (or equal): space the column out 1, 2, 3... and try again.
    await client.query(
      `UPDATE tasks t SET board_position = r.rn
       FROM (SELECT id, row_number() OVER (ORDER BY board_position, created_at, id) AS rn
             FROM tasks WHERE ${column}) AS r
       WHERE t.id = r.id;`,
      base,
    );
    const second = await compute();
    return second === "RENUMBER" ? null : second;
  }

  /**
   * Updates task with Optimistic Concurrency Control.
   * If row exists but version does not match, returns concurrencyConflict: true.
   */
  async updateWithOCC(
    tenantId: string,
    id: string,
    input: UpdateTaskRepoInput,
    client?: PoolClient,
  ): Promise<UpdateTaskResult> {
    interface UpdatedTaskRow extends TaskRecord {
      previous_title: string;
      previous_description: string | null;
      previous_status: string;
      previous_priority: string;
      previous_issue_type: string;
      previous_parent_task_id: string | null;
      previous_assignee_id: string | null;
      previous_start_date: Date | null;
      previous_due_date: Date | null;
      previous_estimated_hours: string | number | null;
      previous_logged_hours: string | number;
    }

    const run = async (c: PoolClient): Promise<UpdateTaskResult> => {
      const updates: string[] = ["version = version + 1", "updated_at = CURRENT_TIMESTAMP"];
      const values: unknown[] = [tenantId, id, input.version];
      let paramIndex = 4;

      if (input.title !== undefined) {
        updates.push(`title = $${paramIndex++}`);
        values.push(input.title);
      }

      if (input.description !== undefined) {
        updates.push(`description = $${paramIndex++}`);
        values.push(input.description);
      }

      if (input.status !== undefined) {
        updates.push(`status = $${paramIndex++}`);
        values.push(input.status);
      }

      if (input.priority !== undefined) {
        updates.push(`priority = $${paramIndex++}`);
        values.push(input.priority);
      }

      if (input.assigneeId !== undefined) {
        updates.push(`assignee_id = $${paramIndex++}`);
        values.push(input.assigneeId);
      }

      if (input.issueType !== undefined) {
        updates.push(`issue_type = $${paramIndex++}`);
        values.push(input.issueType);
      }

      if (input.parentTaskId !== undefined) {
        updates.push(`parent_task_id = $${paramIndex++}`);
        values.push(input.parentTaskId);
      }

      if (input.startDate !== undefined) {
        updates.push(`start_date = $${paramIndex++}`);
        values.push(input.startDate);
      }

      if (input.dueDate !== undefined) {
        updates.push(`due_date = $${paramIndex++}`);
        values.push(input.dueDate);
      }

      if (input.estimatedHours !== undefined) {
        updates.push(`estimated_hours = $${paramIndex++}`);
        values.push(input.estimatedHours);
      }

      if (input.loggedHours !== undefined) {
        updates.push(`logged_hours = $${paramIndex++}`);
        values.push(input.loggedHours);
      }

      if (input.customFieldValues !== undefined) {
        updates.push(`custom_field_values = custom_field_values || $${paramIndex++}::jsonb`);
        values.push(JSON.stringify(input.customFieldValues));
      }

      if (input.boardPosition !== undefined) {
        updates.push(`board_position = $${paramIndex++}::numeric`);
        values.push(input.boardPosition);
      }

      const sql = `
        WITH previous AS (
          SELECT
            tenant_id, id, title, description, status, priority,
            issue_type, parent_task_id, assignee_id,
            start_date, due_date, estimated_hours, logged_hours
          FROM tasks
          WHERE tenant_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
          FOR UPDATE
        )
        UPDATE tasks AS t
        SET ${updates.join(", ")}
        FROM previous AS p
        WHERE t.tenant_id = p.tenant_id AND t.id = p.id
        RETURNING
          t.id, t.tenant_id, t.project_id, t.number, t.title, t.description,
          t.status, t.priority, t.issue_type, t.parent_task_id, t.assignee_id,
          t.created_by, t.start_date, t.due_date, t.estimated_hours, t.logged_hours,
          t.version, t.created_at, t.updated_at, t.custom_field_values,
          p.title AS previous_title,
          p.description AS previous_description,
          p.status AS previous_status,
          p.priority AS previous_priority,
          p.issue_type AS previous_issue_type,
          p.parent_task_id AS previous_parent_task_id,
          p.assignee_id AS previous_assignee_id,
          p.start_date AS previous_start_date,
          p.due_date AS previous_due_date,
          p.estimated_hours AS previous_estimated_hours,
          p.logged_hours AS previous_logged_hours;
      `;

      const result = await c.query<UpdatedTaskRow>(sql, values);
      const updatedRow = result.rows[0];

      if (updatedRow) {
        const {
          previous_title,
          previous_description,
          previous_status,
          previous_priority,
          previous_issue_type,
          previous_parent_task_id,
          previous_assignee_id,
          previous_start_date,
          previous_due_date,
          previous_estimated_hours,
          previous_logged_hours,
          ...taskRecord
        } = updatedRow;
        return {
          record: taskRecord,
          previousAssigneeId: previous_assignee_id,
          previousSnapshot: {
            title: previous_title,
            description: previous_description,
            status: previous_status,
            priority: previous_priority,
            issue_type: previous_issue_type,
            parent_task_id: previous_parent_task_id,
            assignee_id: previous_assignee_id,
            start_date: previous_start_date,
            due_date: previous_due_date,
            estimated_hours: previous_estimated_hours,
            logged_hours: previous_logged_hours,
          },
          concurrencyConflict: false,
        };
      }

      const existing = await this.findById(tenantId, id, c);
      if (!existing) {
        return {
          record: null,
          previousAssigneeId: null,
          previousSnapshot: null,
          concurrencyConflict: false,
        };
      }

      return {
        record: null,
        previousAssigneeId: null,
        previousSnapshot: null,
        concurrencyConflict: true,
      };
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Deletes a task by ID within the tenant workspace.
   */
  /**
   * Each task's key ("WEB-7") and title, for audit entries, trashed ones included. Tasks
   * the caller can't see (RLS) are left out.
   */
  async findLabels(
    tenantId: string,
    ids: string[],
    client: PoolClient,
  ): Promise<Map<string, { taskKey: string; title: string }>> {
    const result = await client.query<{ id: string; task_key: string; title: string }>(
      `SELECT t.id, p.key || '-' || t.number AS task_key, t.title
       FROM tasks t
       JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
       WHERE t.tenant_id = $1 AND t.id = ANY($2::uuid[]);`,
      [tenantId, ids],
    );
    return new Map(result.rows.map((r) => [r.id, { taskKey: r.task_key, title: r.title }]));
  }

  async delete(tenantId: string, id: string, client?: PoolClient): Promise<boolean> {
    const run = async (c: PoolClient): Promise<boolean> => {
      const sql = `
      WITH RECURSIVE descendants AS (
        SELECT id
        FROM tasks
        WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
        UNION -- dedup: terminates even if the hierarchy were ever cyclic
        SELECT t.id
        FROM tasks t
        INNER JOIN descendants d ON t.parent_task_id = d.id AND t.tenant_id = $1
        WHERE t.deleted_at IS NULL
      )
      UPDATE tasks
      SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE tenant_id = $1 AND id IN (SELECT id FROM descendants);
    `;
      const result = await c.query(sql, [tenantId, id]);
      return (result.rowCount ?? 0) > 0;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }
}

export const taskRepository = new TaskRepository();
