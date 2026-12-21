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
  // The response carries the raw token: keep the outcome, never the body.
  idempotency({ required: false, storeBody: false }),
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

// DELETE /api/v1/pats/:id (Any role: the service lets the token's owner revoke it, and
// owners and admins revoke anyone's. Someone lowered to VIEWER can still revoke their own.)
patRouter.delete(
  "/:id",
  requireRole("VIEWER"),
  validate(patIdParamRequestSchema),
  asyncHandler((req, res) => patController.revokePat(req, res)),
);

export { patRouter };
