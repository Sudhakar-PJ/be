import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
  type RouteConfig,
} from "@asteasolutions/zod-to-openapi";
import { z, type AnyZodObject, type ZodTypeAny } from "zod";
import { paginationQuerySchema } from "../lib/pagination";
import {
  disableTotpSchema,
  enableTotpSchema,
  forgotPasswordSchema,
  loginSchema,
  reauthOnlySchema,
  resendVerificationSchema,
  resetPasswordSchema,
  signupSchema,
  verifyEmailSchema,
  verifyMfaSchema,
} from "../modules/auth/auth.schemas";
import {
  createCustomFieldSchema,
  customFieldIdParamSchema,
  listCustomFieldsQuerySchema,
} from "../modules/custom-fields/custom-field.schema";
import { createPatRequestSchema, patIdParamRequestSchema } from "../modules/pats/pat.schema";
import {
  addProjectMemberSchema,
  createProjectSchema,
  projectIdParamSchema,
  projectMemberParamsSchema,
  updateProjectSchema,
} from "../modules/projects/project.schema";
import {
  createTaskRelationSchema,
  deleteTaskRelationSchema,
} from "../modules/tasks/task-relation.schema";
import {
  createTaskSchema,
  listTaskActivityQuerySchema,
  listTasksQuerySchema,
  taskIdParamSchema,
  updateTaskSchema,
} from "../modules/tasks/task.schema";
import {
  createInvitationSchema,
  createTenantSchema,
  memberParamsSchema,
  revokeInvitationParamsSchema,
  tenantIdParamsSchema,
  transferOwnershipSchema,
  updateMemberRoleSchema,
  updateTenantSchema,
} from "../modules/tenants/tenant.schema";
import {
  anonymizeAccountSchema,
  changePasswordSchema,
  revokeOtherSessionsSchema,
  revokeSessionParamsSchema,
  updateProfileSchema,
} from "../modules/users/user.schema";
import {
  createWebhookRequestSchema,
  listWebhookDeliveriesRequestSchema,
  updateWebhookRequestSchema,
  webhookIdParamRequestSchema,
} from "../modules/webhooks/webhook.schema";

extendZodWithOpenApi(z);

const registry = new OpenAPIRegistry();

const bearerAuth = registry.registerComponent("securitySchemes", "BearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "JWT or PAT (pat_live_...)",
});

// RFC 7807 problem details, as written by middleware/errorHandler.ts.
const problemDetails = registry.register(
  "ProblemDetails",
  z.object({
    type: z.string().optional(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string().optional(),
    instance: z.string().optional(),
    code: z.string().openapi({ example: "VALIDATION_ERROR" }),
    correlationId: z.string(),
    errors: z
      .array(z.object({ field: z.string(), message: z.string() }))
      .optional()
      .openapi({ description: "Field-level errors (validation failures only)" }),
  }),
);

// ---------------------------------------------------------------------------------------
// Helper: every route is described by its real request schema (the same one passed to the
// `validate()` middleware), how it authenticates, and which role / PAT scope it needs.
// ---------------------------------------------------------------------------------------

type Role = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

/**
 * - public:    no authentication
 * - user:      a user's JWT session (PATs are rejected)
 * - auth:      a JWT or a PAT, no workspace context
 * - tenant:    JWT or PAT, workspace chosen by the X-Tenant-ID header
 * - workspace: JWT session, workspace taken from the {id} path parameter
 */
type AuthMode = "public" | "user" | "auth" | "tenant" | "workspace";

interface Op {
  method: "get" | "post" | "patch" | "put" | "delete";
  path: string;
  tag: string;
  summary: string;
  description?: string;
  auth: AuthMode;
  /** The request schema given to `validate()`: an object with body / params / query keys. */
  schema?: AnyZodObject;
  /** Path params for routes that are not validated by a shared schema. */
  params?: AnyZodObject;
  role?: Role;
  scope?: string;
  idempotent?: boolean;
  success: [code: 200 | 201 | 204 | 302, description: string];
  errors?: Record<number, string>;
}

const tenantHeader = z.object({
  "X-Tenant-ID": z.string().uuid().openapi({
    description:
      "Workspace (tenant) ID. Required for JWTs; a PAT is already bound to one workspace.",
  }),
});
const idempotencyHeader = z.object({
  "Idempotency-Key": z.string().optional().openapi({
    description:
      "Optional. Retrying with the same key returns the original response instead of creating a duplicate.",
  }),
});

function shapeOf(schema: AnyZodObject | undefined): Record<string, ZodTypeAny> {
  return (schema?.shape as Record<string, ZodTypeAny> | undefined) ?? {};
}

function describeAccess(o: Op): string | undefined {
  const parts: string[] = [];
  if (o.auth === "user" || o.auth === "workspace")
    parts.push("Requires a user session (JWT); PATs are rejected.");
  if (o.role) parts.push(`Minimum workspace role: **${o.role}**.`);
  if (o.scope) parts.push(`PAT scope: \`${o.scope}\`.`);
  return parts.length ? parts.join(" ") : undefined;
}

function problem(description: string) {
  return { description, content: { "application/problem+json": { schema: problemDetails } } };
}

function op(o: Op): void {
  const shape = shapeOf(o.schema);
  const params = (shape.params as AnyZodObject | undefined) ?? o.params;
  const query = shape.query as AnyZodObject | undefined;
  const body = shape.body;

  const headerParts: AnyZodObject[] = [];
  if (o.auth === "tenant") headerParts.push(tenantHeader);
  if (o.idempotent) headerParts.push(idempotencyHeader);
  const headers = headerParts.reduce<AnyZodObject | undefined>(
    (acc, h) => (acc ? acc.merge(h) : h),
    undefined,
  );

  const responses: RouteConfig["responses"] = {
    [o.success[0]]: { description: o.success[1] },
  };
  if (body || query || params)
    responses[422] = problem("Request validation failed (VALIDATION_ERROR)");
  if (o.auth !== "public") responses[401] = problem("Missing, invalid or expired credentials");
  if (o.auth === "tenant") responses[400] = problem("Missing X-Tenant-ID header");
  if (o.role || o.scope || o.auth === "tenant" || o.auth === "workspace") {
    responses[403] = problem("Not a member of the workspace, role too low, or PAT scope missing");
  }
  if (params) responses[404] = problem("Resource not found (or not visible to this workspace)");
  responses[429] = problem("Rate limit exceeded; see the Retry-After header");
  for (const [code, description] of Object.entries(o.errors ?? {})) {
    responses[Number(code)] = problem(description);
  }

  const access = describeAccess(o);
  const description = [o.description, access].filter(Boolean).join("\n\n");
  registry.registerPath({
    method: o.method,
    path: o.path,
    tags: [o.tag],
    summary: o.summary,
    ...(description ? { description } : {}),
    security: o.auth === "public" ? [] : [{ [bearerAuth.name]: [] }],
    request: {
      ...(params ? { params } : {}),
      ...(query ? { query } : {}),
      ...(headers ? { headers } : {}),
      ...(body ? { body: { content: { "application/json": { schema: body } } } } : {}),
    },
    responses,
  });
}

const V1 = "/api/v1";

// ---------------------------------------------------------------------------------------
// Health & discovery
// ---------------------------------------------------------------------------------------
op({
  method: "get",
  path: `${V1}/health`,
  tag: "Health",
  summary: "Shallow liveness check (no dependency calls)",
  auth: "public",
  success: [200, "Process is up"],
});
op({
  method: "get",
  path: `${V1}/health/live`,
  tag: "Health",
  summary: "Liveness probe",
  auth: "public",
  success: [200, "Process is alive"],
});
op({
  method: "get",
  path: `${V1}/health/ready`,
  tag: "Health",
  summary: "Readiness probe with PostgreSQL and Redis status",
  auth: "public",
  success: [200, "Ready to serve traffic"],
  errors: { 503: "Not ready (shutting down, event loop saturated, or a required dependency down)" },
});
op({
  method: "get",
  path: `${V1}/ready`,
  tag: "Health",
  summary: "Readiness probe (alias of /api/v1/health/ready)",
  auth: "public",
  success: [200, "Ready to serve traffic"],
  errors: { 503: "Not ready" },
});
op({
  method: "get",
  path: "/.well-known/jwks.json",
  tag: "Health",
  summary: "Public JSON Web Key Set for verifying access tokens (RS256)",
  auth: "public",
  success: [200, "JWKS with the current (and, during rotation, previous) public key"],
});
op({
  method: "get",
  path: "/openapi.json",
  tag: "Health",
  summary: "This OpenAPI 3.1 document",
  auth: "public",
  success: [200, "OpenAPI document"],
});

// ---------------------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------------------
op({
  method: "post",
  path: `${V1}/auth/signup`,
  tag: "Auth",
  summary: "Create an account",
  description:
    "Returns an access token in the body and sets the refresh token as an HttpOnly cookie (path /api/v1/auth). Sends a verification email.",
  auth: "public",
  schema: signupSchema,
  success: [201, "Account created; access token issued"],
  errors: { 409: "Email already registered" },
});
op({
  method: "post",
  path: `${V1}/auth/login`,
  tag: "Auth",
  summary: "Log in with email and password",
  description:
    "Returns an access token and sets the refresh cookie, or `mfaRequired: true` with a challenge token when TOTP is enabled (finish with POST /auth/mfa/verify).",
  auth: "public",
  schema: loginSchema,
  success: [200, "Logged in, or MFA challenge issued"],
  errors: { 401: "Invalid email or password" },
});
op({
  method: "post",
  path: `${V1}/auth/refresh`,
  tag: "Auth",
  summary: "Rotate the refresh token and issue a new access token",
  description:
    "Reads the HttpOnly refresh cookie. Reusing an already-rotated refresh token revokes the whole session family.",
  auth: "public",
  success: [200, "New access token; refresh cookie rotated"],
  errors: { 401: "Missing, invalid, expired or reused refresh token" },
});
op({
  method: "post",
  path: `${V1}/auth/logout`,
  tag: "Auth",
  summary: "Revoke the current session and clear the refresh cookie",
  auth: "public",
  success: [200, "Logged out"],
});
op({
  method: "post",
  path: `${V1}/auth/resend-verification`,
  tag: "Auth",
  summary: "Resend the email-verification link",
  description: "Always succeeds, so it cannot be used to discover which emails are registered.",
  auth: "public",
  schema: resendVerificationSchema,
  success: [200, "If the account exists and is unverified, an email was sent"],
});
op({
  method: "post",
  path: `${V1}/auth/verify-email`,
  tag: "Auth",
  summary: "Verify an email address with the token from the email",
  auth: "public",
  schema: verifyEmailSchema,
  success: [200, "Email verified"],
  errors: { 400: "Token invalid or expired" },
});
op({
  method: "post",
  path: `${V1}/auth/forgot-password`,
  tag: "Auth",
  summary: "Request a password-reset email",
  description: "Always succeeds, so it cannot be used to discover which emails are registered.",
  auth: "public",
  schema: forgotPasswordSchema,
  success: [200, "If the account exists, a reset email was sent"],
});
op({
  method: "post",
  path: `${V1}/auth/reset-password`,
  tag: "Auth",
  summary: "Set a new password with a reset token",
  description: "Revokes every active session and access token of the user.",
  auth: "public",
  schema: resetPasswordSchema,
  success: [200, "Password reset"],
  errors: { 400: "Token invalid or expired" },
});

// MFA
op({
  method: "post",
  path: `${V1}/auth/mfa/verify`,
  tag: "MFA",
  summary: "Complete an MFA login with a TOTP code or backup code",
  auth: "public",
  schema: verifyMfaSchema,
  success: [200, "Logged in; access token issued and refresh cookie set"],
  errors: { 401: "Invalid or expired challenge, or wrong code" },
});
op({
  method: "post",
  path: `${V1}/auth/mfa/totp/setup`,
  tag: "MFA",
  summary: "Start TOTP enrolment (returns the secret and otpauth URI)",
  description: "Re-authentication: password users must send `currentPassword`.",
  auth: "user",
  schema: reauthOnlySchema,
  success: [200, "TOTP secret generated; not active until enabled"],
  errors: { 403: "REAUTH_REQUIRED" },
});
op({
  method: "post",
  path: `${V1}/auth/mfa/totp/enable`,
  tag: "MFA",
  summary: "Confirm TOTP enrolment with a code; returns backup codes",
  auth: "user",
  schema: enableTotpSchema,
  success: [200, "TOTP enabled; one-time backup codes returned"],
  errors: {
    400: "MFA_NOT_SETUP or MFA_ALREADY_ENABLED",
    401: "INVALID_MFA_CODE",
    403: "REAUTH_REQUIRED",
  },
});
op({
  method: "post",
  path: `${V1}/auth/mfa/totp/disable`,
  tag: "MFA",
  summary: "Disable TOTP",
  auth: "user",
  schema: disableTotpSchema,
  success: [200, "TOTP disabled"],
  errors: { 403: "REAUTH_REQUIRED" },
});
op({
  method: "post",
  path: `${V1}/auth/mfa/backup-codes/generate`,
  tag: "MFA",
  summary: "Regenerate backup codes (invalidates the old ones)",
  description: "Re-authentication: password users must send `currentPassword`.",
  auth: "user",
  schema: reauthOnlySchema,
  success: [200, "New one-time backup codes returned"],
  errors: { 403: "REAUTH_REQUIRED" },
});

// SSO
const oidcProviderParams = z.object({ provider: z.enum(["google", "microsoft"]) });
op({
  method: "get",
  path: `${V1}/auth/oidc/{provider}`,
  tag: "SSO",
  summary: "Start an OpenID Connect sign-in (PKCE)",
  description: "Only providers with both a client ID and secret configured are enabled.",
  auth: "public",
  params: oidcProviderParams,
  success: [200, "Authorization URL to send the browser to"],
  errors: { 400: "OIDC_PROVIDER_NOT_CONFIGURED" },
});
op({
  method: "get",
  path: `${V1}/auth/oidc/{provider}/callback`,
  tag: "SSO",
  summary: "OpenID Connect callback: links or creates the account and signs in",
  auth: "public",
  params: oidcProviderParams,
  success: [200, "Signed in; access token issued and refresh cookie set"],
  errors: {
    400: "OIDC_PROVIDER_NOT_CONFIGURED",
    401: "Invalid or expired state, failed code exchange, or invalid ID token",
    403: "Account cannot be linked or signed in via SSO",
  },
});

// ---------------------------------------------------------------------------------------
// Users (the signed-in account)
// ---------------------------------------------------------------------------------------
op({
  method: "get",
  path: `${V1}/users/me`,
  tag: "Users",
  summary: "Get the signed-in user's profile",
  auth: "user",
  success: [200, "Profile"],
});
op({
  method: "patch",
  path: `${V1}/users/me`,
  tag: "Users",
  summary: "Update the signed-in user's profile",
  auth: "user",
  schema: updateProfileSchema,
  success: [200, "Profile updated"],
});
op({
  method: "post",
  path: `${V1}/users/me/change-password`,
  tag: "Users",
  summary: "Change password (requires the current password)",
  description: "Revokes the user's other sessions.",
  auth: "user",
  schema: changePasswordSchema,
  success: [200, "Password changed"],
  errors: { 401: "Current password is incorrect" },
});
op({
  method: "get",
  path: `${V1}/users/me/sessions`,
  tag: "Users",
  summary: "List the user's active sessions (devices)",
  auth: "user",
  success: [200, "Active sessions; the current one is flagged"],
});
op({
  method: "get",
  path: `${V1}/users/me/security-events`,
  tag: "Users",
  summary: "Account security log (logins, failed logins, password and MFA changes)",
  description:
    "Newest first, keyset-paginated: pass `pageInfo.endCursor` as `cursor` for the next page.",
  auth: "user",
  schema: paginationQuerySchema,
  success: [200, "Security events and pageInfo"],
});
op({
  method: "delete",
  path: `${V1}/users/me/sessions/other`,
  tag: "Users",
  summary: "Sign out of every other session",
  auth: "user",
  schema: revokeOtherSessionsSchema,
  success: [200, "Other sessions revoked"],
  errors: { 403: "REAUTH_REQUIRED" },
});
op({
  method: "delete",
  path: `${V1}/users/me/sessions/{id}`,
  tag: "Users",
  summary: "Revoke one session",
  auth: "user",
  schema: revokeSessionParamsSchema,
  success: [204, "Session revoked"],
});

// Kept from the original spec: GDPR erasure.
op({
  method: "post",
  path: `${V1}/users/me/anonymize`,
  tag: "Compliance & Retention",
  summary: "GDPR Right to Erasure: anonymize user PII while preserving audit hash chains",
  description: "Re-authentication: password users must send `currentPassword`.",
  auth: "user",
  schema: anonymizeAccountSchema,
  success: [200, "Account anonymized"],
  errors: { 409: "SOLE_OWNER_CANNOT_ANONYMIZE", 403: "REAUTH_REQUIRED" },
});

// ---------------------------------------------------------------------------------------
// Workspaces (tenants), members & invitations
// ---------------------------------------------------------------------------------------
op({
  method: "post",
  path: `${V1}/tenants`,
  tag: "Workspaces",
  summary: "Create a workspace (the creator becomes OWNER)",
  auth: "user",
  schema: createTenantSchema,
  success: [201, "Workspace created"],
  errors: { 409: "Slug already taken" },
});
op({
  method: "get",
  path: `${V1}/tenants`,
  tag: "Workspaces",
  summary: "List the workspaces the user belongs to",
  auth: "user",
  success: [200, "Workspaces with the user's role in each"],
});
op({
  method: "get",
  path: `${V1}/tenants/{id}`,
  tag: "Workspaces",
  summary: "Get a workspace",
  auth: "workspace",
  schema: tenantIdParamsSchema,
  success: [200, "Workspace"],
});
op({
  method: "patch",
  path: `${V1}/tenants/{id}`,
  tag: "Workspaces",
  summary: "Update workspace settings",
  auth: "workspace",
  role: "ADMIN",
  schema: updateTenantSchema,
  success: [200, "Workspace updated"],
});
op({
  method: "post",
  path: `${V1}/tenants/{id}/export`,
  tag: "Compliance & Retention",
  summary: "Export all workspace data (GDPR data portability), streamed as JSON",
  auth: "workspace",
  role: "OWNER",
  schema: tenantIdParamsSchema,
  success: [200, "Streaming JSON export"],
});
op({
  method: "post",
  path: `${V1}/tenants/{id}/invitations`,
  tag: "Workspaces",
  summary: "Invite someone by email",
  description:
    "The response contains `inviteToken` exactly once; only its hash is stored. An email with the link is sent.",
  auth: "workspace",
  role: "ADMIN",
  schema: createInvitationSchema,
  success: [201, "Invitation created"],
  errors: { 409: "A pending invitation for this email already exists" },
});
op({
  method: "get",
  path: `${V1}/tenants/{id}/invitations`,
  tag: "Workspaces",
  summary: "List pending invitations",
  auth: "workspace",
  role: "ADMIN",
  schema: tenantIdParamsSchema,
  success: [200, "Pending invitations"],
});
op({
  method: "delete",
  path: `${V1}/tenants/{id}/invitations/{inviteId}`,
  tag: "Workspaces",
  summary: "Revoke a pending invitation",
  auth: "workspace",
  role: "ADMIN",
  schema: revokeInvitationParamsSchema,
  success: [204, "Invitation revoked"],
});
op({
  method: "get",
  path: `${V1}/tenants/{id}/members`,
  tag: "Workspaces",
  summary: "List workspace members and their roles",
  auth: "workspace",
  schema: tenantIdParamsSchema,
  success: [200, "Members"],
});
op({
  method: "patch",
  path: `${V1}/tenants/{id}/members/{userId}`,
  tag: "Workspaces",
  summary: "Change a member's role",
  auth: "workspace",
  role: "OWNER",
  schema: updateMemberRoleSchema,
  success: [200, "Role changed"],
  errors: { 409: "LAST_OWNER (would leave the workspace without an owner)" },
});
op({
  method: "delete",
  path: `${V1}/tenants/{id}/members/{userId}`,
  tag: "Workspaces",
  summary: "Remove a member",
  auth: "workspace",
  role: "OWNER",
  schema: memberParamsSchema,
  success: [204, "Member removed"],
  errors: { 409: "LAST_OWNER (cannot remove the last owner)" },
});
op({
  method: "post",
  path: `${V1}/tenants/{id}/transfer-ownership`,
  tag: "Workspaces",
  summary: "Transfer workspace ownership to another member",
  auth: "workspace",
  role: "OWNER",
  schema: transferOwnershipSchema,
  success: [200, "Ownership transferred"],
  errors: { 400: "INVALID_TRANSFER (cannot transfer to yourself)" },
});

const inviteTokenParams = z.object({ token: z.string().min(1) });
op({
  method: "get",
  path: `${V1}/invitations/{token}`,
  tag: "Workspaces",
  summary: "Preview an invitation (workspace name, role, invited email)",
  auth: "public",
  params: inviteTokenParams,
  success: [200, "Invitation preview"],
  errors: { 404: "INVALID_INVITATION (unknown, revoked or expired)" },
});
op({
  method: "post",
  path: `${V1}/invitations/{token}/accept`,
  tag: "Workspaces",
  summary: "Accept an invitation and join the workspace",
  description: "The signed-in user's email must be verified and must match the invited email.",
  auth: "user",
  params: inviteTokenParams,
  success: [200, "Joined the workspace"],
  errors: {
    400: "INVALID_INVITATION (revoked or expired)",
    403: "EMAIL_NOT_VERIFIED or INVITATION_EMAIL_MISMATCH",
    409: "INVITATION_ALREADY_USED",
  },
});

// ---------------------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------------------
op({
  method: "post",
  path: `${V1}/projects`,
  tag: "Projects",
  summary: "Create a project",
  auth: "tenant",
  role: "MEMBER",
  scope: "projects:write",
  idempotent: true,
  schema: createProjectSchema,
  success: [201, "Project created"],
  errors: { 409: "Project key already used in this workspace" },
});
op({
  method: "get",
  path: `${V1}/projects`,
  tag: "Projects",
  summary: "List projects (keyset pagination)",
  auth: "tenant",
  role: "VIEWER",
  scope: "projects:read",
  schema: paginationQuerySchema,
  success: [200, "Projects and pageInfo"],
});
op({
  method: "get",
  path: `${V1}/projects/{id}`,
  tag: "Projects",
  summary: "Get a project",
  auth: "tenant",
  role: "VIEWER",
  scope: "projects:read",
  schema: projectIdParamSchema,
  success: [200, "Project"],
});
op({
  method: "patch",
  path: `${V1}/projects/{id}`,
  tag: "Projects",
  summary: "Update a project",
  auth: "tenant",
  role: "MEMBER",
  scope: "projects:write",
  schema: updateProjectSchema,
  success: [200, "Project updated"],
});
op({
  method: "delete",
  path: `${V1}/projects/{id}`,
  tag: "Projects",
  summary: "Soft-delete a project (restorable from the trash for 30 days)",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:write",
  schema: projectIdParamSchema,
  success: [204, "Project moved to the trash"],
});
op({
  method: "post",
  path: `${V1}/projects/{id}/archive`,
  tag: "Projects",
  summary: "Archive a project (read-only, hidden from default lists)",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:write",
  schema: projectIdParamSchema,
  success: [200, "Project archived"],
});
op({
  method: "post",
  path: `${V1}/projects/{id}/unarchive`,
  tag: "Projects",
  summary: "Unarchive a project",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:write",
  schema: projectIdParamSchema,
  success: [200, "Project unarchived"],
});
op({
  method: "get",
  path: `${V1}/projects/{id}/members`,
  tag: "Projects",
  summary: "List project members",
  auth: "tenant",
  role: "VIEWER",
  scope: "projects:read",
  schema: projectIdParamSchema,
  success: [200, "Project members"],
});
op({
  method: "post",
  path: `${V1}/projects/{id}/members`,
  tag: "Projects",
  summary: "Add a workspace member to a project",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:write",
  schema: addProjectMemberSchema,
  success: [201, "Member added (no-op if already a member)"],
  errors: { 400: "INVALID_PROJECT_MEMBER (user is not in this workspace)" },
});
op({
  method: "delete",
  path: `${V1}/projects/{id}/members/{userId}`,
  tag: "Projects",
  summary: "Remove a member from a project",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:write",
  schema: projectMemberParamsSchema,
  success: [204, "Member removed"],
});

// ---------------------------------------------------------------------------------------
// Tasks & issues
// ---------------------------------------------------------------------------------------
op({
  method: "post",
  path: `${V1}/tasks`,
  tag: "Tasks",
  summary: "Create a task, epic, bug, or subtask",
  auth: "tenant",
  role: "MEMBER",
  scope: "tasks:write",
  idempotent: true,
  schema: createTaskSchema,
  success: [201, "Task created"],
  errors: { 400: "Custom-field value invalid or parent in another project" },
});
op({
  method: "get",
  path: `${V1}/tasks`,
  tag: "Tasks",
  summary: "List tasks with keyset pagination, FTS, and custom-field GIN filtering",
  auth: "tenant",
  role: "VIEWER",
  scope: "tasks:read",
  schema: listTasksQuerySchema,
  success: [200, "Paginated tasks"],
});
op({
  method: "get",
  path: `${V1}/tasks/{id}`,
  tag: "Tasks",
  summary: "Get a task (returns an ETag for If-Match updates)",
  auth: "tenant",
  role: "VIEWER",
  scope: "tasks:read",
  schema: taskIdParamSchema,
  success: [200, "Task"],
});
op({
  method: "patch",
  path: `${V1}/tasks/{id}`,
  tag: "Tasks",
  summary: "Update a task with Optimistic Concurrency Control (version or If-Match ETag)",
  auth: "tenant",
  role: "MEMBER",
  scope: "tasks:write",
  schema: updateTaskSchema,
  success: [200, "Task updated"],
  errors: {
    409: "Version conflict, circular hierarchy, or open subtasks exist",
    412: "If-Match ETag precondition failed",
  },
});
op({
  method: "delete",
  path: `${V1}/tasks/{id}`,
  tag: "Tasks",
  summary: "Soft-delete a task (restorable from the trash for 30 days)",
  auth: "tenant",
  role: "ADMIN",
  scope: "tasks:write",
  schema: taskIdParamSchema,
  success: [204, "Task moved to the trash"],
});
op({
  method: "get",
  path: `${V1}/tasks/{id}/subtasks`,
  tag: "Tasks",
  summary: "List direct subtasks and recursive descendant progress rollup",
  auth: "tenant",
  role: "VIEWER",
  scope: "tasks:read",
  schema: taskIdParamSchema,
  success: [200, "Subtasks and progress summary"],
});
op({
  method: "get",
  path: `${V1}/tasks/{id}/activity`,
  tag: "Tasks",
  summary: "Get keyset-paginated field-level changelog and @mention activity",
  auth: "tenant",
  role: "VIEWER",
  scope: "tasks:read",
  schema: listTaskActivityQuerySchema,
  success: [200, "Paginated task activity"],
});
op({
  method: "post",
  path: `${V1}/tasks/{id}/relations`,
  tag: "Tasks",
  summary: "Create a dependency or link with DAG blocker cycle detection",
  auth: "tenant",
  role: "MEMBER",
  scope: "tasks:write",
  schema: createTaskRelationSchema,
  success: [201, "Relation created"],
  errors: { 400: "CIRCULAR_DEPENDENCY_DETECTED", 409: "Relation already exists" },
});
op({
  method: "get",
  path: `${V1}/tasks/{id}/relations`,
  tag: "Tasks",
  summary: "List a task's dependencies and links (both directions)",
  auth: "tenant",
  role: "VIEWER",
  scope: "tasks:read",
  schema: taskIdParamSchema,
  success: [200, "Relations"],
});
op({
  method: "delete",
  path: `${V1}/tasks/{id}/relations/{relationId}`,
  tag: "Tasks",
  summary: "Remove a dependency or link",
  auth: "tenant",
  role: "MEMBER",
  scope: "tasks:write",
  schema: deleteTaskRelationSchema,
  success: [204, "Relation removed"],
});

// ---------------------------------------------------------------------------------------
// Custom fields
// ---------------------------------------------------------------------------------------
op({
  method: "post",
  path: `${V1}/custom-fields`,
  tag: "Custom Fields",
  summary: "Define a tenant-wide or project-scoped custom field",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:write",
  schema: createCustomFieldSchema,
  success: [201, "Custom field definition created"],
  errors: { 409: "A field with this key already exists in that scope" },
});
op({
  method: "get",
  path: `${V1}/custom-fields`,
  tag: "Custom Fields",
  summary: "List custom field definitions (optionally for one project)",
  auth: "tenant",
  role: "VIEWER",
  scope: "projects:read",
  schema: listCustomFieldsQuerySchema,
  success: [200, "Custom field definitions"],
});
op({
  method: "delete",
  path: `${V1}/custom-fields/{id}`,
  tag: "Custom Fields",
  summary: "Delete a custom field definition",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:write",
  schema: customFieldIdParamSchema,
  success: [204, "Custom field deleted"],
});

// ---------------------------------------------------------------------------------------
// Personal access tokens
// ---------------------------------------------------------------------------------------
op({
  method: "post",
  path: `${V1}/pats`,
  tag: "Personal Access Tokens",
  summary: "Create a scoped personal access token for this workspace",
  description:
    "The plaintext token (pat_live_...) is returned exactly once; only its SHA-256 hash is stored. Managing PATs requires a user session (JWT), not a PAT.",
  auth: "tenant",
  role: "MEMBER",
  idempotent: true,
  schema: createPatRequestSchema,
  success: [201, "Token created; plaintext returned once"],
});
op({
  method: "get",
  path: `${V1}/pats`,
  tag: "Personal Access Tokens",
  summary: "List the user's tokens in this workspace (metadata only)",
  description: "Managing PATs requires a user session (JWT), not a PAT.",
  auth: "tenant",
  role: "VIEWER",
  schema: paginationQuerySchema,
  success: [200, "Token metadata and pageInfo"],
});
op({
  method: "get",
  path: `${V1}/pats/{id}`,
  tag: "Personal Access Tokens",
  summary: "Get one token's metadata",
  description: "Managing PATs requires a user session (JWT), not a PAT.",
  auth: "tenant",
  role: "VIEWER",
  schema: patIdParamRequestSchema,
  success: [200, "Token metadata"],
});
op({
  method: "delete",
  path: `${V1}/pats/{id}`,
  tag: "Personal Access Tokens",
  summary: "Revoke a token (takes effect immediately)",
  description: "Managing PATs requires a user session (JWT), not a PAT.",
  auth: "tenant",
  role: "MEMBER",
  schema: patIdParamRequestSchema,
  success: [204, "Token revoked"],
});

// ---------------------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------------------
const webhookSigning =
  "Deliveries are signed: header `X-Webhook-Signature: t=<unix>,v1=<hex>`, where v1 is HMAC-SHA256 of `<t>.<raw body>` with the subscription secret.";
op({
  method: "post",
  path: `${V1}/webhooks`,
  tag: "Webhooks",
  summary: "Create a webhook subscription",
  description: `The signing secret is returned in plaintext only here and on rotate-secret. ${webhookSigning}`,
  auth: "tenant",
  role: "ADMIN",
  scope: "webhooks:write",
  idempotent: true,
  schema: createWebhookRequestSchema,
  success: [201, "Subscription created; secret returned once"],
  errors: { 400: "URL not allowed (private or internal destination)" },
});
op({
  method: "get",
  path: `${V1}/webhooks`,
  tag: "Webhooks",
  summary: "List webhook subscriptions",
  auth: "tenant",
  role: "ADMIN",
  scope: "webhooks:read",
  schema: paginationQuerySchema,
  success: [200, "Subscriptions and pageInfo"],
});
op({
  method: "get",
  path: `${V1}/webhooks/{id}`,
  tag: "Webhooks",
  summary: "Get a webhook subscription",
  auth: "tenant",
  role: "ADMIN",
  scope: "webhooks:read",
  schema: webhookIdParamRequestSchema,
  success: [200, "Subscription (without the secret)"],
});
op({
  method: "patch",
  path: `${V1}/webhooks/{id}`,
  tag: "Webhooks",
  summary: "Update a webhook subscription (URL, events, active flag)",
  auth: "tenant",
  role: "ADMIN",
  scope: "webhooks:write",
  schema: updateWebhookRequestSchema,
  success: [200, "Subscription updated"],
  errors: { 400: "URL not allowed (private or internal destination)" },
});
op({
  method: "post",
  path: `${V1}/webhooks/{id}/rotate-secret`,
  tag: "Webhooks",
  summary: "Rotate the signing secret (new deliveries use the new secret)",
  auth: "tenant",
  role: "ADMIN",
  scope: "webhooks:write",
  schema: webhookIdParamRequestSchema,
  success: [200, "New secret returned once"],
});
op({
  method: "delete",
  path: `${V1}/webhooks/{id}`,
  tag: "Webhooks",
  summary: "Delete a webhook subscription",
  auth: "tenant",
  role: "ADMIN",
  scope: "webhooks:write",
  schema: webhookIdParamRequestSchema,
  success: [204, "Subscription deleted"],
});
op({
  method: "get",
  path: `${V1}/webhooks/{id}/deliveries`,
  tag: "Webhooks",
  summary: "Delivery attempts for a subscription (keyset pagination)",
  auth: "tenant",
  role: "ADMIN",
  scope: "webhooks:read",
  schema: listWebhookDeliveriesRequestSchema,
  success: [200, "Delivery attempts with status codes and pageInfo"],
});

// ---------------------------------------------------------------------------------------
// Trash
// ---------------------------------------------------------------------------------------
op({
  method: "get",
  path: `${V1}/trash`,
  tag: "Compliance & Retention",
  summary: "List soft-deleted projects and tasks within the 30-day restore window",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:read",
  success: [200, "Trash items"],
});
op({
  method: "post",
  path: `${V1}/trash/{id}/restore`,
  tag: "Compliance & Retention",
  summary: "Restore a soft-deleted project or task",
  auth: "tenant",
  role: "ADMIN",
  scope: "projects:write",
  params: z.object({ id: z.string().uuid() }),
  success: [200, "Item restored"],
  errors: {
    409: "PROJECT_KEY_ALREADY_EXISTS, PARENT_PROJECT_DELETED or PARENT_TASK_DELETED",
  },
});

export function buildOpenApiDocument() {
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: "3.1.0",
    info: {
      title: "Enterprise Multi-Tenant SaaS API",
      version: "1.0.0",
      description:
        "Jira/Linear-grade multi-tenant SaaS backend with Postgres RLS, RS256 JWT + PAT dual-auth, DAG dependencies, JSONB custom fields, and tiered rate limiting.\n\n" +
        "**Auth:** send `Authorization: Bearer <token>` with a JWT access token or a PAT (`pat_live_...`). " +
        "Workspace-scoped routes also need `X-Tenant-ID` when using a JWT.\n\n" +
        "**Errors** use RFC 7807 problem details (`application/problem+json`). Request validation failures are always **422** `VALIDATION_ERROR` with field-level `errors`.",
    },
    servers: [{ url: "http://localhost:4000", description: "Local Development" }],
  });
}
