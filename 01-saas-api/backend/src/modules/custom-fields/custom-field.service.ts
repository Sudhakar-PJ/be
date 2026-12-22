import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { withTenantTransaction } from "../../config/database";
import { auditService } from "../audit/audit.service";
import { outboxRelayService } from "../../services/outbox-relay.service";
import { BadRequestError, ConflictError, NotFoundError, ValidationError } from "../../lib/apiError";
import {
  type CustomFieldDefinitionRecord,
  customFieldRepository,
  CustomFieldRepository,
  toCustomFieldResponse,
} from "./custom-field.repository";
import {
  type CreateCustomFieldInput,
  type CustomFieldDefinitionResponse,
  type UpdateCustomFieldInput,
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

      // One key means one value on a task, so it must be unique across both scopes: a
      // workspace-wide `env` and a project's `env` would read and write the same value.
      // The indexes cover each scope alone; the per-workspace lock serialises the check.
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0));`, [
        `custom_field_key:${tenantId}`,
      ]);
      const clash = await client.query<{ project_id: string | null }>(
        `SELECT project_id FROM custom_field_definitions
         WHERE tenant_id = $1
           AND LOWER(field_key) = LOWER($2)
           AND ($3::uuid IS NULL OR project_id IS NULL OR project_id = $3::uuid)
         LIMIT 1;`,
        [tenantId, input.fieldKey, input.projectId ?? null],
      );
      const existing = clash.rows[0];
      if (existing) {
        throw new ConflictError(
          existing.project_id === null
            ? `A workspace-wide field already uses the key '${input.fieldKey}'`
            : input.projectId
              ? `This project already has a field with the key '${input.fieldKey}'`
              : `A project already has a field with the key '${input.fieldKey}', so it can't be workspace-wide`,
          "CUSTOM_FIELD_KEY_TAKEN",
        );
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

  async updateDefinition(
    tenantId: string,
    id: string,
    input: UpdateCustomFieldInput,
    actorId: string | null,
  ): Promise<CustomFieldDefinitionResponse> {
    return withTenantTransaction(tenantId, async (client) => {
      const current = await this.repo.findByIdForUpdate(tenantId, id, client);
      if (!current) {
        throw new NotFoundError(
          `Custom field definition '${id}' was not found in this workspace`,
          "CUSTOM_FIELD_NOT_FOUND",
        );
      }

      if (input.options !== undefined) {
        if (current.field_type !== "DROPDOWN" && current.field_type !== "MULTI_SELECT") {
          throw new ValidationError("Validation failed", [
            {
              field: "body.options",
              message: "options is only allowed for DROPDOWN and MULTI_SELECT fields",
            },
          ]);
        }
        const removed = (current.options_json ?? []).filter((o) => !input.options!.includes(o));
        if (removed.length > 0) {
          const inUse = await this.repo.optionsInUse(current, removed, client);
          if (inUse.length > 0) {
            throw new ConflictError(
              `Tasks still use ${inUse.map((o) => `'${o}'`).join(", ")}. Change those tasks first, or keep the option.`,
              "CUSTOM_FIELD_OPTION_IN_USE",
            );
          }
        }
      }

      const updated = await this.repo.update(tenantId, id, input, client);
      await auditService.recordInTransaction(client, {
        tenantId,
        actorId,
        action: "custom_field.updated",
        resourceType: "custom_field",
        resourceId: id,
        payload: { fieldKey: current.field_key, changed: Object.keys(input) },
      });
      return toCustomFieldResponse(updated);
    }).finally(() => outboxRelayService.kick());
  }

  async deleteDefinition(tenantId: string, id: string, actorId: string | null): Promise<void> {
    const deleted = await withTenantTransaction(tenantId, async (client) => {
      const removed = await this.repo.delete(tenantId, id, client);
      if (removed) {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "custom_field.deleted",
          resourceType: "custom_field",
          resourceId: id,
          payload: { fieldName: removed.name, fieldKey: removed.fieldKey },
        });
      }
      return removed !== null;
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
