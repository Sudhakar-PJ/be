import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { withTenantTransaction } from "../../config/database";
import { auditService } from "../audit/audit.service";
import { outboxRelayService } from "../../services/outbox-relay.service";
import { BadRequestError, NotFoundError } from "../../lib/apiError";
import {
  type CustomFieldDefinitionRecord,
  customFieldRepository,
  CustomFieldRepository,
  toCustomFieldResponse,
} from "./custom-field.repository";
import {
  type CreateCustomFieldInput,
  type CustomFieldDefinitionResponse,
} from "./custom-field.schema";

export type CustomFieldValues = Record<string, unknown>;

export class CustomFieldService {
  constructor(private readonly repo: CustomFieldRepository = customFieldRepository) {}

  async createDefinition(
    tenantId: string,
    input: CreateCustomFieldInput,
    actorId: string | null,
  ): Promise<CustomFieldDefinitionResponse> {
    return withTenantTransaction(tenantId, async (client) => {
      if (input.projectId) {
        const proj = await client.query(
          `SELECT 1 FROM projects WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL;`,
          [tenantId, input.projectId],
        );
        if (proj.rows.length === 0) {
          throw new NotFoundError(
            `Project with ID '${input.projectId}' was not found in this workspace`,
            "PROJECT_NOT_FOUND",
          );
        }
      }

      const created = await this.repo.create(
        tenantId,
        {
          id: uuidv7(),
          projectId: input.projectId,
          name: input.name,
          fieldKey: input.fieldKey,
          fieldType: input.fieldType,
          options: input.options,
          isRequired: input.isRequired,
        },
        client,
      );

      await auditService.recordInTransaction(client, {
        tenantId,
        actorId,
        action: "custom_field.created",
        resourceType: "custom_field",
        resourceId: created.id,
        payload: {
          projectId: input.projectId ?? null,
          fieldKey: input.fieldKey,
          fieldType: input.fieldType,
          isRequired: input.isRequired ?? false,
        },
      });

      return toCustomFieldResponse(created);
    }).finally(() => outboxRelayService.kick());
  }

  async listDefinitions(
    tenantId: string,
    projectId?: string,
  ): Promise<CustomFieldDefinitionResponse[]> {
    const rows = await this.repo.listApplicable(tenantId, projectId);
    return rows.map(toCustomFieldResponse);
  }

  async deleteDefinition(tenantId: string, id: string, actorId: string | null): Promise<void> {
    const deleted = await withTenantTransaction(tenantId, async (client) => {
      const ok = await this.repo.delete(tenantId, id, client);
      if (ok) {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "custom_field.deleted",
          resourceType: "custom_field",
          resourceId: id,
        });
      }
      return ok;
    });
    outboxRelayService.kick();
    if (!deleted) {
      throw new NotFoundError(
        `Custom field definition '${id}' was not found in this workspace`,
        "CUSTOM_FIELD_NOT_FOUND",
      );
    }
  }

  /**
   * Validates task customFieldValues against applicable tenant + project definitions.
   */
  async validateTaskCustomFields(
    tenantId: string,
    projectId: string,
    values: CustomFieldValues,
    options: { checkRequired: boolean },
    client: PoolClient,
  ): Promise<void> {
    const definitions = await this.repo.listApplicable(tenantId, projectId, client);
    const defMap = new Map<string, CustomFieldDefinitionRecord>();
    for (const def of definitions) {
      defMap.set(def.field_key, def);
    }

    if (options.checkRequired) {
      for (const def of definitions) {
        if (
          def.is_required &&
          (values[def.field_key] === undefined || values[def.field_key] === null)
        ) {
          throw new BadRequestError(
            `Required custom field '${def.field_key}' is missing`,
            "INVALID_CUSTOM_FIELD_VALUE",
          );
        }
      }
    }

    for (const [key, val] of Object.entries(values)) {
      const def = defMap.get(key);
      if (!def) {
        throw new BadRequestError(
          `Unknown custom field '${key}' for this project`,
          "UNKNOWN_CUSTOM_FIELD",
        );
      }

      if (val === null) {
        if (def.is_required) {
          throw new BadRequestError(
            `Required custom field '${key}' cannot be null`,
            "INVALID_CUSTOM_FIELD_VALUE",
          );
        }
        continue;
      }

      this.assertFieldValueType(def, val);
    }
  }

  private assertFieldValueType(def: CustomFieldDefinitionRecord, val: unknown): void {
    switch (def.field_type) {
      case "TEXT":
        if (typeof val !== "string") {
          throw new BadRequestError(
            `Custom field '${def.field_key}' must be a string`,
            "INVALID_CUSTOM_FIELD_VALUE",
          );
        }
        break;

      case "NUMBER":
        if (typeof val !== "number" || !Number.isFinite(val)) {
          throw new BadRequestError(
            `Custom field '${def.field_key}' must be a finite number`,
            "INVALID_CUSTOM_FIELD_VALUE",
          );
        }
        break;

      case "DATE":
        if (typeof val !== "string" || Number.isNaN(Date.parse(val))) {
          throw new BadRequestError(
            `Custom field '${def.field_key}' must be a valid ISO-8601 date string`,
            "INVALID_CUSTOM_FIELD_VALUE",
          );
        }
        break;

      case "DROPDOWN": {
        const allowed = def.options_json ?? [];
        if (typeof val !== "string" || !allowed.includes(val)) {
          throw new BadRequestError(
            `Custom field '${def.field_key}' must be one of: ${allowed.join(", ")}`,
            "INVALID_CUSTOM_FIELD_VALUE",
          );
        }
        break;
      }

      case "MULTI_SELECT": {
        const allowed = def.options_json ?? [];
        if (
          !Array.isArray(val) ||
          !val.every((v) => typeof v === "string" && allowed.includes(v))
        ) {
          throw new BadRequestError(
            `Custom field '${def.field_key}' must be an array of: ${allowed.join(", ")}`,
            "INVALID_CUSTOM_FIELD_VALUE",
          );
        }
        break;
      }
    }
  }
}

export const customFieldService = new CustomFieldService();
