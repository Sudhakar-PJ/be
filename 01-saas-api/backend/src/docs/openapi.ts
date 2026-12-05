import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import { createCustomFieldSchema } from "../modules/custom-fields/custom-field.schema";
import { createProjectSchema } from "../modules/projects/project.schema";
import { createTaskRelationSchema } from "../modules/tasks/task-relation.schema";
import {
  createTaskSchema,
  listTaskActivityQuerySchema,
  listTasksQuerySchema,
  taskIdParamSchema,
  updateTaskSchema,
} from "../modules/tasks/task.schema";

extendZodWithOpenApi(z);

const registry = new OpenAPIRegistry();

const bearerAuth = registry.registerComponent("securitySchemes", "BearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "JWT or PAT (pat_live_...)",
});

const security = [{ [bearerAuth.name]: [] }];

// Tasks & Issues
registry.registerPath({
  method: "post",
  path: "/api/v1/tasks",
  tags: ["Tasks"],
  summary: "Create a task, epic, bug, or subtask",
  security,
  request: {
    headers: z.object({ "X-Tenant-ID": z.string().uuid().optional() }),
    body: { content: { "application/json": { schema: createTaskSchema.shape.body } } },
  },
  responses: {
    201: { description: "Task created" },
    400: { description: "Validation or custom-field error" },
    401: { description: "Unauthorized" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks",
  tags: ["Tasks"],
  summary: "List tasks with keyset pagination, FTS, and custom-field GIN filtering",
  security,
  request: { query: listTasksQuerySchema.shape.query },
  responses: { 200: { description: "Paginated tasks" } },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/tasks/{id}",
  tags: ["Tasks"],
  summary: "Update a task with Optimistic Concurrency Control (version or If-Match ETag)",
  security,
  request: {
    params: taskIdParamSchema.shape.params,
    body: { content: { "application/json": { schema: updateTaskSchema.shape.body } } },
  },
  responses: {
    200: { description: "Task updated" },
    409: { description: "Version conflict, circular hierarchy, or open subtasks exist" },
    412: { description: "If-Match ETag precondition failed" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/{id}/subtasks",
  tags: ["Tasks"],
  summary: "List direct subtasks and recursive descendant progress rollup",
  security,
  request: { params: taskIdParamSchema.shape.params },
  responses: { 200: { description: "Subtasks and progress summary" } },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/tasks/{id}/relations",
  tags: ["Tasks"],
  summary: "Create a dependency or link with DAG blocker cycle detection",
  security,
  request: {
    params: createTaskRelationSchema.shape.params,
    body: { content: { "application/json": { schema: createTaskRelationSchema.shape.body } } },
  },
  responses: {
    201: { description: "Relation created" },
    400: { description: "CIRCULAR_DEPENDENCY_DETECTED" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/{id}/activity",
  tags: ["Tasks"],
  summary: "Get keyset-paginated field-level changelog and @mention activity",
  security,
  request: {
    params: listTaskActivityQuerySchema.shape.params,
    query: listTaskActivityQuerySchema.shape.query,
  },
  responses: { 200: { description: "Paginated task activity" } },
});

// Projects & Custom Fields
registry.registerPath({
  method: "post",
  path: "/api/v1/projects",
  tags: ["Projects"],
  summary: "Create a project",
  security,
  request: {
    body: { content: { "application/json": { schema: createProjectSchema.shape.body } } },
  },
  responses: { 201: { description: "Project created" } },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/custom-fields",
  tags: ["Custom Fields"],
  summary: "Define a tenant-wide or project-scoped custom field",
  security,
  request: {
    body: { content: { "application/json": { schema: createCustomFieldSchema.shape.body } } },
  },
  responses: { 201: { description: "Custom field definition created" } },
});

// Trash & GDPR
registry.registerPath({
  method: "get",
  path: "/api/v1/trash",
  tags: ["Compliance & Retention"],
  summary: "List soft-deleted projects and tasks within the 30-day restore window",
  security,
  responses: { 200: { description: "Trash items" } },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/users/me/anonymize",
  tags: ["Compliance & Retention"],
  summary: "GDPR Right to Erasure: anonymize user PII while preserving audit hash chains",
  security,
  responses: {
    200: { description: "Account anonymized" },
    409: { description: "SOLE_OWNER_CANNOT_ANONYMIZE" },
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
        "Jira/Linear-grade multi-tenant SaaS backend with Postgres RLS, RS256 JWT + PAT dual-auth, DAG dependencies, JSONB custom fields, and tiered rate limiting.",
    },
    servers: [{ url: "http://localhost:4000", description: "Local Development" }],
  });
}
