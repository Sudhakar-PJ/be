// Target file: 01-saas-api/backend/src/modules/tasks/task.routes.ts

import { Router } from "express";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireScope } from "../../middleware/authenticate";
import { idempotency } from "../../middleware/idempotency";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { validate } from "../../middleware/validate";
import { taskController } from "./task.controller";
import {
  createTaskSchema,
  listTaskActivityQuerySchema,
  listTasksQuerySchema,
  taskIdParamSchema,
  updateTaskSchema,
  boardQuerySchema,
} from "./task.schema";
import { createTaskRelationSchema, deleteTaskRelationSchema } from "./task-relation.schema";

const taskRouter = Router();

// 1. Guard all task routes: requires valid JWT/PAT & valid workspace membership
taskRouter.use(authenticate, requireTenant);

// POST /api/v1/tasks (Minimum role: MEMBER, Scope: tasks:write, with Redis Idempotency)
taskRouter.post(
  "/",
  requireRole("MEMBER"),
  requireScope("tasks:write"),
  idempotency({ required: false }),
  validate(createTaskSchema),
  asyncHandler((req, res) => taskController.createTask(req, res)),
);

// GET /api/v1/tasks (Minimum role: VIEWER, Scope: tasks:read, supports keyset pagination & search)
taskRouter.get(
  "/",
  requireRole("VIEWER"),
  requireScope("tasks:read"),
  validate(listTasksQuerySchema),
  asyncHandler((req, res) => taskController.listTasks(req, res)),
);

// GET /api/v1/tasks/board (Minimum role: VIEWER, Scope: tasks:read): before /:id
taskRouter.get(
  "/board",
  requireRole("VIEWER"),
  requireScope("tasks:read"),
  validate(boardQuerySchema),
  asyncHandler((req, res) => taskController.getBoard(req, res)),
);

// GET /api/v1/tasks/:id (Minimum role: VIEWER, Scope: tasks:read)
taskRouter.get(
  "/:id",
  requireRole("VIEWER"),
  requireScope("tasks:read"),
  validate(taskIdParamSchema),
  asyncHandler((req, res) => taskController.getTaskById(req, res)),
);

// PATCH /api/v1/tasks/:id (Minimum role: MEMBER, Scope: tasks:write, enforces Optimistic Locking)
taskRouter.patch(
  "/:id",
  requireRole("MEMBER"),
  requireScope("tasks:write"),
  validate(updateTaskSchema),
  asyncHandler((req, res) => taskController.updateTask(req, res)),
);

// DELETE /api/v1/tasks/:id (Minimum role: ADMIN, Scope: tasks:write)
taskRouter.delete(
  "/:id",
  requireRole("ADMIN"),
  requireScope("tasks:write"),
  validate(taskIdParamSchema),
  asyncHandler((req, res) => taskController.deleteTask(req, res)),
);

// GET /api/v1/tasks/:id/subtasks (Minimum role: VIEWER, Scope: tasks:read)
taskRouter.get(
  "/:id/subtasks",
  requireRole("VIEWER"),
  requireScope("tasks:read"),
  validate(taskIdParamSchema),
  asyncHandler((req, res) => taskController.getSubtasks(req, res)),
);

// GET /api/v1/tasks/:id/activity (Minimum role: VIEWER, Scope: tasks:read)
taskRouter.get(
  "/:id/activity",
  requireRole("VIEWER"),
  requireScope("tasks:read"),
  validate(listTaskActivityQuerySchema),
  asyncHandler((req, res) => taskController.listTaskActivity(req, res)),
);

// POST /api/v1/tasks/:id/relations (Minimum role: MEMBER, Scope: tasks:write)
taskRouter.post(
  "/:id/relations",
  requireRole("MEMBER"),
  requireScope("tasks:write"),
  validate(createTaskRelationSchema),
  asyncHandler((req, res) => taskController.createRelation(req, res)),
);

// GET /api/v1/tasks/:id/relations (Minimum role: VIEWER, Scope: tasks:read)
taskRouter.get(
  "/:id/relations",
  requireRole("VIEWER"),
  requireScope("tasks:read"),
  validate(taskIdParamSchema),
  asyncHandler((req, res) => taskController.listRelations(req, res)),
);

// DELETE /api/v1/tasks/:id/relations/:relationId (Minimum role: MEMBER, Scope: tasks:write)
taskRouter.delete(
  "/:id/relations/:relationId",
  requireRole("MEMBER"),
  requireScope("tasks:write"),
  validate(deleteTaskRelationSchema),
  asyncHandler((req, res) => taskController.deleteRelation(req, res)),
);

export { taskRouter };
