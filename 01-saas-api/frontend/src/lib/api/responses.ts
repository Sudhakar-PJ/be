import { z } from "zod";

import { ApiProblem } from "./problem";

/*
 * TEMPORARY. The OpenAPI spec doesn't describe any success body yet, so the generated types
 * can't either. These schemas mirror batch 1 of BACKEND_RESPONSE_SCHEMAS.md and check the
 * bodies at runtime. When the backend publishes them, regenerate schema.d.ts, use the
 * generated types and delete this file.
 */

/** `{ status: "success", data }`: the backend's envelope for every 2xx with a body. */
function envelope<T extends z.ZodType>(data: T) {
  return z.object({ status: z.literal("success"), data });
}

/** The user in signup, login and MFA-verify responses. */
export const authUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  fullName: z.string(),
  isVerified: z.boolean(),
});
export type AuthUser = z.infer<typeof authUserSchema>;

/** Signup, login without MFA, MFA verify. The refresh cookie comes with it. */
export const authSessionSchema = z.object({
  user: authUserSchema,
  accessToken: z.string().min(1),
});

/** Login when the account has 2FA: no session yet, only a short-lived challenge token. */
export const mfaChallengeSchema = z.object({
  mfaRequired: z.literal(true),
  mfaToken: z.string().min(1),
});

export const signupResponse = envelope(authSessionSchema);
export const loginResponse = envelope(z.union([mfaChallengeSchema, authSessionSchema]));
export const mfaVerifyResponse = envelope(authSessionSchema);
/** Password change: this browser's new session (the refresh cookie comes with it). */
export const changePasswordResponse = envelope(z.object({ accessToken: z.string().min(1) }));

/** GET /users/me */
export const userProfileSchema = z.object({
  id: z.string(),
  email: z.string(),
  fullName: z.string(),
  isVerified: z.boolean(),
  timezone: z.string(),
  locale: z.string(),
  avatarUrl: z.string().nullable(),
  createdAt: z.string(),
  /** False for SSO-only accounts: no password to change or re-enter. */
  hasPassword: z.boolean(),
  mfaEnabled: z.boolean(),
  /** Unused backup codes; null while two-step verification is off. */
  backupCodesRemaining: z.number().int().nonnegative().nullable(),
  /** The new address an email-change link went to, until it's used or expires. */
  pendingEmail: z.string().nullable(),
});
export type UserProfile = z.infer<typeof userProfileSchema>;
export const userProfileResponse = envelope(z.object({ user: userProfileSchema }));

/**
 * Checks a success body against its schema. A body that doesn't match is a contract break,
 * not a user error: it becomes UNEXPECTED_RESPONSE like any other unreadable response.
 */
export function readBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new ApiProblem({
    status: 200,
    code: "UNEXPECTED_RESPONSE",
    title: "Unexpected response from the server",
    detail:
      "Docket got an answer it couldn't read. Try again, and contact support if it keeps happening.",
    cause: result.error,
  });
}

/* Workspaces. */
export const WORKSPACE_ROLES = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
const role = z.enum(WORKSPACE_ROLES);

const workspaceFields = {
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  avatarUrl: z.string().nullable(),
  enforce2fa: z.boolean(),
  ssoRequired: z.boolean(),
  // Always sent; the defaults only spare older hand-written test rows.
  allowedSsoDomains: z.array(z.string()).default([]),
  membersCanCreateTokens: z.boolean().default(true),
  createdAt: z.string(),
  updatedAt: z.string(),
};
export const workspaceSchema = z.object(workspaceFields);
export type Workspace = z.output<typeof workspaceSchema>;

export const workspaceWithRoleSchema = z.object({ ...workspaceFields, role });
export type WorkspaceWithRole = z.output<typeof workspaceWithRoleSchema>;

export const workspaceSummarySchema = z.object({
  ...workspaceFields,
  memberCount: z.number(),
  projectCount: z.number(),
});
export type WorkspaceSummary = z.output<typeof workspaceSummarySchema>;

export const workspacesResponse = envelope(z.object({ tenants: z.array(workspaceWithRoleSchema) }));
export const workspaceCreatedResponse = envelope(z.object({ tenant: workspaceSchema }));
export const workspaceSummaryResponse = envelope(z.object({ tenant: workspaceSummarySchema }));

/*
 * Invitations. GET /invitations/{token} is public and names neither the invited address nor
 * the workspace id; accept returns the workspace the user is now in.
 */
export const invitationPreviewSchema = z.object({
  tenantName: z.string(),
  role: z.enum(WORKSPACE_ROLES),
  inviterName: z.string().nullable(),
  expiresAt: z.string(),
});
export type InvitationPreview = z.infer<typeof invitationPreviewSchema>;

export const invitationPreviewResponse = envelope(
  z.object({ invitation: invitationPreviewSchema }),
);
export const invitationAcceptedResponse = envelope(
  z.object({ tenantId: z.string(), tenantName: z.string(), role: z.enum(WORKSPACE_ROLES) }),
);

/*
 * Projects (camelCase already). Lists use keyset pages: `{ items, pageInfo }`, here named
 * `projects`.
 */
export const PROJECT_VISIBILITIES = ["WORKSPACE", "PRIVATE"] as const;
export type ProjectVisibility = (typeof PROJECT_VISIBILITIES)[number];

export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  key: z.string(),
  description: z.string().nullable(),
  leadId: z.string().nullable(),
  status: z.enum(["ACTIVE", "ARCHIVED"]),
  visibility: z.enum(PROJECT_VISIBILITIES),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof projectSchema>;

const pageInfoSchema = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });

export const projectsPageResponse = envelope(
  z.object({ projects: z.array(projectSchema), pageInfo: pageInfoSchema }),
);
export const projectResponse = envelope(z.object({ project: projectSchema }));

/* Members: workspace and project member lists. */
const memberFields = { userId: z.string(), email: z.string(), fullName: z.string() };
const memberWire = z.object({ ...memberFields, role: z.string(), createdAt: z.string() });

export const workspaceMembersResponse = envelope(
  z.object({
    members: z.array(
      memberWire.pipe(
        z.object({ ...memberFields, role: z.enum(WORKSPACE_ROLES), createdAt: z.string() }),
      ),
    ),
  }),
);
export type WorkspaceMember = z.output<typeof workspaceMembersResponse>["data"]["members"][number];

/* Pending invitations (admins). */
const invitedRole = z.enum(["ADMIN", "MEMBER", "VIEWER"]);
const invitationFields = { id: z.string(), email: z.string(), role: invitedRole };
const invitationSchema = z.object({
  ...invitationFields,
  invitedBy: z.string().nullable(),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type Invitation = z.output<typeof invitationSchema>;
export const invitationsResponse = envelope(z.object({ invitations: z.array(invitationSchema) }));
/** POST /tenants/{id}/invitations: the invitation and its raw token (also emailed). */
export const invitationCreatedResponse = envelope(
  z.object({
    invitation: invitationSchema,
    inviteToken: z.string(),
  }),
);

export const PROJECT_ROLES = ["LEAD", "CONTRIBUTOR", "VIEWER"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];
export const projectMembersResponse = envelope(
  z.object({
    members: z.array(
      memberWire.pipe(
        z.object({ ...memberFields, role: z.enum(PROJECT_ROLES), createdAt: z.string() }),
      ),
    ),
  }),
);
export type ProjectMember = z.output<typeof projectMembersResponse>["data"]["members"][number];

/*
 * Tasks (camelCase already). The list is a keyset page `{ items, pageInfo }`, newest first;
 * a task's ID as people see it is the project's key and its number, like API-142.
 */
export const TASK_STATUSES = [
  "BACKLOG",
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "DONE",
  "CANCELED",
] as const;
export const TASK_PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW"] as const;
export const ISSUE_TYPES = ["EPIC", "TASK", "BUG", "SUBTASK"] as const;

export const taskSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  number: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  issueType: z.enum(ISSUE_TYPES),
  parentTaskId: z.string().nullable(),
  assigneeId: z.string().nullable(),
  createdBy: z.string(),
  customFieldValues: z.record(z.string(), z.unknown()),
  startDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  estimatedHours: z.number().nullable(),
  loggedHours: z.number(),
  version: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof taskSchema>;

export const tasksPageResponse = envelope(
  z.object({ items: z.array(taskSchema), pageInfo: pageInfoSchema }),
);
export const taskResponse = envelope(z.object({ task: taskSchema }));

/** Custom fields that apply to a project: the workspace's own plus the project's. */
export const CUSTOM_FIELD_TYPES = ["TEXT", "NUMBER", "DROPDOWN", "DATE", "MULTI_SELECT"] as const;
export const customFieldSchema = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  name: z.string(),
  fieldKey: z.string(),
  fieldType: z.enum(CUSTOM_FIELD_TYPES),
  options: z.array(z.string()).nullable(),
  isRequired: z.boolean(),
  createdAt: z.string(),
});
export type CustomField = z.infer<typeof customFieldSchema>;
export const customFieldsResponse = envelope(
  z.object({ customFields: z.array(customFieldSchema) }),
);
export const customFieldCreatedResponse = envelope(z.object({ customField: customFieldSchema }));

/** GET /tasks/{id}/subtasks: the children, oldest first, with a progress summary. */
export const subtasksResponse = envelope(
  z.object({
    parentId: z.string(),
    progress: z.object({
      total: z.number(),
      done: z.number(),
      canceled: z.number(),
      percentComplete: z.number(),
    }),
    items: z.array(taskSchema),
  }),
);

/**
 * Relations are stored one way (source → target) and listed for either end. BLOCKED_BY is
 * the same link as BLOCKS read from the other side.
 */
export const RELATION_TYPES = ["BLOCKS", "BLOCKED_BY", "RELATES_TO", "DUPLICATES"] as const;
export type RelationType = (typeof RELATION_TYPES)[number];
export const taskRelationSchema = z.object({
  id: z.string(),
  sourceTaskId: z.string(),
  targetTaskId: z.string(),
  relationType: z.enum(RELATION_TYPES),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
});
export type TaskRelation = z.infer<typeof taskRelationSchema>;
export const relationsResponse = envelope(z.object({ relations: z.array(taskRelationSchema) }));
export const relationResponse = envelope(z.object({ relation: taskRelationSchema }));

/** One entry in a task's history, newest first. Values are stored as text. */
export const taskActivitySchema = z.object({
  id: z.string(),
  actorId: z.string().nullable(),
  action: z.string(),
  fieldName: z.string().nullable(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type TaskActivity = z.infer<typeof taskActivitySchema>;
export const activityPageResponse = envelope(
  z.object({ items: z.array(taskActivitySchema), pageInfo: pageInfoSchema }),
);

/*
 * Access tokens and webhooks. The secret (raw token, signing secret) comes only in the
 * create (and rotate) response. These schemas strip it: the hooks hand it to the dialog's
 * state directly, so it never reaches a query or mutation cache.
 */
export const PAT_SCOPES = [
  "*",
  "tasks:read",
  "tasks:write",
  "issues:read",
  "issues:write",
  "projects:read",
  "projects:write",
  "members:read",
  "members:write",
  "webhooks:read",
  "webhooks:write",
  "webhooks:admin",
  "task:read",
  "task:write",
] as const;
export type PatScope = (typeof PAT_SCOPES)[number];
/** What a new token can ask for: members:write only survives on tokens made before it went. */
export type NewPatScope = Exclude<PatScope, "members:write">;
export const patSchema = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  tokenPreview: z.string(),
  scopes: z.array(z.enum(PAT_SCOPES)),
  expiresAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Pat = z.infer<typeof patSchema>;
export const patsPageResponse = envelope(
  z.object({ pats: z.array(patSchema), pageInfo: pageInfoSchema }),
);
export const patCreatedResponse = envelope(
  z.object({ pat: patSchema.extend({ rawToken: z.string() }) }),
);

export const WEBHOOK_EVENTS = [
  "*",
  "task.created",
  "task.updated",
  "task.deleted",
  "project.created",
  "project.updated",
  "project.deleted",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const webhookSchema = z.object({
  id: z.string(),
  createdBy: z.string(),
  url: z.string(),
  events: z.array(z.string()),
  isActive: z.boolean(),
  consecutiveFailures: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Webhook = z.infer<typeof webhookSchema>;
export const webhooksPageResponse = envelope(
  z.object({ subscriptions: z.array(webhookSchema), pageInfo: pageInfoSchema }),
);
export const webhookResponse = envelope(z.object({ subscription: webhookSchema }));
export const webhookWithSecretResponse = envelope(
  z.object({ subscription: webhookSchema.extend({ secret: z.string() }) }),
);
export const webhookDeliverySchema = z.object({
  id: z.string(),
  event: z.string(),
  payload: z.unknown(),
  responseStatus: z.number().nullable(),
  errorMessage: z.string().nullable(),
  durationMs: z.number(),
  attemptNumber: z.number(),
  deliveredAt: z.string(),
});
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>;
export const webhookDeliveriesPageResponse = envelope(
  z.object({ deliveries: z.array(webhookDeliverySchema), pageInfo: pageInfoSchema }),
);

/*
 * Trash (M14). GET /trash: projects and tasks deleted in the last 30 days, newest first, in
 * keyset pages. A project's projectId is its own id. projectKey and projectName are the
 * project's current ones (a task's project, trashed or not); taskNumber and the parent's
 * id, number and title (trashed or not; a subtask shares its parent's project, so its key is
 * projectKey-parentTaskNumber) are null for projects and top-level tasks.
 */
export const trashItemSchema = z.object({
  id: z.string(),
  entityType: z.enum(["PROJECT", "TASK"]),
  title: z.string(),
  projectId: z.string(),
  projectKey: z.string(),
  projectName: z.string(),
  taskNumber: z.number().nullable(),
  parentTaskId: z.string().nullable(),
  parentTaskNumber: z.number().nullable(),
  parentTaskTitle: z.string().nullable(),
  deletedAt: z.string(),
  expiresAt: z.string(),
});
export type TrashItem = z.infer<typeof trashItemSchema>;
export const trashPageResponse = envelope(
  z.object({ items: z.array(trashItemSchema), pageInfo: pageInfoSchema }),
);
/*
 * POST /trash/{id}/restore: the item under its resulting key. A project's projectKey is the
 * new key when it was restored under one; taskNumber and taskKey (WEB-7) are null for one.
 */
export const restoredItemSchema = z.object({
  id: z.string(),
  entityType: z.enum(["PROJECT", "TASK"]),
  title: z.string(),
  projectKey: z.string(),
  taskNumber: z.number().nullable(),
  taskKey: z.string().nullable(),
});
export type RestoredItem = z.infer<typeof restoredItemSchema>;
export const restoreResponse = envelope(z.object({ restored: restoredItemSchema }));

/* The signed-in user's own security log (M15): sign-ins, password and MFA changes. */
export const securityEventSchema = z.object({
  id: z.string(),
  eventType: z.string(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  metadata: z.unknown(),
  createdAt: z.string(),
});
export type SecurityEvent = z.infer<typeof securityEventSchema>;
export const securityEventsPageResponse = envelope(
  z.object({ events: z.array(securityEventSchema), pageInfo: pageInfoSchema }),
);
