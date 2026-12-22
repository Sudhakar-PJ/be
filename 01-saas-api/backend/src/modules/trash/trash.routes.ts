import { type Request, type Response, Router } from "express";
import { withTenantTransaction } from "../../config/database";
import { BadRequestError, ConflictError, NotFoundError } from "../../lib/apiError";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireScope } from "../../middleware/authenticate";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { validate } from "../../middleware/validate";
import { type ListTrashQuery, listTrashSchema, restoreTrashSchema } from "./trash.schema";
import { auditService } from "../audit/audit.service";
import { outboxRelayService } from "../../services/outbox-relay.service";

export interface TrashItem {
  id: string;
  entityType: "PROJECT" | "TASK";
  title: string;
  projectId: string;
  /** The project's key and name (for a task, its project's, trashed or not). */
  projectKey: string;
  projectName: string;
  /** Tasks only (null for projects): with projectKey, the task's key such as WEB-12. */
  taskNumber: number | null;
  /** Tasks only: the parent, which may be in the trash too. */
  parentTaskId: string | null;
  /**
   * Tasks only: the parent's number and title, trashed or not, so a parent outside the trash
   * can be named (with projectKey: WEB-7; a subtask shares its parent's project).
   */
  parentTaskNumber: number | null;
  parentTaskTitle: string | null;
  deletedAt: string;
  expiresAt: string;
}

/** What POST /trash/:id/restore answers: the item as it is now, under its resulting key. */
export interface RestoredItem {
  id: string;
  entityType: "PROJECT" | "TASK";
  /** The project's name or the task's title. */
  title: string;
  /** A project's key after the restore (the new one if it was restored under a new key); a task's project's key. */
  projectKey: string;
  /** Tasks only (null for projects). */
  taskNumber: number | null;
  /** Tasks only: projectKey-taskNumber, such as WEB-7. */
  taskKey: string | null;
}

interface TrashCursor {
  deletedAt: string;
  id: string;
}

function decodeTrashCursor(raw: string): TrashCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Partial<TrashCursor>;
    if (
      typeof parsed.deletedAt === "string" &&
      !Number.isNaN(Date.parse(parsed.deletedAt)) &&
      typeof parsed.id === "string" &&
      /^[0-9a-f-]{36}$/i.test(parsed.id)
    ) {
      return { deletedAt: parsed.deletedAt, id: parsed.id };
    }
  } catch {
    // fall through
  }
  throw new BadRequestError("Invalid or corrupted pagination cursor", "INVALID_PAGINATION_CURSOR");
}

const trashRouter = Router();
trashRouter.use(authenticate, requireTenant);

// GET /api/v1/trash (Minimum role: ADMIN)
trashRouter.get(
  "/",
  requireRole("ADMIN"),
  requireScope("projects:read"),
  validate(listTrashSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const tenantId = req.tenant!.id;
    const { cursor: rawCursor, limit } = req.query as unknown as ListTrashQuery;
    const cursor = rawCursor ? decodeTrashCursor(rawCursor) : undefined;

    const page = await withTenantTransaction(tenantId, async (client) => {
      const sql = `
        SELECT * FROM (
          SELECT
            p.id,
            'PROJECT'::text AS entity_type,
            p.name AS title,
            p.id AS project_id,
            p.key AS project_key,
            p.name AS project_name,
            NULL::int AS task_number,
            NULL::uuid AS parent_task_id,
            NULL::int AS parent_task_number,
            NULL::text AS parent_task_title,
            p.deleted_at,
            to_char(p.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS deleted_at_cursor,
            p.deleted_at + INTERVAL '30 days' AS expires_at
          FROM projects p
          WHERE p.tenant_id = $1
            AND p.deleted_at IS NOT NULL
            AND p.deleted_at >= NOW() - INTERVAL '30 days'
          UNION ALL
          SELECT
            t.id,
            'TASK'::text AS entity_type,
            t.title,
            t.project_id,
            p.key AS project_key,
            p.name AS project_name,
            t.number AS task_number,
            t.parent_task_id,
            parent.number AS parent_task_number,
            parent.title AS parent_task_title,
            t.deleted_at,
            to_char(t.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS deleted_at_cursor,
            t.deleted_at + INTERVAL '30 days' AS expires_at
          FROM tasks t
          JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
          LEFT JOIN tasks parent
            ON parent.tenant_id = t.tenant_id AND parent.id = t.parent_task_id
          WHERE t.tenant_id = $1
            AND t.deleted_at IS NOT NULL
            AND t.deleted_at >= NOW() - INTERVAL '30 days'
        ) AS items
        WHERE ($2::timestamptz IS NULL OR (deleted_at, id) < ($2::timestamptz, $3::uuid))
        ORDER BY deleted_at DESC, id DESC
        LIMIT $4;
      `;
      const result = await client.query<{
        id: string;
        entity_type: "PROJECT" | "TASK";
        title: string;
        project_id: string;
        project_key: string;
        project_name: string;
        task_number: number | null;
        parent_task_id: string | null;
        parent_task_number: number | null;
        parent_task_title: string | null;
        deleted_at: Date;
        deleted_at_cursor: string;
        expires_at: Date;
      }>(sql, [tenantId, cursor?.deletedAt ?? null, cursor?.id ?? null, limit + 1]);

      const rows = result.rows.slice(0, limit);
      const last = rows[rows.length - 1];
      const hasNextPage = result.rows.length > limit;
      const items: TrashItem[] = rows.map((r) => ({
        id: r.id,
        entityType: r.entity_type,
        title: r.title,
        projectId: r.project_id,
        projectKey: r.project_key,
        projectName: r.project_name,
        taskNumber: r.task_number,
        parentTaskId: r.parent_task_id,
        parentTaskNumber: r.parent_task_number,
        parentTaskTitle: r.parent_task_title,
        deletedAt: r.deleted_at.toISOString(),
        expiresAt: r.expires_at.toISOString(),
      }));
      return {
        items,
        pageInfo: {
          hasNextPage,
          endCursor:
            hasNextPage && last
              ? Buffer.from(
                  JSON.stringify({ deletedAt: last.deleted_at_cursor, id: last.id }),
                  "utf8",
                ).toString("base64url")
              : null,
        },
      };
    });

    res.status(200).json({
      status: "success",
      data: page,
    });
  }),
);

// POST /api/v1/trash/:id/restore (Minimum role: ADMIN)
trashRouter.post(
  "/:id/restore",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(restoreTrashSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const tenantId = req.tenant!.id;
    const itemId = req.params.id as string;

    const restored = await withTenantTransaction(tenantId, async (client) => {
      // 1. Try restoring as a soft-deleted project within 30-day window
      const projCheck = await client.query<{
        id: string;
        key: string;
        name: string;
        deleted_at: Date;
      }>(
        `SELECT id, key, name, deleted_at FROM projects
         WHERE tenant_id = $1
           AND id = $2
           AND deleted_at IS NOT NULL
           AND deleted_at >= NOW() - INTERVAL '30 days'
         FOR UPDATE;`,
        [tenantId, itemId],
      );
      const projRow = projCheck.rows[0];
      if (projRow) {
        // Keys are unique among live projects only, so the key may have been reused: the
        // caller can then restore the project under a new key.
        const newKey = (req.body as { key?: string } | undefined)?.key;
        const key = newKey ?? projRow.key;
        const keyTaken = await client.query(
          `SELECT 1 FROM projects
           WHERE tenant_id = $1 AND key = $2 AND deleted_at IS NULL AND id <> $3 LIMIT 1;`,
          [tenantId, key, itemId],
        );
        if ((keyTaken.rowCount ?? 0) > 0) {
          throw new ConflictError(
            newKey
              ? `Another project already uses key '${key}'. Choose a different one.`
              : `Another project now uses key '${key}'. Restore it with a new key.`,
            "PROJECT_KEY_ALREADY_EXISTS",
          );
        }

        // Bring back the tasks that were trashed *by* the project delete (same
        // timestamp: one transaction), not tasks that were deleted individually earlier.
        // The timestamp is compared inside SQL on purpose: node-pg turns TIMESTAMPTZ into
        // a JS Date (millisecond precision), which would never equal the stored
        // microsecond value. So this must run BEFORE the project's deleted_at is cleared.
        await client.query(
          `UPDATE tasks SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE tenant_id = $1 AND project_id = $2
             AND deleted_at = (SELECT deleted_at FROM projects WHERE tenant_id = $1 AND id = $2);`,
          [tenantId, itemId],
        );
        await client.query(
          `UPDATE projects SET deleted_at = NULL, key = $3, updated_at = CURRENT_TIMESTAMP
           WHERE tenant_id = $1 AND id = $2;`,
          [tenantId, itemId, key],
        );
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId: req.user!.id,
          action: "project.restored",
          resourceType: "project",
          resourceId: itemId,
          payload: {
            projectName: projRow.name,
            projectKey: key,
            ...(newKey && newKey !== projRow.key ? { previousKey: projRow.key, key: newKey } : {}),
          },
        });
        const result: RestoredItem = {
          id: itemId,
          entityType: "PROJECT",
          title: projRow.name,
          projectKey: key,
          taskNumber: null,
          taskKey: null,
        };
        return result;
      }

      // 2. Otherwise try restoring as a soft-deleted task
      const taskCheck = await client.query<{
        id: string;
        project_id: string;
        number: number;
        title: string;
        project_key: string;
        project_deleted_at: Date | null;
        parent_deleted_at: Date | null;
        has_parent: boolean;
        deleted_at: Date;
      }>(
        `SELECT t.id, t.project_id, t.number, t.title, t.deleted_at,
                p.key AS project_key,
                p.deleted_at AS project_deleted_at,
                parent.deleted_at AS parent_deleted_at,
                (t.parent_task_id IS NOT NULL) AS has_parent
         FROM tasks t
         INNER JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
         LEFT JOIN tasks parent ON parent.tenant_id = t.tenant_id AND parent.id = t.parent_task_id
         WHERE t.tenant_id = $1
           AND t.id = $2
           AND t.deleted_at IS NOT NULL
           AND t.deleted_at >= NOW() - INTERVAL '30 days';`,
        [tenantId, itemId],
      );

      const taskRow = taskCheck.rows[0];
      if (!taskRow) {
        throw new NotFoundError(
          `Restorable item '${itemId}' was not found in trash`,
          "TRASH_ITEM_NOT_FOUND",
        );
      }

      if (taskRow.project_deleted_at !== null) {
        throw new ConflictError(
          "Cannot restore task while its parent project is still deleted. Restore the project first.",
          "PARENT_PROJECT_DELETED",
        );
      }

      if (taskRow.has_parent && taskRow.parent_deleted_at !== null) {
        throw new ConflictError(
          "Cannot restore a subtask while its parent task is still deleted. Restore the parent first.",
          "PARENT_TASK_DELETED",
        );
      }

      // Restore the task and the descendants that were trashed together with it
      // (the recursive delete stamps the whole subtree with one timestamp). The root's
      // timestamp is read inside SQL, not round-tripped through a millisecond JS Date;
      // the statement sees its pre-update snapshot, so the root still has it.
      await client.query(
        `WITH RECURSIVE root AS (
           SELECT deleted_at FROM tasks WHERE tenant_id = $1 AND id = $2
         ),
         subtree AS (
           SELECT id FROM tasks WHERE tenant_id = $1 AND id = $2
           UNION
           SELECT c.id FROM tasks c
           INNER JOIN subtree s ON c.parent_task_id = s.id AND c.tenant_id = $1
           WHERE c.deleted_at = (SELECT deleted_at FROM root)
         )
         UPDATE tasks
         SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE tenant_id = $1 AND id IN (SELECT id FROM subtree);`,
        [tenantId, itemId],
      );

      const taskKey = `${taskRow.project_key}-${taskRow.number}`;
      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: req.user!.id,
        action: "task.restored",
        resourceType: "task",
        resourceId: itemId,
        payload: { taskKey, title: taskRow.title },
      });

      const result: RestoredItem = {
        id: itemId,
        entityType: "TASK",
        title: taskRow.title,
        projectKey: taskRow.project_key,
        taskNumber: taskRow.number,
        taskKey,
      };
      return result;
    });
    outboxRelayService.kick();

    res.status(200).json({
      status: "success",
      data: { restored },
    });
  }),
);

export { trashRouter };
