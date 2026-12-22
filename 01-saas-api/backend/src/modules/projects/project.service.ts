import { uuidv7 } from "uuidv7";
import { toMemberResponse } from "../tenants/tenant.mappers";
import { pool, withTenantTransaction } from "../../config/database";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "../../lib/apiError";
import { type PoolClient } from "pg";
import { type TenantRole } from "../../types/express";
import { getCorrelationId } from "../../lib/context";
import { projectsCreatedTotal } from "../../metrics/business.metrics";
import { outboxRelayService, OutboxRelayService } from "../../services/outbox-relay.service";
import { auditService } from "../audit/audit.service";
import { outboxRepository, OutboxRepository } from "../outbox/outbox.repository";
import { ProjectRepository, projectRepository, toProjectResponse } from "./project.repository";
import {
  type CreateProjectInput,
  type ProjectResponse,
  type UpdateProjectInput,
  type ProjectListOptions,
} from "./project.schema";
import { type PaginatedResult } from "../../lib/pagination";

export interface ProjectActor {
  userId: string;
  tenantRole: TenantRole;
}

/** Fields that change who can see / who leads a project: not plain content edits. */
const PRIVILEGED_PROJECT_FIELDS = ["visibility", "leadId"] as const;

async function assertWorkspaceMember(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<void> {
  const res = await client.query(
    `SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND user_id = $2 LIMIT 1`,
    [tenantId, userId],
  );
  if (res.rowCount === 0) {
    throw new BadRequestError(
      "Project lead must be a member of this workspace",
      "INVALID_PROJECT_LEAD",
    );
  }
}

export class ProjectService {
  constructor(
    private readonly projectRepo: ProjectRepository = projectRepository,
    private readonly outboxRepo: OutboxRepository = outboxRepository,
    private readonly outboxRelay: OutboxRelayService = outboxRelayService,
  ) {}

  /**
   * Creates a new project and atomically writes its webhook.fanout outbox event
   * inside the same PostgreSQL transaction.
   */
  async createProject(
    tenantId: string,
    userId: string,
    input: CreateProjectInput,
  ): Promise<ProjectResponse> {
    const projectId = uuidv7();
    const correlationId = getCorrelationId() ?? projectId;
    const occurredAt = new Date().toISOString();

    const { response } = await withTenantTransaction(tenantId, async (client) => {
      if (input.leadId) await assertWorkspaceMember(client, tenantId, input.leadId);

      // 1. Verify key uniqueness in this tenant
      const existing = await this.projectRepo.findByKey(tenantId, input.key, client);
      if (existing) {
        throw new ConflictError(
          `A project with key '${input.key}' already exists in this workspace`,
          "PROJECT_KEY_ALREADY_EXISTS",
        );
      }

      // 2. Persist project
      const created = await this.projectRepo.create(
        tenantId,
        {
          id: projectId,
          name: input.name,
          key: input.key,
          description: input.description,
          createdBy: userId,
          visibility: input.visibility,
          leadId: input.leadId,
        },
        client,
      );

      // Creator becomes project LEAD so a PRIVATE project stays reachable for them.
      await client.query(
        `INSERT INTO project_members (project_id, user_id, tenant_id, role)
         VALUES ($1, $2, $3, 'LEAD')
         ON CONFLICT (project_id, user_id) DO NOTHING`,
        [created.id, userId, tenantId],
      );

      const dto = toProjectResponse(created);

      // 3. Persist outbox event in the exact same ACID transaction
      await this.outboxRepo.insert(
        {
          tenantId,
          eventType: "webhook.fanout",
          payload: {
            tenantId,
            actorId: userId,
            event: "project.created",
            data: { ...dto },
            correlationId,
            occurredAt,
          },
        },
        client,
      );

      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: userId,
        action: "project.created",
        resourceType: "project",
        resourceId: created.id,
        payload: { name: created.name, key: created.key },
      });

      return { record: created, response: dto };
    });

    this.outboxRelay.kick();

    projectsCreatedTotal.inc();

    return response;
  }

  /**
   * Retrieves all projects within the tenant workspace.
   */
  async listProjects(
    tenantId: string,
    options: ProjectListOptions = {},
  ): Promise<PaginatedResult<ProjectResponse>> {
    return this.projectRepo.findAllByTenant(tenantId, options);
  }

  /**
   * Retrieves a specific project by UUID within the tenant workspace.
   */
  async getProjectById(tenantId: string, projectId: string): Promise<ProjectResponse> {
    const record = await this.projectRepo.findById(tenantId, projectId);
    if (!record) {
      throw new NotFoundError(
        `Project with ID '${projectId}' was not found in this workspace`,
        "PROJECT_NOT_FOUND",
      );
    }

    return toProjectResponse(record);
  }

  /**
   * Updates an existing project and atomically writes its outbox event.
   */
  async updateProject(
    tenantId: string,
    projectId: string,
    input: UpdateProjectInput,
    actor?: ProjectActor,
  ): Promise<ProjectResponse> {
    const correlationId = getCorrelationId() ?? projectId;
    const occurredAt = new Date().toISOString();

    const response = await withTenantTransaction(tenantId, async (client) => {
      const existing = await this.projectRepo.findById(tenantId, projectId, client);
      if (!existing) {
        throw new NotFoundError(
          `Project with ID '${projectId}' was not found in this workspace`,
          "PROJECT_NOT_FOUND",
        );
      }

      const touchesPrivileged = PRIVILEGED_PROJECT_FIELDS.some((f) => input[f] !== undefined);
      if (touchesPrivileged && actor && !["OWNER", "ADMIN"].includes(actor.tenantRole)) {
        // A workspace MEMBER may edit content, but only the project lead may change who
        // can see the project or who leads it (else any member could hide a project
        // from colleagues or appoint themselves lead).
        const lead = await client.query(
          `SELECT 1 FROM project_members
           WHERE tenant_id = $1 AND project_id = $2 AND user_id = $3 AND role = 'LEAD'
           UNION ALL
           SELECT 1 FROM projects WHERE tenant_id = $1 AND id = $2 AND lead_id = $3
           LIMIT 1`,
          [tenantId, projectId, actor.userId],
        );
        if (lead.rowCount === 0) {
          throw new ForbiddenError(
            "Only workspace admins or the project lead can change visibility or lead",
            "PROJECT_LEAD_REQUIRED",
          );
        }
      }
      if (input.leadId) await assertWorkspaceMember(client, tenantId, input.leadId);

      const updated = await this.projectRepo.update(tenantId, projectId, input, client);
      if (!updated) {
        throw new NotFoundError(
          `Project with ID '${projectId}' was not found in this workspace`,
          "PROJECT_NOT_FOUND",
        );
      }

      const dto = toProjectResponse(updated);

      await this.outboxRepo.insert(
        {
          tenantId,
          eventType: "webhook.fanout",
          payload: {
            tenantId,
            event: "project.updated",
            data: { ...dto },
            correlationId,
            occurredAt,
          },
        },
        client,
      );

      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: actor?.userId ?? null,
        action: "project.updated",
        resourceType: "project",
        resourceId: projectId,
        payload: { updates: input },
      });

      return dto;
    });

    this.outboxRelay.kick();

    return response;
  }

  /**
   * Deletes a project and atomically writes its outbox event.
   */
  async deleteProject(tenantId: string, projectId: string, actorId: string | null): Promise<void> {
    const correlationId = getCorrelationId() ?? projectId;
    const occurredAt = new Date().toISOString();

    await withTenantTransaction(tenantId, async (client) => {
      const deleted = await this.projectRepo.delete(tenantId, projectId, client);
      if (!deleted) {
        throw new NotFoundError(
          `Project with ID '${projectId}' was not found in this workspace`,
          "PROJECT_NOT_FOUND",
        );
      }

      await this.outboxRepo.insert(
        {
          tenantId,
          eventType: "webhook.fanout",
          payload: {
            tenantId,
            event: "project.deleted",
            data: { id: projectId },
            correlationId,
            occurredAt,
          },
        },
        client,
      );

      await auditService.recordInTransaction(client, {
        tenantId,
        actorId,
        action: "project.deleted",
        resourceType: "project",
        resourceId: projectId,
        payload: { projectName: deleted.name, projectKey: deleted.key },
      });
    });

    this.outboxRelay.kick();
  }

  async addMember(
    tenantId: string,
    projectId: string,
    userId: string,
    role: "LEAD" | "CONTRIBUTOR" | "VIEWER",
    actorId: string | null,
  ): Promise<void> {
    const project = await this.projectRepo.findById(tenantId, projectId);
    if (!project) {
      throw new NotFoundError(`Project '${projectId}' not found`, "PROJECT_NOT_FOUND");
    }

    const memberCheck = await pool.query(
      `SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND user_id = $2 LIMIT 1;`,
      [tenantId, userId],
    );
    if (memberCheck.rows.length === 0) {
      throw new BadRequestError(
        `User '${userId}' is not a member of this workspace`,
        "INVALID_PROJECT_MEMBER",
      );
    }

    await withTenantTransaction(tenantId, async (client) => {
      await this.projectRepo.addMember(tenantId, projectId, userId, role, client);
      await auditService.recordInTransaction(client, {
        tenantId,
        actorId,
        action: "project.member_added",
        resourceType: "project",
        resourceId: projectId,
        payload: { userId, role },
      });
    });
    this.outboxRelay.kick();
  }

  async removeMember(
    tenantId: string,
    projectId: string,
    userId: string,
    actorId: string | null,
  ): Promise<void> {
    const removed = await withTenantTransaction(tenantId, async (client) => {
      const ok = await this.projectRepo.removeMember(tenantId, projectId, userId, client);
      if (ok) {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "project.member_removed",
          resourceType: "project",
          resourceId: projectId,
          payload: { userId },
        });
      }
      return ok;
    });
    this.outboxRelay.kick();
    if (!removed) {
      throw new NotFoundError("Project member not found", "PROJECT_MEMBER_NOT_FOUND");
    }
  }

  async listMembers(tenantId: string, projectId: string) {
    const project = await this.projectRepo.findById(tenantId, projectId);
    if (!project) {
      throw new NotFoundError(`Project '${projectId}' not found`, "PROJECT_NOT_FOUND");
    }
    const records = await this.projectRepo.listMembers(tenantId, projectId);
    return records.map(toMemberResponse);
  }

  async setProjectStatus(
    tenantId: string,
    projectId: string,
    status: "ACTIVE" | "ARCHIVED",
    actorId: string | null,
  ): Promise<ProjectResponse> {
    const updated = await withTenantTransaction(tenantId, async (client) => {
      const row = await this.projectRepo.setStatus(tenantId, projectId, status, client);
      if (row) {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: status === "ARCHIVED" ? "project.archived" : "project.unarchived",
          resourceType: "project",
          resourceId: projectId,
          payload: { projectName: row.name, projectKey: row.key },
        });
      }
      return row;
    });
    this.outboxRelay.kick();
    if (!updated) {
      throw new NotFoundError(`Project '${projectId}' not found`, "PROJECT_NOT_FOUND");
    }
    return toProjectResponse(updated);
  }
}

export const projectService = new ProjectService();
