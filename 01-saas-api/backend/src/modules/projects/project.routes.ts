// Target file: 01-saas-api/backend/src/modules/projects/project.routes.ts

import { Router } from "express";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireScope } from "../../middleware/authenticate";
import { idempotency } from "../../middleware/idempotency";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { validate } from "../../middleware/validate";
import { projectController } from "./project.controller";
import {
  addProjectMemberSchema,
  createProjectSchema,
  projectIdParamSchema,
  projectMemberParamsSchema,
  updateProjectSchema,
} from "./project.schema";
import { paginationQuerySchema } from "../../lib/pagination";

const projectRouter = Router();

// 1. Guard all project routes: requires valid JWT/PAT & valid tenant membership
projectRouter.use(authenticate, requireTenant);

// POST /api/v1/projects (Minimum role: MEMBER, Scope: projects:write, with Redis Idempotency)
projectRouter.post(
  "/",
  requireRole("MEMBER"),
  requireScope("projects:write"),
  idempotency({ required: false }),
  validate(createProjectSchema),
  asyncHandler((req, res) => projectController.createProject(req, res)),
);

// GET /api/v1/projects (Minimum role: VIEWER, Scope: projects:read)
projectRouter.get(
  "/",
  requireRole("VIEWER"),
  requireScope("projects:read"),
  validate(paginationQuerySchema),
  asyncHandler((req, res) => projectController.listProjects(req, res)),
);

// GET /api/v1/projects/:id (Minimum role: VIEWER, Scope: projects:read)
projectRouter.get(
  "/:id",
  requireRole("VIEWER"),
  requireScope("projects:read"),
  validate(projectIdParamSchema),
  asyncHandler((req, res) => projectController.getProjectById(req, res)),
);

// PATCH /api/v1/projects/:id (Minimum role: MEMBER, Scope: projects:write)
projectRouter.patch(
  "/:id",
  requireRole("MEMBER"),
  requireScope("projects:write"),
  validate(updateProjectSchema),
  asyncHandler((req, res) => projectController.updateProject(req, res)),
);

// DELETE /api/v1/projects/:id (Minimum role: ADMIN, Scope: projects:write)
projectRouter.delete(
  "/:id",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(projectIdParamSchema),
  asyncHandler((req, res) => projectController.deleteProject(req, res)),
);

projectRouter.get(
  "/:id/members",
  requireRole("VIEWER"),
  requireScope("projects:read"),
  validate(projectIdParamSchema),
  asyncHandler((req, res) => projectController.listMembers(req, res)),
);

projectRouter.post(
  "/:id/members",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(addProjectMemberSchema),
  asyncHandler((req, res) => projectController.addMember(req, res)),
);

projectRouter.delete(
  "/:id/members/:userId",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(projectMemberParamsSchema),
  asyncHandler((req, res) => projectController.removeMember(req, res)),
);

projectRouter.post(
  "/:id/archive",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(projectIdParamSchema),
  asyncHandler((req, res) => projectController.archiveProject(req, res)),
);

projectRouter.post(
  "/:id/unarchive",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(projectIdParamSchema),
  asyncHandler((req, res) => projectController.unarchiveProject(req, res)),
);

export { projectRouter };
