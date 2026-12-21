import { type Request, type Response } from "express";
import { type CreateCustomFieldInput, type UpdateCustomFieldInput } from "./custom-field.schema";
import { customFieldService, CustomFieldService } from "./custom-field.service";

export class CustomFieldController {
  constructor(private readonly service: CustomFieldService = customFieldService) {}

  async create(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const body = req.body as CreateCustomFieldInput;

    const customField = await this.service.createDefinition(tenantId, body, req.user!.id);
    res.status(201).json({
      status: "success",
      data: { customField },
    });
  }

  async list(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const projectId = req.query.projectId as string | undefined;

    const customFields = await this.service.listDefinitions(tenantId, projectId);
    res.status(200).json({
      status: "success",
      data: { customFields },
    });
  }

  async update(req: Request, res: Response): Promise<void> {
    const customField = await this.service.updateDefinition(
      req.tenant!.id,
      req.params.id as string,
      req.body as UpdateCustomFieldInput,
      req.user!.id,
    );
    res.status(200).json({ status: "success", data: { customField } });
  }

  async remove(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const id = req.params.id as string;

    await this.service.deleteDefinition(tenantId, id, req.user!.id);
    res.status(204).send();
  }
}

export const customFieldController = new CustomFieldController();
