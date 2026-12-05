import { uuidv7 } from "uuidv7";
import { withTenantTransaction } from "../../config/database";
import { logger } from "../../config/logger";
import { ApiError, BadRequestError, ConflictError, NotFoundError } from "../../lib/apiError";
import { getCorrelationId } from "../../lib/context";
import { decodeCursor } from "../../lib/pagination";
import { tasksCreatedTotal } from "../../metrics/business.metrics";
import { outboxRelayService, OutboxRelayService } from "../../services/outbox-relay.service";
import { auditService } from "../audit/audit.service";
import { outboxRepository, OutboxRepository } from "../outbox/outbox.repository";
import { projectRepository, ProjectRepository } from "../projects/project.repository";
import { userRepository, UserRepository } from "../users/user.repository";
import {
  type AssigneeFilter,
  taskRepository,
  TaskRepository,
  toTaskResponse,
} from "./task.repository";
import {
  type CreateTaskInput,
  type ListTasksQuery,
  type PaginatedTasksResponse,
  type SubtasksResponse,
  type TaskResponse,
  type UpdateTaskInput,
} from "./task.schema";

export class TaskService {
  constructor(
    private readonly taskRepo: TaskRepository = taskRepository,
    private readonly _projectRepo: ProjectRepository = projectRepository,
    private readonly userRepo: UserRepository = userRepository,
    private readonly outboxRepo: OutboxRepository = outboxRepository,
    private readonly outboxRelay: OutboxRelayService = outboxRelayService,
  ) {}

  /**
   * Creates a new task within a project and atomically records all downstream
   * notification and webhook outbox events inside the same PostgreSQL transaction.
   */
  async createTask(
    tenantId: string,
    userId: string,
    input: CreateTaskInput,
  ): Promise<TaskResponse> {
    const taskId = uuidv7();
    const correlationId = getCorrelationId() ?? taskId;
    const occurredAt = new Date().toISOString();

    const { record, response } = await withTenantTransaction(tenantId, async (client) => {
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

      // 2. Validate parent task hierarchy rules if parentTaskId is provided
      if (input.parentTaskId) {
        const parent = await this.taskRepo.findById(tenantId, input.parentTaskId, client);
        if (!parent) {
          throw new NotFoundError(
            `Parent task with ID '${input.parentTaskId}' was not found in this workspace`,
            "PARENT_TASK_NOT_FOUND",
          );
        }
        if (parent.project_id !== input.projectId) {
          throw new BadRequestError(
            "Parent task must belong to the same project",
            "CROSS_PROJECT_PARENT_MISMATCH",
          );
        }
        if (parent.issue_type === "SUBTASK") {
          throw new BadRequestError(
            "A SUBTASK cannot have child tasks",
            "INVALID_PARENT_ISSUE_TYPE",
          );
        }
      }

      // 3. Verify assignee belongs to this workspace if assigned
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

      // 4. Resolve next sequential task number safely under the project row lock
      const nextNumber = await this.taskRepo.getNextTaskNumber(tenantId, input.projectId, client);

      // 5. Persist task record
      const created = await this.taskRepo.create(
        tenantId,
        {
          id: taskId,
          projectId: input.projectId,
          number: nextNumber,
          title: input.title,
          description: input.description,
          status: input.status ?? "TODO",
          priority: input.priority ?? "MEDIUM",
          issueType: input.issueType ?? "TASK",
          parentTaskId: input.parentTaskId,
          assigneeId: input.assigneeId,
          createdBy: userId,
          startDate: input.startDate,
          dueDate: input.dueDate,
          estimatedHours: input.estimatedHours,
        },
        client,
      );

      // 6. Enqueue assignment email into outbox inside the same transaction
      if (created.assignee_id) {
        const [assignee, assigner] = await Promise.all([
          this.userRepo.findById(created.assignee_id, client),
          this.userRepo.findById(userId, client),
        ]);
        if (assignee) {
          await this.outboxRepo.insert(
            {
              tenantId,
              eventType: "job.task_assigned",
              payload: {
                correlationId,
                tenantId,
                actorId: userId,
                enqueuedAt: occurredAt,
                taskId: created.id,
                taskNumber: created.number,
                taskTitle: created.title,
                projectId: created.project_id,
                assigneeId: assignee.id,
                assigneeEmail: assignee.email,
                assignerName: assigner?.full_name ?? "Workspace Admin",
              },
            },
            client,
          );
        }
      }

      const dto = toTaskResponse(created);

      // 7. Enqueue webhook fan-out into outbox inside the same transaction
      await this.outboxRepo.insert(
        {
          tenantId,
          eventType: "webhook.fanout",
          payload: {
            tenantId,
            actorId: userId,
            event: "task.created",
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
        action: "task.created",
        resourceType: "task",
        resourceId: record.id,
        payload: {
          title: record.title,
          projectId: record.project_id,
          number: record.number,
          priority: record.priority,
          issueType: record.issue_type,
        },
      })
      .catch((err) => {
        logger.error({ err, taskId: record.id }, "Failed to record task.created audit log");
      });

    tasksCreatedTotal.inc({ priority: response.priority });

    return response;
  }

  /**
   * Lists tasks using cursor-based keyset pagination, multi-dimensional filters, and full-text search.
   */
  async listTasks(
    tenantId: string,
    userId: string,
    query: ListTasksQuery,
  ): Promise<PaginatedTasksResponse> {
    const cursorPayload = query.cursor ? decodeCursor(query.cursor) : undefined;
    const limit = query.limit ? Number(query.limit) : 20;

    let assigneeFilter: AssigneeFilter | undefined;
    if (query.assignee === "unassigned") {
      assigneeFilter = { mode: "unassigned" };
    } else if (query.assignee === "me") {
      assigneeFilter = { mode: "user", userId };
    } else if (query.assignee) {
      assigneeFilter = { mode: "user", userId: query.assignee };
    }

    return this.taskRepo.listWithKeyset(tenantId, {
      projectId: query.projectId,
      status: query.status,
      priority: query.priority,
      issueType: query.issueType,
      parentTaskId: query.parentTaskId,
      assigneeFilter,
      reporterId: query.reporter,
      dueBefore: query.dueBefore,
      dueAfter: query.dueAfter,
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
   * Lists direct subtasks under a parent task along with a recursive progress rollup.
   */
  async getSubtasks(tenantId: string, parentTaskId: string): Promise<SubtasksResponse> {
    return withTenantTransaction(tenantId, async (client) => {
      const parent = await this.taskRepo.findById(tenantId, parentTaskId, client);
      if (!parent) {
        throw new NotFoundError(
          `Task with ID '${parentTaskId}' was not found in this workspace`,
          "TASK_NOT_FOUND",
        );
      }

      const { items, progress } = await this.taskRepo.findSubtasksWithRollup(
        tenantId,
        parentTaskId,
        client,
      );

      return {
        parentId: parentTaskId,
        progress,
        items: items.map(toTaskResponse),
      };
    });
  }

  /**
   * Updates an existing task with Optimistic Concurrency Control and writes
   * downstream outbox events atomically inside the same transaction.
   */
  async updateTask(
    tenantId: string,
    userId: string,
    taskId: string,
    input: Omit<UpdateTaskInput, "version"> & { version: number },
    options?: { useHttpPrecondition?: boolean },
  ): Promise<TaskResponse> {
    const correlationId = getCorrelationId() ?? taskId;
    const occurredAt = new Date().toISOString();

    const { record, response } = await withTenantTransaction(tenantId, async (client) => {
      // 1. Verify assignee belongs to this workspace if being updated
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

      // 2. Validate reparenting & cycle detection if parentTaskId is being set
      if (input.parentTaskId) {
        if (input.parentTaskId === taskId) {
          throw new ConflictError("A task cannot be its own parent", "CIRCULAR_HIERARCHY_DETECTED");
        }

        const [currentTask, newParent] = await Promise.all([
          this.taskRepo.findById(tenantId, taskId, client),
          this.taskRepo.findById(tenantId, input.parentTaskId, client),
        ]);

        if (!currentTask) {
          throw new NotFoundError(
            `Task with ID '${taskId}' was not found in this workspace`,
            "TASK_NOT_FOUND",
          );
        }
        if (!newParent) {
          throw new NotFoundError(
            `Parent task with ID '${input.parentTaskId}' was not found in this workspace`,
            "PARENT_TASK_NOT_FOUND",
          );
        }
        if (newParent.project_id !== currentTask.project_id) {
          throw new BadRequestError(
            "Parent task must belong to the same project",
            "CROSS_PROJECT_PARENT_MISMATCH",
          );
        }
        if (newParent.issue_type === "SUBTASK") {
          throw new BadRequestError(
            "A SUBTASK cannot have child tasks",
            "INVALID_PARENT_ISSUE_TYPE",
          );
        }

        const hasCycle = await this.taskRepo.wouldCreateCycle(
          tenantId,
          taskId,
          input.parentTaskId,
          client,
        );
        if (hasCycle) {
          throw new ConflictError(
            "Reparenting this task would create a circular hierarchy",
            "CIRCULAR_HIERARCHY_DETECTED",
          );
        }
      }

      // 3. Enforce workflow closure rule: parent cannot move to DONE with open descendants
      if (input.status === "DONE") {
        const hasOpen = await this.taskRepo.hasOpenDescendants(tenantId, taskId, client);
        if (hasOpen) {
          throw new ConflictError(
            "Cannot mark task as DONE while child tasks are still open",
            "OPEN_SUBTASKS_EXIST",
          );
        }
      }

      // 4. Execute OCC update and capture pre-update assignee atomically
      const {
        record: updated,
        previousAssigneeId,
        concurrencyConflict,
      } = await this.taskRepo.updateWithOCC(
        tenantId,
        taskId,
        {
          version: input.version,
          title: input.title,
          description: input.description,
          status: input.status,
          priority: input.priority,
          assigneeId: input.assigneeId,
          issueType: input.issueType,
          parentTaskId: input.parentTaskId,
          startDate: input.startDate,
          dueDate: input.dueDate,
          estimatedHours: input.estimatedHours,
          loggedHours: input.loggedHours,
        },
        client,
      );

      if (concurrencyConflict) {
        if (options?.useHttpPrecondition) {
          throw new ApiError(
            412,
            "Precondition Failed",
            "Resource state does not match the provided If-Match ETag. Please refresh and retry.",
            "PRECONDITION_FAILED",
            true,
          );
        }
        throw new ConflictError(
          `This task was modified by another transaction. Please refresh and try again.`,
          "TASK_CONCURRENCY_CONFLICT",
        );
      }

      if (!updated) {
        throw new NotFoundError(
          `Task with ID '${taskId}' was not found in this workspace`,
          "TASK_NOT_FOUND",
        );
      }

      // 5. Outbox notification only when assignee actually changed to a new non-null user
      if (
        input.assigneeId &&
        updated.assignee_id === input.assigneeId &&
        previousAssigneeId !== updated.assignee_id
      ) {
        const [assignee, assigner] = await Promise.all([
          this.userRepo.findById(input.assigneeId, client),
          this.userRepo.findById(userId, client),
        ]);
        if (assignee) {
          await this.outboxRepo.insert(
            {
              tenantId,
              eventType: "job.task_assigned",
              payload: {
                correlationId,
                tenantId,
                actorId: userId,
                enqueuedAt: occurredAt,
                taskId: updated.id,
                taskNumber: updated.number,
                taskTitle: updated.title,
                projectId: updated.project_id,
                assigneeId: assignee.id,
                assigneeEmail: assignee.email,
                assignerName: assigner?.full_name ?? "Workspace Admin",
              },
            },
            client,
          );
        }
      }

      const dto = toTaskResponse(updated);

      // 6. Outbox webhook event with real actorId
      await this.outboxRepo.insert(
        {
          tenantId,
          eventType: "webhook.fanout",
          payload: {
            tenantId,
            actorId: userId,
            event: "task.updated",
            data: { ...dto },
            correlationId,
            occurredAt,
          },
        },
        client,
      );

      return { record: updated, response: dto };
    });

    this.outboxRelay.kick();

    auditService
      .recordEvent({
        tenantId,
        actorId: userId,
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
   * Deletes a task by UUID and atomically records its webhook.fanout outbox event.
   */
  async deleteTask(tenantId: string, userId: string, taskId: string): Promise<void> {
    const correlationId = getCorrelationId() ?? taskId;
    const occurredAt = new Date().toISOString();

    await withTenantTransaction(tenantId, async (client) => {
      const deleted = await this.taskRepo.delete(tenantId, taskId, client);
      if (!deleted) {
        throw new NotFoundError(
          `Task with ID '${taskId}' was not found in this workspace`,
          "TASK_NOT_FOUND",
        );
      }

      await this.outboxRepo.insert(
        {
          tenantId,
          eventType: "webhook.fanout",
          payload: {
            tenantId,
            actorId: userId,
            event: "task.deleted",
            data: { id: taskId },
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
        actorId: userId,
        action: "task.deleted",
        resourceType: "task",
        resourceId: taskId,
      })
      .catch((err) => {
        logger.error({ err, taskId }, "Failed to record task.deleted audit log");
      });
  }
}

export const taskService = new TaskService();
