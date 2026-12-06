import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { withTenantTransaction } from "../../config/database";
import { ConflictError, NotFoundError } from "../../lib/apiError";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireScope } from "../../middleware/authenticate";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { validate } from "../../middleware/validate";
import { auditService } from "../audit/audit.service";
import { outboxRelayService } from "../../services/outbox-relay.service";

export interface TrashItem {
  id: string;
  entityType: "PROJECT" | "TASK";
  title: string;
  projectId: string;
  deletedAt: string;
  expiresAt: string;
}

const restoreTrashSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid trash item ID"),
  }),
});

const trashRouter = Router();
trashRouter.use(authenticate, requireTenant);

// GET /api/v1/trash (Minimum role: ADMIN)
trashRouter.get(
  "/",
  requireRole("ADMIN"),
  requireScope("projects:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const tenantId = req.tenant!.id;

    const items = await withTenantTransaction(tenantId, async (client) => {
      const sql = `
        SELECT
          id,
          'PROJECT'::text AS entity_type,
          name AS title,
          id AS project_id,
          deleted_at,
          deleted_at + INTERVAL '30 days' AS expires_at
        FROM projects
        WHERE tenant_id = $1
          AND deleted_at IS NOT NULL
          AND deleted_at >= NOW() - INTERVAL '30 days'
        UNION ALL
        SELECT
          id,
          'TASK'::text AS entity_type,
          title,
          project_id,
          deleted_at,
          deleted_at + INTERVAL '30 days' AS expires_at
        FROM tasks
        WHERE tenant_id = $1
          AND deleted_at IS NOT NULL
          AND deleted_at >= NOW() - INTERVAL '30 days'
        ORDER BY deleted_at DESC
        LIMIT 100;
      `;
      const result = await client.query<{
        id: string;
        entity_type: "PROJECT" | "TASK";
        title: string;
        project_id: string;
        deleted_at: Date;
        expires_at: Date;
      }>(sql, [tenantId]);

      return result.rows.map((r) => ({
        id: r.id,
        entityType: r.entity_type,
        title: r.title,
        projectId: r.project_id,
        deletedAt: r.deleted_at.toISOString(),
        expiresAt: r.expires_at.toISOString(),
      }));
    });

    res.status(200).json({
      status: "success",
      data: { items },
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
      const projCheck = await client.query<{ id: string; key: string; deleted_at: Date }>(
        `SELECT id, key, deleted_at FROM projects
         WHERE tenant_id = $1
           AND id = $2
           AND deleted_at IS NOT NULL
           AND deleted_at >= NOW() - INTERVAL '30 days'
         FOR UPDATE;`,
        [tenantId, itemId],
      );
      const projRow = projCheck.rows[0];
      if (projRow) {
        // Keys are unique among live projects only, so the key may have been reused.
        const keyTaken = await client.query(
          `SELECT 1 FROM projects
           WHERE tenant_id = $1 AND key = $2 AND deleted_at IS NULL AND id <> $3 LIMIT 1;`,
          [tenantId, projRow.key, itemId],
        );
        if ((keyTaken.rowCount ?? 0) > 0) {
          throw new ConflictError(
            `Another project now uses key '${projRow.key}'. Rename it before restoring.`,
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
          `UPDATE projects SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE tenant_id = $1 AND id = $2;`,
          [tenantId, itemId],
        );
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId: req.user!.id,
          action: "project.restored",
          resourceType: "project",
          resourceId: itemId,
        });
        return { id: itemId, entityType: "PROJECT" as const };
      }

      // 2. Otherwise try restoring as a soft-deleted task
      const taskCheck = await client.query<{
        id: string;
        project_id: string;
        project_deleted_at: Date | null;
        parent_deleted_at: Date | null;
        has_parent: boolean;
        deleted_at: Date;
      }>(
        `SELECT t.id, t.project_id, t.deleted_at,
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

      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: req.user!.id,
        action: "task.restored",
        resourceType: "task",
        resourceId: itemId,
      });

      return { id: itemId, entityType: "TASK" as const };
    });
    outboxRelayService.kick();

    res.status(200).json({
      status: "success",
      data: { restored },
    });
  }),
);

export { trashRouter };
