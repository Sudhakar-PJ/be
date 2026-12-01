import { Router } from "express";
import { asyncHandler } from "../../lib/asyncHandler";

import { authenticate, requireUserSession } from "../../middleware/authenticate";
import { idempotency } from "../../middleware/idempotency";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { validate } from "../../middleware/validate";
import { patController } from "./pat.controller";
import { createPatRequestSchema, patIdParamRequestSchema } from "./pat.schema";
import { paginationQuerySchema } from "../../lib/pagination";

const patRouter = Router();

// Guard all PAT routes with authentication, tenant verification, and session check
patRouter.use(authenticate, requireTenant, requireUserSession);

// POST /api/v1/pats (Minimum role: MEMBER, with Redis Idempotency)
patRouter.post(
  "/",
  requireRole("MEMBER"),
  idempotency({ required: false }),
  validate(createPatRequestSchema),
  asyncHandler((req, res) => patController.createPat(req, res)),
);

// GET /api/v1/pats (Minimum role: VIEWER)
patRouter.get(
  "/",
  requireRole("VIEWER"),
  validate(paginationQuerySchema),
  asyncHandler((req, res) => patController.listPats(req, res)),
);

// GET /api/v1/pats/:id (Minimum role: VIEWER)
patRouter.get(
  "/:id",
  requireRole("VIEWER"),
  validate(patIdParamRequestSchema),
  asyncHandler((req, res) => patController.getPatById(req, res)),
);

// DELETE /api/v1/pats/:id (Minimum role: MEMBER)
patRouter.delete(
  "/:id",
  requireRole("MEMBER"),
  validate(patIdParamRequestSchema),
  asyncHandler((req, res) => patController.revokePat(req, res)),
);

export { patRouter };
