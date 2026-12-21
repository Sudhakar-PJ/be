import { type NextFunction, type Request, type Response, Router } from "express";
import {
  listAuditLogs,
  listAuditLogsSchema,
  type ListAuditLogsQuery,
} from "../audit/audit-log.listing";
import { ForbiddenError } from "../../lib/apiError";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireScope, requireUserSession } from "../../middleware/authenticate";
import { requireRole, requireTenant } from "../../middleware/tenant";
import { idempotency } from "../../middleware/idempotency";
import { validate } from "../../middleware/validate";
import { tenantController } from "./tenant.controller";
import {
  createInvitationSchema,
  createTenantSchema,
  memberParamsSchema,
  revokeInvitationParamsSchema,
  tenantIdParamsSchema,
  transferOwnershipSchema,
  updateMemberRoleSchema,
  updateSecurityPolicySchema,
  updateTenantSchema,
} from "./tenant.schema";

function bindTenantParam(req: Request, _res: Response, next: NextFunction): void {
  const paramId = req.params.id;
  const headerId = req.headers["x-tenant-id"];
  if (typeof headerId === "string" && paramId && headerId !== paramId) {
    throw new ForbiddenError("X-Tenant-ID does not match route workspace ID", "TENANT_MISMATCH");
  }
  if (paramId && !headerId) {
    req.headers["x-tenant-id"] = paramId;
  }
  next();
}

const tenantRouter = Router();
const invitationRouter = Router();

// Workspace CRUD
tenantRouter.post(
  "/",
  authenticate,
  requireUserSession,
  // A retried create after a lost response must not make a second workspace.
  idempotency({ required: false, scope: "user" }),
  validate(createTenantSchema),
  asyncHandler((req, res) => tenantController.create(req, res)),
);

tenantRouter.get(
  "/",
  authenticate,
  requireUserSession,
  asyncHandler((req, res) => tenantController.list(req, res)),
);

tenantRouter.get(
  "/:id",
  authenticate,
  requireUserSession,
  validate(tenantIdParamsSchema),
  bindTenantParam,
  requireTenant,
  asyncHandler((req, res) => tenantController.getById(req, res)),
);

tenantRouter.patch(
  "/:id",
  authenticate,
  requireUserSession,
  validate(updateTenantSchema),
  bindTenantParam,
  requireTenant,
  requireRole("ADMIN"),
  asyncHandler((req, res) => tenantController.update(req, res)),
);

// Invitations
tenantRouter.post(
  "/:id/invitations",
  authenticate,
  requireUserSession,
  validate(createInvitationSchema),
  bindTenantParam,
  requireTenant,
  requireRole("ADMIN"),
  asyncHandler((req, res) => tenantController.createInvitation(req, res)),
);

tenantRouter.get(
  "/:id/invitations",
  authenticate,
  requireUserSession,
  validate(tenantIdParamsSchema),
  bindTenantParam,
  requireTenant,
  requireRole("ADMIN"),
  asyncHandler((req, res) => tenantController.listInvitations(req, res)),
);

tenantRouter.post(
  "/:id/invitations/:inviteId/resend",
  authenticate,
  requireUserSession,
  validate(revokeInvitationParamsSchema),
  bindTenantParam,
  requireTenant,
  requireRole("ADMIN"),
  asyncHandler((req, res) => tenantController.resendInvitation(req, res)),
);

tenantRouter.delete(
  "/:id/invitations/:inviteId",
  authenticate,
  requireUserSession,
  validate(revokeInvitationParamsSchema),
  bindTenantParam,
  requireTenant,
  requireRole("ADMIN"),
  asyncHandler((req, res) => tenantController.revokeInvitation(req, res)),
);

// Members & Ownership
tenantRouter.get(
  "/:id/members",
  authenticate,
  // Signed-in people, and tokens with members:read (bound to their own workspace).
  requireScope("members:read"),
  validate(tenantIdParamsSchema),
  bindTenantParam,
  requireTenant,
  asyncHandler((req, res) => tenantController.listMembers(req, res)),
);

tenantRouter.get(
  "/:id/audit-logs",
  authenticate,
  requireUserSession,
  validate(listAuditLogsSchema),
  bindTenantParam,
  requireTenant,
  requireRole("ADMIN"),
  asyncHandler(async (req, res) => {
    const page = await listAuditLogs(req.tenant!.id, req.query as unknown as ListAuditLogsQuery);
    res.status(200).json({ status: "success", data: page });
  }),
);

tenantRouter.patch(
  "/:id/security",
  authenticate,
  requireUserSession,
  validate(updateSecurityPolicySchema),
  bindTenantParam,
  requireTenant,
  requireRole("OWNER"),
  asyncHandler((req, res) => tenantController.updateSecurityPolicy(req, res)),
);

tenantRouter.patch(
  "/:id/members/:userId",
  authenticate,
  requireUserSession,
  validate(updateMemberRoleSchema),
  bindTenantParam,
  requireTenant,
  requireRole("OWNER"),
  asyncHandler((req, res) => tenantController.updateMemberRole(req, res)),
);

// Owners remove anyone; any member can remove themselves (leave). The controller checks.
tenantRouter.delete(
  "/:id/members/:userId",
  authenticate,
  requireUserSession,
  validate(memberParamsSchema),
  bindTenantParam,
  requireTenant,
  requireRole("VIEWER"),
  asyncHandler((req, res) => tenantController.removeMember(req, res)),
);

tenantRouter.post(
  "/:id/transfer-ownership",
  authenticate,
  requireUserSession,
  validate(transferOwnershipSchema),
  bindTenantParam,
  requireTenant,
  requireRole("OWNER"),
  asyncHandler((req, res) => tenantController.transferOwnership(req, res)),
);

// Public invitation preview & authenticated acceptance
invitationRouter.get(
  "/:token",
  asyncHandler((req, res) => tenantController.previewInvitation(req, res)),
);

invitationRouter.post(
  "/:token/accept",
  authenticate,
  requireUserSession,
  asyncHandler((req, res) => tenantController.acceptInvitation(req, res)),
);

tenantRouter.post(
  "/:id/export",
  authenticate,
  requireUserSession,
  validate(tenantIdParamsSchema),
  bindTenantParam,
  requireTenant,
  requireRole("OWNER"),
  asyncHandler((req, res) => tenantController.exportWorkspace(req, res)),
);

export { tenantRouter, invitationRouter };
