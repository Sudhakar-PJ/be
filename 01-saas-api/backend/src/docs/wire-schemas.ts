import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z, type ZodRawShape } from "zod";
import { ISSUE_TYPES, TASK_PRIORITIES, TASK_STATUSES } from "../modules/tasks/task.schema";
import { RELATION_TYPES } from "../modules/tasks/task-relation.schema";
import { CUSTOM_FIELD_TYPES } from "../modules/custom-fields/custom-field.schema";

/*
 * What success bodies look like on the wire, for the OpenAPI document and the contract
 * tests (tests/integration/contract.test.ts parses real responses with these). Dates are
 * ISO strings after res.json(). Objects are strict: a field the controllers send that isn't
 * listed here fails the contract test, so the spec can't silently fall behind.
 */

extendZodWithOpenApi(z);

const obj = <T extends ZodRawShape>(shape: T) => z.object(shape).strict();
const uuid = z.string().uuid();
const isoDateTime = z
  .string()
  .datetime({ offset: true })
  .openapi({ example: "2026-12-12T10:00:00.000Z" });

const role = z.enum(["OWNER", "ADMIN", "MEMBER", "VIEWER"]);

export const pageInfoSchema = obj({
  hasNextPage: z.boolean(),
  endCursor: z.string().nullable(),
  total: z.number().int().optional(),
}).openapi("PageInfo");

// --------------------------------------------------------------------------------- health
const subsystem = obj({
  status: z.enum(["up", "down"]),
  latencyMs: z.number(),
  error: z.string().optional(),
});
export const livenessBody = z.object({}).passthrough().openapi("Liveness");
export const shallowHealthBody = obj({ status: z.literal("healthy"), timestamp: isoDateTime });
export const readinessBody = obj({
  status: z.literal("ready"),
  eventLoopLagMs: z.number(),
  checks: obj({
    database: z.enum(["connected", "disconnected"]),
    redis: z.enum(["connected", "disconnected"]),
  }),
  details: obj({ database: subsystem, redis: subsystem }),
  timestamp: isoDateTime,
}).openapi("Readiness");

export const jwksBody = obj({
  keys: z.array(
    obj({
      kty: z.literal("RSA"),
      n: z.string(),
      e: z.string(),
      kid: z.string(),
      use: z.literal("sig"),
      alg: z.literal("RS256"),
    }),
  ),
}).openapi("Jwks");

// ----------------------------------------------------------------------------- auth & user
export const authUserSchema = obj({
  id: uuid,
  email: z.string().email(),
  fullName: z.string(),
  isVerified: z.boolean(),
  createdAt: isoDateTime,
}).openapi("AuthUser");

export const userProfileSchema = obj({
  id: uuid,
  email: z.string().email(),
  fullName: z.string(),
  isVerified: z.boolean(),
  timezone: z.string(),
  locale: z.string(),
  avatarUrl: z.string().nullable(),
  createdAt: isoDateTime,
  hasPassword: z.boolean(),
  mfaEnabled: z.boolean(),
  /** Unused backup codes; null while two-step verification is off. */
  backupCodesRemaining: z.number().int().nonnegative().nullable(),
  /** Address waiting for its email-change link to be used (unexpired); null when none. */
  pendingEmail: z.string().email().nullable(),
}).openapi("UserProfile");

export const authSessionData = obj({ user: authUserSchema, accessToken: z.string() }).openapi(
  "AuthSession",
);
export const mfaChallengeData = obj({ mfaRequired: z.literal(true), mfaToken: z.string() }).openapi(
  "MfaChallenge",
);
export const loginData = z.union([authSessionData, mfaChallengeData]);
export const refreshData = obj({ accessToken: z.string(), user: userProfileSchema }).openapi(
  "RefreshedSession",
);
export const totpSetupData = obj({ secret: z.string(), otpauthUri: z.string() });
export const backupCodesData = obj({ backupCodes: z.array(z.string()) });
export const oidcStartData = obj({ authorizationUrl: z.string().url(), state: z.string() });
export const oidcProvidersData = obj({ providers: z.array(z.string()) });

export const sessionSchema = obj({
  id: uuid,
  userAgent: z.string().nullable(),
  ipAddress: z.string().nullable(),
  deviceName: z.string().nullable(),
  lastActiveAt: isoDateTime,
  createdAt: isoDateTime,
  expiresAt: isoDateTime,
  current: z.boolean(),
}).openapi("Session");

export const securityEventSchema = obj({
  id: uuid,
  eventType: z.string(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  metadata: z.record(z.unknown()),
  createdAt: isoDateTime,
}).openapi("SecurityEvent");

export const profileData = obj({ user: userProfileSchema });
export const changePasswordData = obj({ accessToken: z.string() });
export const pendingEmailData = obj({ pendingEmail: z.string().email() });
export const sessionsData = obj({ sessions: z.array(sessionSchema) });
export const securityEventsData = obj({
  events: z.array(securityEventSchema),
  pageInfo: pageInfoSchema,
});
export const revokedCountData = obj({ revokedCount: z.number().int() });

// ------------------------------------------------------------------------------ workspaces
export const workspaceSchema = obj({
  id: uuid,
  name: z.string(),
  slug: z.string(),
  avatarUrl: z.string().nullable(),
  enforce2fa: z.boolean(),
  ssoRequired: z.boolean(),
  allowedSsoDomains: z.array(z.string()),
  membersCanCreateTokens: z.boolean(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
}).openapi("Workspace");
export const workspaceWithRoleSchema = workspaceSchema
  .extend({ role })
  .strict()
  .openapi("WorkspaceWithRole");
export const workspaceSummarySchema = workspaceSchema
  .extend({ memberCount: z.number().int(), projectCount: z.number().int() })
  .strict()
  .openapi("WorkspaceSummary");

export const memberSchema = obj({
  userId: uuid,
  email: z.string(),
  fullName: z.string(),
  role: z.string(),
  createdAt: isoDateTime,
}).openapi("Member");

export const invitationSchema = obj({
  id: uuid,
  email: z.string(),
  role,
  status: z.enum(["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"]),
  invitedBy: uuid.nullable(),
  expiresAt: isoDateTime,
  createdAt: isoDateTime,
}).openapi("Invitation");

export const auditLogEntrySchema = obj({
  id: uuid,
  seq: z.number().int(),
  action: z.string(),
  actorType: z.string(),
  actor: obj({ id: uuid, fullName: z.string(), email: z.string() }).nullable(),
  resourceType: z.string(),
  resourceId: z.string().nullable(),
  payload: z.record(z.unknown()),
  ipAddress: z.string().nullable(),
  createdAt: isoDateTime,
}).openapi("AuditLogEntry");

export const tenantData = obj({ tenant: workspaceSchema });
export const tenantWithRoleData = obj({ tenant: workspaceWithRoleSchema });
export const tenantSummaryData = obj({ tenant: workspaceSummarySchema });
export const tenantsData = obj({ tenants: z.array(workspaceWithRoleSchema) });
export const invitationCreatedData = obj({ invitation: invitationSchema, inviteToken: z.string() });
export const invitationsData = obj({ invitations: z.array(invitationSchema) });
export const membersData = obj({ members: z.array(memberSchema) });
export const auditLogsData = obj({ items: z.array(auditLogEntrySchema), pageInfo: pageInfoSchema });
export const invitationPreviewData = obj({
  invitation: obj({
    tenantName: z.string(),
    role,
    inviterName: z.string().nullable(),
    expiresAt: isoDateTime,
  }),
});
export const invitationAcceptedData = obj({ tenantId: uuid, tenantName: z.string(), role });

// -------------------------------------------------------------------------------- projects
export const projectSchema = obj({
  id: uuid,
  tenantId: uuid,
  name: z.string(),
  key: z.string(),
  description: z.string().nullable(),
  leadId: uuid.nullable(),
  status: z.enum(["ACTIVE", "ARCHIVED"]),
  visibility: z.enum(["WORKSPACE", "PRIVATE"]),
  createdBy: uuid,
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
}).openapi("Project");
export const projectData = obj({ project: projectSchema });
export const projectsData = obj({ projects: z.array(projectSchema), pageInfo: pageInfoSchema });

// ----------------------------------------------------------------------------------- tasks
export const taskSchema = obj({
  id: uuid,
  tenantId: uuid,
  projectId: uuid,
  number: z.number().int(),
  title: z.string(),
  description: z.string().nullable(),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  issueType: z.enum(ISSUE_TYPES),
  parentTaskId: uuid.nullable(),
  assigneeId: uuid.nullable(),
  createdBy: uuid,
  customFieldValues: z.record(z.unknown()),
  startDate: isoDateTime.nullable(),
  dueDate: isoDateTime.nullable(),
  estimatedHours: z.number().nullable(),
  loggedHours: z.number(),
  version: z.number().int(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
}).openapi("Task");
export const taskData = obj({ task: taskSchema });
export const tasksPageData = obj({ items: z.array(taskSchema), pageInfo: pageInfoSchema });
export const boardData = obj({
  columns: z.array(
    obj({ status: z.enum(TASK_STATUSES), items: z.array(taskSchema), pageInfo: pageInfoSchema }),
  ),
});
export const subtasksData = obj({
  parentId: uuid,
  progress: obj({
    total: z.number().int(),
    done: z.number().int(),
    canceled: z.number().int(),
    percentComplete: z.number(),
  }),
  items: z.array(taskSchema),
});
export const taskActivitySchema = obj({
  id: uuid,
  tenantId: uuid,
  taskId: uuid,
  actorId: uuid.nullable(),
  action: z.string(),
  fieldName: z.string().nullable(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  metadata: z.record(z.unknown()),
  createdAt: isoDateTime,
}).openapi("TaskActivity");
export const taskActivityData = obj({
  items: z.array(taskActivitySchema),
  pageInfo: pageInfoSchema,
});

const relationBase = {
  id: uuid,
  tenantId: uuid,
  sourceTaskId: uuid,
  targetTaskId: uuid,
  relationType: z.enum(RELATION_TYPES),
  createdBy: uuid.nullable(),
  createdAt: isoDateTime,
};
export const taskRelationSchema = obj({
  ...relationBase,
  otherTask: obj({
    id: uuid,
    number: z.number().int(),
    title: z.string(),
    status: z.enum(TASK_STATUSES),
    projectId: uuid,
    projectKey: z.string(),
  }).optional(),
}).openapi("TaskRelation");
export const relationData = obj({ relation: taskRelationSchema });
export const relationsData = obj({ relations: z.array(taskRelationSchema) });

// --------------------------------------------------------------------------- custom fields
export const customFieldSchema = obj({
  id: uuid,
  tenantId: uuid,
  projectId: uuid.nullable(),
  name: z.string(),
  fieldKey: z.string(),
  fieldType: z.enum(CUSTOM_FIELD_TYPES),
  options: z.array(z.string()).nullable(),
  isRequired: z.boolean(),
  createdAt: isoDateTime,
}).openapi("CustomField");
export const customFieldData = obj({ customField: customFieldSchema });
export const customFieldsData = obj({ customFields: z.array(customFieldSchema) });

// ------------------------------------------------------------------------ tokens & webhooks
export const patSchema = obj({
  id: uuid,
  tenantId: uuid,
  userId: uuid,
  name: z.string(),
  tokenPreview: z.string(),
  // Older tokens may still carry a scope that's no longer offered (members:write).
  scopes: z.array(z.string()),
  expiresAt: isoDateTime.nullable(),
  lastUsedAt: isoDateTime.nullable(),
  revokedAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
}).openapi("PersonalAccessToken");
export const patData = obj({ pat: patSchema });
export const patCreatedData = obj({
  pat: patSchema.extend({ rawToken: z.string() }).strict().openapi("AccessTokenCreated"),
});
export const patsData = obj({ pats: z.array(patSchema), pageInfo: pageInfoSchema });

export const webhookSchema = obj({
  id: uuid,
  tenantId: uuid,
  createdBy: uuid,
  url: z.string().url(),
  events: z.array(z.string()),
  isActive: z.boolean(),
  consecutiveFailures: z.number().int(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
}).openapi("Webhook");
export const webhookData = obj({ subscription: webhookSchema });
export const webhookWithSecretData = obj({
  subscription: webhookSchema.extend({ secret: z.string() }).strict().openapi("WebhookWithSecret"),
});
export const webhooksData = obj({
  subscriptions: z.array(webhookSchema),
  pageInfo: pageInfoSchema,
});
export const webhookDeliverySchema = obj({
  id: uuid,
  tenantId: uuid,
  subscriptionId: uuid,
  event: z.string(),
  payload: z.record(z.unknown()),
  requestHeaders: z.record(z.string()),
  responseStatus: z.number().int().nullable(),
  responseBody: z.string().nullable(),
  errorMessage: z.string().nullable(),
  durationMs: z.number(),
  attemptNumber: z.number().int(),
  deliveredAt: isoDateTime,
}).openapi("WebhookDelivery");
export const deliveriesData = obj({
  deliveries: z.array(webhookDeliverySchema),
  pageInfo: pageInfoSchema,
});

// ----------------------------------------------------------------------------------- trash
export const trashItemSchema = obj({
  id: uuid,
  entityType: z.enum(["PROJECT", "TASK"]),
  title: z.string(),
  projectId: uuid,
  projectKey: z.string(),
  projectName: z.string(),
  taskNumber: z.number().int().nullable(),
  parentTaskId: uuid.nullable(),
  parentTaskNumber: z.number().int().nullable(),
  parentTaskTitle: z.string().nullable(),
  deletedAt: isoDateTime,
  expiresAt: isoDateTime,
}).openapi("TrashItem");
export const trashData = obj({ items: z.array(trashItemSchema), pageInfo: pageInfoSchema });
export const restoredData = obj({
  restored: obj({
    id: uuid,
    entityType: z.enum(["PROJECT", "TASK"]),
    title: z.string(),
    projectKey: z.string(),
    taskNumber: z.number().int().nullable(),
    taskKey: z.string().nullable(),
  }),
});
