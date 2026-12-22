import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { withTenantTransaction } from "../../config/database";
import { ApiError, BadRequestError, ConflictError, NotFoundError } from "../../lib/apiError";
import { getCorrelationId } from "../../lib/context";
import { extractMentionTokens } from "../../lib/mentions";
import { decodeCursor, type PaginatedResult } from "../../lib/pagination";
import { tasksCreatedTotal } from "../../metrics/business.metrics";
import { outboxRelayService, OutboxRelayService } from "../../services/outbox-relay.service";
import { auditService } from "../audit/audit.service";
import { outboxRepository, OutboxRepository } from "../outbox/outbox.repository";
import { userRepository, UserRepository } from "../users/user.repository";
import {
  type AssigneeFilter,
  taskRepository,
  TaskRepository,
  toTaskResponse,
} from "./task.repository";
import {
  type CreateTaskInput,
  type ListTaskActivityQuery,
  type ListTasksQuery,
  type PaginatedTasksResponse,
  type SubtasksResponse,
  type TaskResponse,
  type UpdateTaskInput,
  type BoardQuery,
  TASK_STATUSES,
} from "./task.schema";
import {
  computeTaskFieldDiffs,
  taskActivityRepository,
  TaskActivityRepository,
  type TaskActivityResponse,
} from "./task-activity.repository";
import {
  taskRelationRepository,
  TaskRelationRepository,
  toTaskRelationResponse,
} from "./task-relation.repository";
import { type CreateTaskRelationInput, type TaskRelationResponse } from "./task-relation.schema";
import { customFieldService, CustomFieldService } from "../custom-fields/custom-field.service";

export class TaskService {
  constructor(
    private readonly taskRepo: TaskRepository = taskRepository,
    private readonly userRepo: UserRepository = userRepository,
    private readonly outboxRepo: OutboxRepository = outboxRepository,
    private readonly outboxRelay: OutboxRelayService = outboxRelayService,
    private readonly relationRepo: TaskRelationRepository = taskRelationRepository,
    private readonly customFieldSvc: CustomFieldService = customFieldService,
    private readonly activityRepo: TaskActivityRepository = taskActivityRepository,
  ) {}

  private async recordMentionEvents(
    tenantId: string,
    actorId: string,
    task: { id: string; number: number; title: string; project_id: string },
    text: string | null | undefined,
    correlationId: string,
    occurredAt: string,
    client: PoolClient,
    previousText?: string | null,
  ): Promise<void> {
    // On edits, only *newly added* mentions notify; re-saving a description must not
    // re-ping everyone already mentioned in it.
    const alreadyMentioned = new Set(extractMentionTokens(previousText));
    const tokens = extractMentionTokens(text).filter((t) => !alreadyMentioned.has(t));
    if (tokens.length === 0) {
      return;
    }

    const mentioned = await this.activityRepo.resolveMentionedMembers(
      tenantId,
      tokens,
      actorId,
      client,
      task.project_id,
    );
    if (mentioned.length === 0) {
      return;
    }

    await this.activityRepo.insertMany(
      tenantId,
      mentioned.map((m) => ({
        taskId: task.id,
        actorId,
        action: "USER_MENTIONED",
        metadata: { mentionedUserId: m.id, mentionedEmail: m.email },
      })),
      client,
    );

    await this.outboxRepo.insert(
      {
        tenantId,
        eventType: "webhook.fanout",
        payload: {
          tenantId,
          actorId,
          event: "task.mentioned",
          data: {
            taskId: task.id,
            taskNumber: task.number,
            taskTitle: task.title,
            projectId: task.project_id,
            mentionedUsers: mentioned.map((m) => ({ id: m.id, email: m.email })),
          },
          correlationId,
          occurredAt,
        },
      },
      client,
    );
  }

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

    const { response } = await withTenantTransaction(tenantId, async (client) => {
      // 1. Lock the project row for update: serializes task numbering within this project
      const projectRes = await client.query<{ status: string }>(
        `SELECT status FROM projects WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL FOR UPDATE;`,
        [input.projectId, tenantId],
      );

      const project = projectRes.rows[0];
      if (!project) {
        throw new NotFoundError(
          `Project with ID '${input.projectId}' was not found in this workspace`,
          "PROJECT_NOT_FOUND",
        );
      }
      // An archived project is read-only for new work until it's unarchived.
      if (project.status === "ARCHIVED") {
        throw new ConflictError(
          "This project is archived. Unarchive it to add tasks.",
          "PROJECT_ARCHIVED",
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

      // 4. Validate custom field values against applicable definitions
      await this.customFieldSvc.validateTaskCustomFields(
        tenantId,
        input.projectId,
        input.customFieldValues ?? {},
        { checkRequired: true },
        client,
      );

      // 5. Resolve next sequential task number safely under the project row lock
      const nextNumber = await this.taskRepo.getNextTaskNumber(tenantId, input.projectId, client);

      // 6. Persist task record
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
          customFieldValues: input.customFieldValues,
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

      // 8. Record TASK_CREATED activity + @mentions
      await this.activityRepo.insertMany(
        tenantId,
        [{ taskId: created.id, actorId: userId, action: "TASK_CREATED" }],
        client,
      );
      await this.recordMentionEvents(
        tenantId,
        userId,
        created,
        input.description,
        correlationId,
        occurredAt,
        client,
      );

      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: userId,
        action: "task.created",
        resourceType: "task",
        resourceId: created.id,
        payload: {
          title: created.title,
          projectId: created.project_id,
          number: created.number,
          priority: created.priority,
          issueType: created.issue_type,
        },
      });

      return { record: created, response: dto };
    });

    this.outboxRelay.kick();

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
    const limit = query.limit ? Number(query.limit) : 20;

    let assigneeFilter: AssigneeFilter | undefined;
    if (query.assignee && query.assignee.length > 0) {
      const userIds = query.assignee
        .filter((a) => a !== "unassigned")
        .map((a) => (a === "me" ? userId : a));
      assigneeFilter = {
        userIds: [...new Set(userIds)],
        unassigned: query.assignee.includes("unassigned"),
      };
    }

    const customFieldFilter = query.customField
      ? (JSON.parse(query.customField) as Record<string, unknown>)
      : undefined;

    return this.taskRepo.listWithKeyset(tenantId, {
      projectId: query.projectId,
      status: query.status,
      priority: query.priority,
      issueType: query.issueType,
      parentTaskId: query.parentTaskId,
      assigneeFilter,
      reporterId: query.reporter,
      customFieldFilter,
      customFieldAnyFilter: query.customFieldAny,
      dueBefore: query.dueBefore,
      dueAfter: query.dueAfter,
      search: query.search,
      sort: query.sort,
      includeTotal: query.includeTotal,
      cursor: query.cursor,
      limit: isNaN(limit) ? 20 : limit,
    });
  }

  /** Every status column's first page, in board order, in one round trip. */
  async getBoard(tenantId: string, userId: string, query: BoardQuery) {
    const project = await withTenantTransaction(tenantId, (client) =>
      client.query(
        `SELECT 1 FROM projects WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL;`,
        [tenantId, query.projectId],
      ),
    );
    if (project.rows.length === 0) {
      throw new NotFoundError(
        `Project with ID '${query.projectId}' was not found in this workspace`,
        "PROJECT_NOT_FOUND",
      );
    }
    const columns = [];
    for (const status of TASK_STATUSES) {
      const page = await this.listTasks(tenantId, userId, {
        ...query,
        status: [status],
        sort: "board",
        includeTotal: true,
        cursor: undefined,
      });
      columns.push({ status, items: page.items, pageInfo: page.pageInfo });
    }
    return { columns };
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

    const { response } = await withTenantTransaction(tenantId, async (client) => {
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
        await this.taskRepo.acquireHierarchyWriteLock(tenantId, client);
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

      // 2b. A task that has children cannot become a SUBTASK (SUBTASKs are leaves)
      if (input.issueType === "SUBTASK") {
        await this.taskRepo.acquireHierarchyWriteLock(tenantId, client);
        if (await this.taskRepo.hasChildren(tenantId, taskId, client)) {
          throw new BadRequestError(
            "A task with child tasks cannot be converted to a SUBTASK",
            "INVALID_ISSUE_TYPE_CHANGE",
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

      // 4. Validate custom field values if provided
      if (input.customFieldValues !== undefined) {
        const existingForCustomFields = await this.taskRepo.findById(tenantId, taskId, client);
        if (!existingForCustomFields) {
          throw new NotFoundError(
            `Task with ID '${taskId}' was not found in this workspace`,
            "TASK_NOT_FOUND",
          );
        }
        await this.customFieldSvc.validateTaskCustomFields(
          tenantId,
          existingForCustomFields.project_id,
          input.customFieldValues,
          { checkRequired: false },
          client,
        );
      }

      // 4b. Board order: a placement, or a move to another column (lands on top).
      let boardPosition: string | undefined;
      if (input.boardPlacement !== undefined || input.status !== undefined) {
        const current = await this.taskRepo.findById(tenantId, taskId, client);
        if (!current) {
          throw new NotFoundError(
            `Task with ID '${taskId}' was not found in this workspace`,
            "TASK_NOT_FOUND",
          );
        }
        const targetStatus = input.status ?? current.status;
        if (input.boardPlacement !== undefined || targetStatus !== current.status) {
          const position = await this.taskRepo.boardPositionFor(
            tenantId,
            { id: taskId, projectId: current.project_id },
            targetStatus,
            input.boardPlacement ?? {},
            client,
          );
          if (position === null) {
            throw new ConflictError(
              "The cards around this one have moved. Refresh the board and try again.",
              "BOARD_ORDER_CHANGED",
            );
          }
          boardPosition = position;
        }
      }

      // 5. Execute OCC update and capture pre-update assignee + snapshot atomically
      const {
        record: updated,
        previousAssigneeId,
        previousSnapshot,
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
          customFieldValues: input.customFieldValues,
          startDate: input.startDate,
          dueDate: input.dueDate,
          estimatedHours: input.estimatedHours,
          loggedHours: input.loggedHours,
          boardPosition,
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

      if (previousSnapshot) {
        const diffs = computeTaskFieldDiffs(taskId, userId, previousSnapshot, updated);
        await this.activityRepo.insertMany(tenantId, diffs, client);
      }

      if (input.description !== undefined) {
        await this.recordMentionEvents(
          tenantId,
          userId,
          updated,
          input.description,
          correlationId,
          occurredAt,
          client,
          previousSnapshot?.description ?? null,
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

      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: userId,
        action: "task.updated",
        resourceType: "task",
        resourceId: updated.id,
        payload: { ...input },
      });

      return { record: updated, response: dto };
    });

    this.outboxRelay.kick();

    return response;
  }

  /**
   * Lists chronological activity timeline for a task using keyset pagination.
   */
  async listTaskActivity(
    tenantId: string,
    taskId: string,
    query: ListTaskActivityQuery,
  ): Promise<PaginatedResult<TaskActivityResponse>> {
    return withTenantTransaction(tenantId, async (client) => {
      const task = await this.taskRepo.findById(tenantId, taskId, client);
      if (!task) {
        throw new NotFoundError(
          `Task with ID '${taskId}' was not found in this workspace`,
          "TASK_NOT_FOUND",
        );
      }

      const cursorPayload = query.cursor ? decodeCursor(query.cursor) : undefined;
      const limit = query.limit ? Number(query.limit) : 20;

      return this.activityRepo.listByTask(
        tenantId,
        taskId,
        { cursorPayload, limit: isNaN(limit) ? 20 : limit },
        client,
      );
    });
  }

  /**
   * Deletes a task by UUID and atomically records its webhook.fanout outbox event.
   */
  async deleteTask(tenantId: string, userId: string, taskId: string): Promise<void> {
    const correlationId = getCorrelationId() ?? taskId;
    const occurredAt = new Date().toISOString();

    await withTenantTransaction(tenantId, async (client) => {
      // Its key and title for the audit entry: the log names what was deleted.
      const label = (await this.taskRepo.findLabels(tenantId, [taskId], client)).get(taskId);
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

      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: userId,
        action: "task.deleted",
        resourceType: "task",
        resourceId: taskId,
        ...(label ? { payload: { taskKey: label.taskKey, title: label.title } } : {}),
      });
    });

    this.outboxRelay.kick();
  }

  /**
   * Creates a dependency or link between two tasks, enforcing DAG cycle detection
   * for BLOCKS / BLOCKED_BY edges under a tenant-scoped advisory lock.
   */
  async createRelation(
    tenantId: string,
    userId: string,
    sourceTaskId: string,
    input: CreateTaskRelationInput,
  ): Promise<TaskRelationResponse> {
    if (sourceTaskId === input.targetTaskId) {
      throw new BadRequestError(
        "A task cannot have a relation to itself",
        "CIRCULAR_DEPENDENCY_DETECTED",
      );
    }

    return withTenantTransaction(tenantId, async (client) => {
      await this.relationRepo.acquireRelationWriteLock(tenantId, client);

      const [source, target] = await Promise.all([
        this.taskRepo.findById(tenantId, sourceTaskId, client),
        this.taskRepo.findById(tenantId, input.targetTaskId, client),
      ]);

      if (!source) {
        throw new NotFoundError(
          `Task with ID '${sourceTaskId}' was not found in this workspace`,
          "TASK_NOT_FOUND",
        );
      }
      if (!target) {
        throw new NotFoundError(
          `Target task with ID '${input.targetTaskId}' was not found in this workspace`,
          "TASK_NOT_FOUND",
        );
      }

      if (input.relationType === "BLOCKS" || input.relationType === "BLOCKED_BY") {
        const blockerId = input.relationType === "BLOCKS" ? sourceTaskId : input.targetTaskId;
        const blockedId = input.relationType === "BLOCKS" ? input.targetTaskId : sourceTaskId;

        const hasCycle = await this.relationRepo.wouldCreateBlockerCycle(
          tenantId,
          blockerId,
          blockedId,
          client,
        );
        if (hasCycle) {
          throw new BadRequestError(
            "Adding this blocker relation would create a circular dependency",
            "CIRCULAR_DEPENDENCY_DETECTED",
          );
        }
      }

      const created = await this.relationRepo.create(
        tenantId,
        {
          id: uuidv7(),
          sourceTaskId,
          targetTaskId: input.targetTaskId,
          relationType: input.relationType,
          createdBy: userId,
        },
        client,
      );

      const labels = await this.taskRepo.findLabels(
        tenantId,
        [sourceTaskId, input.targetTaskId],
        client,
      );
      await auditService.recordInTransaction(client, {
        tenantId,
        actorId: userId,
        action: "task.relation_added",
        resourceType: "task",
        resourceId: sourceTaskId,
        payload: {
          relationId: created.id,
          relationType: input.relationType,
          targetTaskId: input.targetTaskId,
          ...relationLabels(labels, sourceTaskId, input.targetTaskId),
        },
      });

      return toTaskRelationResponse(created);
    }).finally(() => this.outboxRelay.kick());
  }

  /**
   * Lists all relations where the given task is either source or target.
   */
  async listRelations(tenantId: string, taskId: string): Promise<TaskRelationResponse[]> {
    return withTenantTransaction(tenantId, async (client) => {
      const task = await this.taskRepo.findById(tenantId, taskId, client);
      if (!task) {
        throw new NotFoundError(
          `Task with ID '${taskId}' was not found in this workspace`,
          "TASK_NOT_FOUND",
        );
      }

      const rows = await this.relationRepo.listForTask(tenantId, taskId, client);
      return rows.map(toTaskRelationResponse);
    });
  }

  /**
   * Deletes a task relation by ID.
   */
  async deleteRelation(
    tenantId: string,
    taskId: string,
    relationId: string,
    actorId: string | null,
  ): Promise<void> {
    const deleted = await withTenantTransaction(tenantId, async (client) => {
      const removed = await this.relationRepo.delete(tenantId, taskId, relationId, client);
      if (removed) {
        const otherId =
          removed.sourceTaskId === taskId ? removed.targetTaskId : removed.sourceTaskId;
        const labels = await this.taskRepo.findLabels(tenantId, [taskId, otherId], client);
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "task.relation_removed",
          resourceType: "task",
          resourceId: taskId,
          payload: { relationId, ...relationLabels(labels, taskId, otherId) },
        });
      }
      return removed !== null;
    });
    this.outboxRelay.kick();
    if (!deleted) {
      throw new NotFoundError(
        `Relation with ID '${relationId}' was not found on task '${taskId}'`,
        "RELATION_NOT_FOUND",
      );
    }
  }
}

/**
 * The names a relation's audit entry shows: `{ taskKey, otherTaskKey, otherTitle }`, each
 * left out when that task can't be read.
 */
function relationLabels(
  labels: Map<string, { taskKey: string; title: string }>,
  taskId: string,
  otherId: string,
): { taskKey?: string; otherTaskKey?: string; otherTitle?: string } {
  const own = labels.get(taskId);
  const other = labels.get(otherId);
  return {
    ...(own ? { taskKey: own.taskKey } : {}),
    ...(other ? { otherTaskKey: other.taskKey, otherTitle: other.title } : {}),
  };
}

export const taskService = new TaskService();
