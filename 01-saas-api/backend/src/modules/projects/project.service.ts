import { uuidv7 } from "uuidv7";
import { withTenantTransaction } from "../../config/database";
import { logger } from "../../config/logger";
import { ConflictError, NotFoundError } from "../../lib/apiError";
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
} from "./project.schema";
import { type KeysetOptions, type PaginatedResult } from "../../lib/pagination";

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

    const { record, response } = await withTenantTransaction(tenantId, async (client) => {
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
        },
        client,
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

      return { record: created, response: dto };
    });

    this.outboxRelay.kick();

    auditService
      .recordEvent({
        tenantId,
        actorId: userId,
        action: "project.created",
        resourceType: "project",
        resourceId: record.id,
        payload: { name: record.name, key: record.key },
      })
      .catch((err) => {
        logger.error({ err, projectId: record.id }, "Failed to record project.created audit log");
      });

    projectsCreatedTotal.inc();

    return response;
  }

  /**
   * Retrieves all projects within the tenant workspace.
   */
  async listProjects(
    tenantId: string,
    options: KeysetOptions = {},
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

      return dto;
    });

    this.outboxRelay.kick();

    auditService
      .recordEvent({
        tenantId,
        actorId: null,
        action: "project.updated",
        resourceType: "project",
        resourceId: projectId,
        payload: { updates: input },
      })
      .catch((err) => {
        logger.error({ err, projectId }, "Failed to record project.updated audit log");
      });

    return response;
  }

  /**
   * Deletes a project and atomically writes its outbox event.
   */
  async deleteProject(tenantId: string, projectId: string): Promise<void> {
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
    });

    this.outboxRelay.kick();

    auditService
      .recordEvent({
        tenantId,
        actorId: null,
        action: "project.deleted",
        resourceType: "project",
        resourceId: projectId,
      })
      .catch((err) => {
        logger.error({ err, projectId }, "Failed to record project.deleted audit log");
      });
  }
}

export const projectService = new ProjectService();
