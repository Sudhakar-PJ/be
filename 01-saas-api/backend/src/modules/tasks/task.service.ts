import { uuidv7 } from "uuidv7";
import { ConflictError, NotFoundError, BadRequestError } from "../../lib/apiError";
import { decodeCursor } from "../../lib/pagination";
import { projectRepository, ProjectRepository } from "../projects/project.repository";
import {
  type CreateTaskInput,
  type ListTasksQuery,
  type PaginatedTasksResponse,
  type TaskResponse,
  type UpdateTaskInput,
} from "./task.schema";
import { taskRepository, TaskRepository, toTaskResponse } from "./task.repository";
import { userRepository, UserRepository } from "../auth/user.repository";
import { enqueueTaskAssignedNotification } from "../../jobs/queues";
import { getCorrelationId } from "../../lib/context";
import { logger } from "../../config/logger";
import {
  webhookDispatcherService,
  WebhookDispatcherService,
} from "../../services/webhook-dispatcher.service";
import { pool, withTenantTransaction } from "../../config/database";
import { tasksCreatedTotal } from "../../metrics/business.metrics";
import { auditService } from "../audit/audit.service";

export class TaskService {
  constructor(
    private readonly taskRepo: TaskRepository = taskRepository,
    private readonly projectRepo: ProjectRepository = projectRepository,
    private readonly userRepo: UserRepository = userRepository,
    private readonly webhookDispatcher: WebhookDispatcherService = webhookDispatcherService,
  ) {}

  /**
   * Creates a new task within a project.
   * Resolves the next sequential project number and generates a UUID v7 ID.
   */
  // Target file: 01-saas-api/backend/src/modules/tasks/task.service.ts

  /**
   * Creates a new task within a project.
   * Serializes task numbering per project via row-level locking to prevent race condition collisions.
   */
  // Target file: 01-saas-api/backend/src/modules/tasks/task.service.ts

  /**
   * Creates a new task within a project.
   * Serializes task numbering per project via row-level locking to prevent race condition collisions.
   */
  async createTask(
    tenantId: string,
    userId: string,
    input: CreateTaskInput,
  ): Promise<TaskResponse> {
    const taskId = uuidv7();

    const record = await withTenantTransaction(tenantId, async (client) => {
      // 1. Lock the project row for update: serializes task numbering within this project
      const projectRes = await client.query(
        `SELECT id FROM projects WHERE id = $1 AND tenant_id = $2 FOR UPDATE;`,
        [input.projectId, tenantId],
      );

      if (projectRes.rows.length === 0) {
        throw new NotFoundError(
          `Project with ID '${input.projectId}' was not found in this workspace`,
          "PROJECT_NOT_FOUND",
        );
      }

      // Verify assignee belongs to this workspace if assigned
      if (input.assigneeId) {
        const memberCheck = await client.query(
          `SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND user_id = $2;`,
          [tenantId, input.assigneeId],
        );
        if (memberCheck.rows.length === 0) {
          throw new BadRequestError(
            `Assignee with ID '${input.assigneeId}' is not an active member of this workspace`,
            "INVALID_ASSIGNEE",
          );
        }
      }

      // 2. Resolve next sequential task number safely under the project row lock
      const nextNumber = await this.taskRepo.getNextTaskNumber(tenantId, input.projectId, client);

      // 3. Persist task record
      return this.taskRepo.create(
        tenantId,
        {
          id: taskId,
          projectId: input.projectId,
          number: nextNumber,
          title: input.title,
          description: input.description,
          status: input.status ?? "TODO",
          priority: input.priority ?? "MEDIUM",
          assigneeId: input.assigneeId,
          createdBy: userId,
        },
        client,
      );
    });

    // 4. Asynchronously notify assignee if assigned
    if (record.assignee_id) {
      try {
        const [assignee, assigner] = await Promise.all([
          this.userRepo.findById(record.assignee_id),
          this.userRepo.findById(userId),
        ]);
        if (assignee) {
          await enqueueTaskAssignedNotification({
            correlationId: getCorrelationId() ?? taskId,
            tenantId,
            actorId: userId,
            enqueuedAt: new Date().toISOString(),
            taskId: record.id,
            taskNumber: record.number,
            taskTitle: record.title,
            projectId: record.project_id,
            assigneeId: assignee.id,
            assigneeEmail: assignee.email,
            assignerName: assigner?.full_name ?? "Workspace Admin",
          });
        }
      } catch (err) {
        logger.error({ err, taskId: record.id }, "Failed to enqueue task assignment notification");
      }
    }

    const response = toTaskResponse(record);

    // 5. Fan out task.created webhook event
    await this.webhookDispatcher.dispatch({
      tenantId,
      actorId: userId,
      event: "task.created",
      data: { ...response },
    });

    auditService
      .recordEvent({
        tenantId,
        actorId: userId,
        action: "task.created",
        resourceType: "task",
        resourceId: record.id,
        payload: {
          title: record.title,
          projectId: record.project_id,
          number: record.number,
          priority: record.priority,
        },
      })
      .catch((err) => {
        logger.error({ err, taskId: record.id }, "Failed to record task.created audit log");
      });

    tasksCreatedTotal.inc({ priority: response.priority });

    return response;
  }

  /**
   * Lists tasks using cursor-based keyset pagination, filters, and full-text search.
   */
  async listTasks(tenantId: string, query: ListTasksQuery): Promise<PaginatedTasksResponse> {
    // Decode cursor if provided
    const cursorPayload = query.cursor ? decodeCursor(query.cursor) : undefined;
    const limit = query.limit ? Number(query.limit) : 20;
    return this.taskRepo.listWithKeyset(tenantId, {
      projectId: query.projectId,
      status: query.status,
      priority: query.priority,
      search: query.search,
      cursorPayload,
      limit: isNaN(limit) ? 20 : limit,
    });
  }

  /**
   * Retrieves a single task by UUID within the tenant workspace.
   */
  async getTaskById(tenantId: string, taskId: string): Promise<TaskResponse> {
    const record = await this.taskRepo.findById(tenantId, taskId);
    if (!record) {
      throw new NotFoundError(
        `Task with ID '${taskId}' was not found in this workspace`,
        "TASK_NOT_FOUND",
      );
    }

    return toTaskResponse(record);
  }

  /**
   * Updates an existing task with Optimistic Concurrency Control.
   * Throws 409 Conflict if another user/process updated the version concurrently.
   */
  async updateTask(
    tenantId: string,
    taskId: string,
    input: UpdateTaskInput,
  ): Promise<TaskResponse> {
    // 1. Verify assignee belongs to this workspace if being updated
    if (input.assigneeId) {
      const memberCheck = await pool.query(
        `SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND user_id = $2;`,
        [tenantId, input.assigneeId],
      );
      if (memberCheck.rows.length === 0) {
        throw new BadRequestError(
          `Assignee with ID '${input.assigneeId}' is not an active member of this workspace`,
          "INVALID_ASSIGNEE",
        );
      }
    }

    // 2. Execute OCC update
    const { record, concurrencyConflict } = await this.taskRepo.updateWithOCC(tenantId, taskId, {
      version: input.version,
      title: input.title,
      description: input.description,
      status: input.status,
      priority: input.priority,
      assigneeId: input.assigneeId,
    });

    if (concurrencyConflict) {
      throw new ConflictError(
        `This task was modified by another transaction. Please refresh and try again.`,
        "TASK_CONCURRENCY_CONFLICT",
      );
    }

    if (!record) {
      throw new NotFoundError(
        `Task with ID '${taskId}' was not found in this workspace`,
        "TASK_NOT_FOUND",
      );
    }

    if (input.assigneeId && record.assignee_id === input.assigneeId) {
      try {
        const [assignee, assigner] = await Promise.all([
          this.userRepo.findById(input.assigneeId),
          this.userRepo.findById(record.created_by),
        ]);
        if (assignee) {
          await enqueueTaskAssignedNotification({
            correlationId: getCorrelationId() ?? taskId,
            tenantId,
            actorId: record.created_by,
            enqueuedAt: new Date().toISOString(),
            taskId: record.id,
            taskNumber: record.number,
            taskTitle: record.title,
            projectId: record.project_id,
            assigneeId: assignee.id,
            assigneeEmail: assignee.email,
            assignerName: assigner?.full_name ?? "A team member",
          });
        }
      } catch (err) {
        logger.error(
          { err, taskId: record.id },
          "Failed to enqueue task:assigned notification on update",
        );
      }
    }

    const response = toTaskResponse(record);

    await this.webhookDispatcher.dispatch({
      tenantId,
      event: "task.updated",
      data: { ...response },
    });

    auditService
      .recordEvent({
        tenantId,
        actorId: null,
        action: "task.updated",
        resourceType: "task",
        resourceId: record.id,
        payload: { ...input },
      })
      .catch((err) => {
        logger.error({ err, taskId: record.id }, "Failed to record task.updated audit log");
      });

    return response;
  }

  /**
   * Deletes a task by UUID from the tenant workspace.
   */
  async deleteTask(tenantId: string, taskId: string): Promise<void> {
    const deleted = await this.taskRepo.delete(tenantId, taskId);
    if (!deleted) {
      throw new NotFoundError(
        `Task with ID '${taskId}' was not found in this workspace`,
        "TASK_NOT_FOUND",
      );
    }
    auditService
      .recordEvent({
        tenantId,
        actorId: null,
        action: "task.deleted",
        resourceType: "task",
        resourceId: taskId,
      })
      .catch((err) => {
        logger.error({ err, taskId: taskId }, "Failed to record task.deleted audit log");
      });

    await this.webhookDispatcher.dispatch({
      tenantId,
      event: "task.deleted",
      data: { id: taskId },
    });
  }
}

export const taskService = new TaskService();
