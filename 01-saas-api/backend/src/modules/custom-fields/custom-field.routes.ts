import { Router } from "express";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireScope } from "../../middleware/authenticate";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { validate } from "../../middleware/validate";
import { customFieldController } from "./custom-field.controller";
import {
  createCustomFieldSchema,
  customFieldIdParamSchema,
  listCustomFieldsQuerySchema,
  updateCustomFieldSchema,
} from "./custom-field.schema";

const customFieldRouter = Router();

customFieldRouter.use(authenticate, requireTenant);

customFieldRouter.post(
  "/",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(createCustomFieldSchema),
  asyncHandler((req, res) => customFieldController.create(req, res)),
);

customFieldRouter.get(
  "/",
  requireRole("VIEWER"),
  requireScope("projects:read"),
  validate(listCustomFieldsQuerySchema),
  asyncHandler((req, res) => customFieldController.list(req, res)),
);

customFieldRouter.patch(
  "/:id",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(updateCustomFieldSchema),
  asyncHandler((req, res) => customFieldController.update(req, res)),
);

customFieldRouter.delete(
  "/:id",
  requireRole("ADMIN"),
  requireScope("projects:write"),
  validate(customFieldIdParamSchema),
  asyncHandler((req, res) => customFieldController.remove(req, res)),
);

export { customFieldRouter };
