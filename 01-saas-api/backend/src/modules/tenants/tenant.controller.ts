import { type Request, type Response } from "express";
import { type TenantRole } from "../../types/express";
import {
  type CreateInvitationInput,
  type CreateTenantInput,
  type UpdateTenantInput,
} from "./tenant.schema";
import { tenantService, TenantService } from "./tenant.service";

export class TenantController {
  constructor(private readonly service: TenantService = tenantService) {}

  async create(req: Request, res: Response): Promise<void> {
    const tenant = await this.service.createWorkspace(req.user!.id, req.body as CreateTenantInput);
    res.status(201).json({ status: "success", data: { tenant } });
  }

  async list(req: Request, res: Response): Promise<void> {
    const tenants = await this.service.listWorkspaces(req.user!.id);
    res.status(200).json({ status: "success", data: { tenants } });
  }

  async getById(req: Request, res: Response): Promise<void> {
    const tenant = await this.service.getWorkspace(req.tenant!.id);
    res.status(200).json({ status: "success", data: { tenant } });
  }

  async update(req: Request, res: Response): Promise<void> {
    const tenant = await this.service.updateWorkspace(
      req.tenant!.id,
      req.body as UpdateTenantInput,
    );
    res.status(200).json({ status: "success", data: { tenant } });
  }

  async createInvitation(req: Request, res: Response): Promise<void> {
    const result = await this.service.createInvitation(
      req.tenant!.id,
      req.user!.id,
      req.body as CreateInvitationInput,
    );
    res.status(201).json({ status: "success", data: result });
  }

  async listInvitations(req: Request, res: Response): Promise<void> {
    const invitations = await this.service.listPendingInvitations(req.tenant!.id);
    res.status(200).json({ status: "success", data: { invitations } });
  }

  async revokeInvitation(req: Request, res: Response): Promise<void> {
    await this.service.revokeInvitation(req.tenant!.id, req.params.inviteId as string);
    res.status(204).send();
  }

  async previewInvitation(req: Request, res: Response): Promise<void> {
    const preview = await this.service.previewInvitation(req.params.token as string);
    res.status(200).json({ status: "success", data: { invitation: preview } });
  }

  async acceptInvitation(req: Request, res: Response): Promise<void> {
    const result = await this.service.acceptInvitation(
      req.params.token as string,
      req.user!.id,
      req.user!.email,
    );
    res.status(200).json({ status: "success", data: result });
  }

  async listMembers(req: Request, res: Response): Promise<void> {
    const members = await this.service.listMembers(req.tenant!.id);
    res.status(200).json({ status: "success", data: { members } });
  }

  async updateMemberRole(req: Request, res: Response): Promise<void> {
    const { role } = req.body as { role: TenantRole };
    await this.service.updateMemberRole(req.tenant!.id, req.params.userId as string, role);
    res.status(200).json({ status: "success", message: "Member role updated" });
  }

  async removeMember(req: Request, res: Response): Promise<void> {
    await this.service.removeMember(req.tenant!.id, req.params.userId as string);
    res.status(204).send();
  }

  async transferOwnership(req: Request, res: Response): Promise<void> {
    const { newOwnerId } = req.body as { newOwnerId: string };
    await this.service.transferOwnership(req.tenant!.id, req.user!.id, newOwnerId);
    res.status(200).json({ status: "success", message: "Workspace ownership transferred" });
  }
}

export const tenantController = new TenantController();
