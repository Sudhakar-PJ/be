// Target file: 01-saas-api/backend/src/modules/projects/project.routes.ts

import { Router } from "express";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireScope } from "../../middleware/authenticate";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { validate } from "../../middleware/validate";
import { projectController } from "./project.controller";
import { createProjectSchema, projectIdParamSchema, updateProjectSchema } from "./project.schema";

const projectRouter = Router();

// 1. Guard all project routes: requires valid JWT/PAT & valid tenant membership
projectRouter.use(authenticate, requireTenant);

// POST /api/v1/projects (Minimum role: MEMBER, Scope: projects:write)
projectRouter.post(
  "/",
  requireRole("MEMBER"),
  requireScope("projects:write"),
  validate(createProjectSchema),
  asyncHandler((req, res) => projectController.createProject(req, res)),
);

// GET /api/v1/projects (Minimum role: VIEWER, Scope: projects:read)
projectRouter.get(
  "/",
  requireRole("VIEWER"),
  requireScope("projects:read"),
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

export { projectRouter };
