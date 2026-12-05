import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { withTenantTransaction } from "../../config/database";
import { ConflictError, NotFoundError } from "../../lib/apiError";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireScope } from "../../middleware/authenticate";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { validate } from "../../middleware/validate";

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
      const projRes = await client.query<{ id: string }>(
        `UPDATE projects
         SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE tenant_id = $1
           AND id = $2
           AND deleted_at IS NOT NULL
           AND deleted_at >= NOW() - INTERVAL '30 days'
         RETURNING id;`,
        [tenantId, itemId],
      );
      if ((projRes.rowCount ?? 0) > 0) {
        return { id: itemId, entityType: "PROJECT" as const };
      }

      // 2. Otherwise try restoring as a soft-deleted task
      const taskCheck = await client.query<{
        id: string;
        project_id: string;
        project_deleted_at: Date | null;
      }>(
        `SELECT t.id, t.project_id, p.deleted_at AS project_deleted_at
         FROM tasks t
         INNER JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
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

      await client.query(
        `UPDATE tasks
         SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE tenant_id = $1 AND id = $2;`,
        [tenantId, itemId],
      );

      return { id: itemId, entityType: "TASK" as const };
    });

    res.status(200).json({
      status: "success",
      data: { restored },
    });
  }),
);

export { trashRouter };
