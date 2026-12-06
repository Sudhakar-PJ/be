import { type Request, type Response } from "express";
import { type CreateProjectInput, type UpdateProjectInput } from "./project.schema";
import { projectService, ProjectService } from "./project.service";
import { type PaginationQuery } from "../../lib/pagination";

export class ProjectController {
  constructor(private readonly service: ProjectService = projectService) {}

  /**
   * POST /api/v1/projects
   */
  async createProject(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const userId = req.user!.id;
    const body = req.body as CreateProjectInput;

    const project = await this.service.createProject(tenantId, userId, body);

    res.status(201).json({
      status: "success",
      data: { project },
    });
  }

  /**
   * GET /api/v1/projects
   */
  async listProjects(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const { cursor, limit } = req.query as unknown as PaginationQuery;

    const result = await this.service.listProjects(tenantId, { cursor, limit });

    res.status(200).json({
      status: "success",
      data: {
        projects: result.items,
        pageInfo: result.pageInfo,
      },
    });
  }

  /**
   * GET /api/v1/projects/:id
   */
  async getProjectById(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const projectId = req.params.id as string;

    const project = await this.service.getProjectById(tenantId, projectId);

    res.status(200).json({
      status: "success",
      data: { project },
    });
  }

  /**
   * PATCH /api/v1/projects/:id
   */
  async updateProject(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const projectId = req.params.id as string;
    const body = req.body as UpdateProjectInput;

    const project = await this.service.updateProject(tenantId, projectId, body, {
      userId: req.user!.id,
      tenantRole: req.tenant!.role,
    });

    res.status(200).json({
      status: "success",
      data: { project },
    });
  }

  /**
   * DELETE /api/v1/projects/:id
   */
  async deleteProject(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const projectId = req.params.id as string;

    await this.service.deleteProject(tenantId, projectId, req.user!.id);

    res.status(204).send();
  }

  async addMember(req: Request, res: Response): Promise<void> {
    const { userId, role } = req.body as {
      userId: string;
      role: "LEAD" | "CONTRIBUTOR" | "VIEWER";
    };
    await this.service.addMember(
      req.tenant!.id,
      req.params.id as string,
      userId,
      role,
      req.user!.id,
    );
    res.status(201).json({ status: "success", message: "Project member added" });
  }

  async removeMember(req: Request, res: Response): Promise<void> {
    await this.service.removeMember(
      req.tenant!.id,
      req.params.id as string,
      req.params.userId as string,
      req.user!.id,
    );
    res.status(204).send();
  }

  async listMembers(req: Request, res: Response): Promise<void> {
    const members = await this.service.listMembers(req.tenant!.id, req.params.id as string);
    res.status(200).json({ status: "success", data: { members } });
  }

  async archiveProject(req: Request, res: Response): Promise<void> {
    const project = await this.service.setProjectStatus(
      req.tenant!.id,
      req.params.id as string,
      "ARCHIVED",
      req.user!.id,
    );
    res.status(200).json({ status: "success", data: { project } });
  }

  async unarchiveProject(req: Request, res: Response): Promise<void> {
    const project = await this.service.setProjectStatus(
      req.tenant!.id,
      req.params.id as string,
      "ACTIVE",
      req.user!.id,
    );
    res.status(200).json({ status: "success", data: { project } });
  }
}

export const projectController = new ProjectController();
