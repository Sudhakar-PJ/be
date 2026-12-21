import { type Request, type Response } from "express";
import {
  type CreateTaskInput,
  type ListTaskActivityQuery,
  type ListTasksQuery,
  type UpdateTaskInput,
  type BoardQuery,
} from "./task.schema";
import { taskService, TaskService } from "./task.service";
import { BadRequestError } from "../../lib/apiError";
import { CreateTaskRelationInput } from "./task-relation.schema";

function formatTaskEtag(version: number): string {
  return `"v${version}"`;
}

function parseIfMatchVersion(headerValue: string | string[] | undefined): number | undefined {
  if (headerValue === undefined) {
    return undefined;
  }

  const raw = (Array.isArray(headerValue) ? headerValue[0] : headerValue)?.trim();
  if (!raw) {
    return undefined;
  }

  // Strip optional weak prefix (W/) and surrounding quotes ("v1" -> v1)
  const unquoted = raw.replace(/^W\//i, "").replace(/^"|"$/g, "").trim();
  const match = /^v(\d+)$/i.exec(unquoted);
  if (!match) {
    throw new BadRequestError(
      "Invalid If-Match ETag format. Expected '\"v<version>\"'",
      "INVALID_IF_MATCH_HEADER",
    );
  }

  const version = Number(match[1]);
  if (!Number.isInteger(version) || version < 1) {
    throw new BadRequestError(
      "If-Match version must be a positive integer",
      "INVALID_IF_MATCH_HEADER",
    );
  }

  return version;
}

export class TaskController {
  constructor(private readonly service: TaskService = taskService) {}

  /**
   * POST /api/v1/tasks
   */
  async createTask(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const userId = req.user!.id;
    const body = req.body as CreateTaskInput;

    const task = await this.service.createTask(tenantId, userId, body);

    res.setHeader("ETag", formatTaskEtag(task.version));

    res.status(201).json({
      status: "success",
      data: { task },
    });
  }

  /**
   * GET /api/v1/tasks
   */
  async listTasks(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const userId = req.user!.id;
    const query = req.query as unknown as ListTasksQuery;

    const result = await this.service.listTasks(tenantId, userId, query);

    res.status(200).json({
      status: "success",
      data: result,
    });
  }

  /**
   * GET /api/v1/tasks/board
   */
  async getBoard(req: Request, res: Response): Promise<void> {
    const board = await this.service.getBoard(
      req.tenant!.id,
      req.user!.id,
      req.query as unknown as BoardQuery,
    );
    res.status(200).json({ status: "success", data: board });
  }

  /**
   * GET /api/v1/tasks/:id/subtasks
   */
  async getSubtasks(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const taskId = req.params.id as string;

    const result = await this.service.getSubtasks(tenantId, taskId);

    res.status(200).json({
      status: "success",
      data: result,
    });
  }

  /**
   * GET /api/v1/tasks/:id
   */
  async getTaskById(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const taskId = req.params.id as string;

    const task = await this.service.getTaskById(tenantId, taskId);

    res.setHeader("ETag", formatTaskEtag(task.version));

    res.status(200).json({
      status: "success",
      data: { task },
    });
  }

  /**
   * PATCH /api/v1/tasks/:id
   */
  /**
   * PATCH /api/v1/tasks/:id
   */
  async updateTask(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const userId = req.user!.id;
    const taskId = req.params.id as string;
    const body = req.body as UpdateTaskInput;

    const ifMatchVersion = parseIfMatchVersion(req.headers["if-match"]);
    if (
      ifMatchVersion !== undefined &&
      body.version !== undefined &&
      ifMatchVersion !== body.version
    ) {
      throw new BadRequestError(
        "If-Match header version does not match body version",
        "VERSION_MISMATCH",
      );
    }

    const expectedVersion = ifMatchVersion ?? body.version;
    if (expectedVersion === undefined) {
      throw new BadRequestError(
        "Either 'If-Match' header or 'version' body field is required for optimistic concurrency control",
        "MISSING_CONCURRENCY_VERSION",
      );
    }

    const task = await this.service.updateTask(
      tenantId,
      userId,
      taskId,
      { ...body, version: expectedVersion },
      { useHttpPrecondition: ifMatchVersion !== undefined },
    );

    res.setHeader("ETag", formatTaskEtag(task.version));
    res.status(200).json({
      status: "success",
      data: { task },
    });
  }

  /**
   * GET /api/v1/tasks/:id/activity
   */
  async listTaskActivity(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const taskId = req.params.id as string;
    const query = req.query as unknown as ListTaskActivityQuery;

    const result = await this.service.listTaskActivity(tenantId, taskId, query);

    res.status(200).json({
      status: "success",
      data: result,
    });
  }

  /**
   * DELETE /api/v1/tasks/:id
   */
  async deleteTask(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const userId = req.user!.id;
    const taskId = req.params.id as string;

    await this.service.deleteTask(tenantId, userId, taskId);

    res.status(204).send();
  }

  /**
   * POST /api/v1/tasks/:id/relations
   */
  async createRelation(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const userId = req.user!.id;
    const taskId = req.params.id as string;
    const body = req.body as CreateTaskRelationInput;

    const relation = await this.service.createRelation(tenantId, userId, taskId, body);

    res.status(201).json({
      status: "success",
      data: { relation },
    });
  }

  /**
   * GET /api/v1/tasks/:id/relations
   */
  async listRelations(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const taskId = req.params.id as string;

    const relations = await this.service.listRelations(tenantId, taskId);

    res.status(200).json({
      status: "success",
      data: { relations },
    });
  }

  /**
   * DELETE /api/v1/tasks/:id/relations/:relationId
   */
  async deleteRelation(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const taskId = req.params.id as string;
    const relationId = req.params.relationId as string;

    await this.service.deleteRelation(tenantId, taskId, relationId, req.user!.id);

    res.status(204).send();
  }
}

export const taskController = new TaskController();
