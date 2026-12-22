import { type PoolClient } from "pg";
import { withTenantTransaction } from "../../config/database";
import { type CustomFieldDefinitionResponse, type CustomFieldType } from "./custom-field.schema";

export interface CustomFieldDefinitionRecord {
  id: string;
  tenant_id: string;
  project_id: string | null;
  name: string;
  field_key: string;
  field_type: CustomFieldType;
  options_json: string[] | null;
  is_required: boolean;
  created_at: Date;
}

export function toCustomFieldResponse(
  row: CustomFieldDefinitionRecord,
): CustomFieldDefinitionResponse {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    name: row.name,
    fieldKey: row.field_key,
    fieldType: row.field_type,
    options: row.options_json,
    isRequired: row.is_required,
    createdAt: row.created_at.toISOString(),
  };
}

export class CustomFieldRepository {
  async create(
    tenantId: string,
    input: {
      id: string;
      projectId?: string | undefined;
      name: string;
      fieldKey: string;
      fieldType: CustomFieldType;
      options?: string[] | undefined;
      isRequired: boolean;
    },
    client?: PoolClient,
  ): Promise<CustomFieldDefinitionRecord> {
    const run = async (c: PoolClient): Promise<CustomFieldDefinitionRecord> => {
      const sql = `
        INSERT INTO custom_field_definitions (
          id, tenant_id, project_id, name, field_key, field_type, options_json, is_required
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
        RETURNING id, tenant_id, project_id, name, field_key, field_type, options_json, is_required, created_at;
      `;
      const result = await c.query<CustomFieldDefinitionRecord>(sql, [
        input.id,
        tenantId,
        input.projectId ?? null,
        input.name,
        input.fieldKey,
        input.fieldType,
        input.options ? JSON.stringify(input.options) : null,
        input.isRequired,
      ]);

      const row = result.rows[0];
      if (!row) {
        throw new Error("Failed to create custom field definition");
      }
      return row;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Lists definitions applicable to a project (tenant-wide + project-scoped),
   * or all tenant-wide definitions if projectId is omitted.
   */
  async listApplicable(
    tenantId: string,
    projectId?: string,
    client?: PoolClient,
  ): Promise<CustomFieldDefinitionRecord[]> {
    const run = async (c: PoolClient): Promise<CustomFieldDefinitionRecord[]> => {
      const sql = projectId
        ? `
          SELECT id, tenant_id, project_id, name, field_key, field_type, options_json, is_required, created_at
          FROM custom_field_definitions
          WHERE tenant_id = $1 AND (project_id IS NULL OR project_id = $2)
          ORDER BY created_at ASC, id ASC;
        `
        : `
          SELECT id, tenant_id, project_id, name, field_key, field_type, options_json, is_required, created_at
          FROM custom_field_definitions
          WHERE tenant_id = $1
          ORDER BY created_at ASC, id ASC;
        `;
      const params = projectId ? [tenantId, projectId] : [tenantId];
      const result = await c.query<CustomFieldDefinitionRecord>(sql, params);
      return result.rows;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  async findByIdForUpdate(
    tenantId: string,
    id: string,
    client: PoolClient,
  ): Promise<CustomFieldDefinitionRecord | null> {
    const result = await client.query<CustomFieldDefinitionRecord>(
      `SELECT id, tenant_id, project_id, name, field_key, field_type, options_json, is_required, created_at
       FROM custom_field_definitions
       WHERE tenant_id = $1 AND id = $2
       FOR UPDATE;`,
      [tenantId, id],
    );
    return result.rows[0] ?? null;
  }

  /** Which of `options` live tasks in the field's scope still hold (as a value or in a list). */
  async optionsInUse(
    definition: CustomFieldDefinitionRecord,
    options: string[],
    client: PoolClient,
  ): Promise<string[]> {
    const result = await client.query<{ option: string }>(
      `SELECT opt AS option
       FROM unnest($4::text[]) AS opt
       WHERE EXISTS (
         SELECT 1 FROM tasks
         WHERE tenant_id = $1
           AND deleted_at IS NULL
           AND ($2::uuid IS NULL OR project_id = $2::uuid)
           AND (custom_field_values -> $3) ? opt
       );`,
      [definition.tenant_id, definition.project_id, definition.field_key, options],
    );
    return result.rows.map((row) => row.option);
  }

  async update(
    tenantId: string,
    id: string,
    changes: {
      name?: string | undefined;
      options?: string[] | undefined;
      isRequired?: boolean | undefined;
    },
    client: PoolClient,
  ): Promise<CustomFieldDefinitionRecord> {
    const result = await client.query<CustomFieldDefinitionRecord>(
      `UPDATE custom_field_definitions
       SET name = COALESCE($3, name),
           options_json = COALESCE($4::jsonb, options_json),
           is_required = COALESCE($5, is_required)
       WHERE tenant_id = $1 AND id = $2
       RETURNING id, tenant_id, project_id, name, field_key, field_type, options_json, is_required, created_at;`,
      [
        tenantId,
        id,
        changes.name ?? null,
        changes.options ? JSON.stringify(changes.options) : null,
        changes.isRequired ?? null,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Custom field definition vanished during update");
    return row;
  }

  /** Deletes the definition; answers its name and key (for the audit entry), or null. */
  async delete(
    tenantId: string,
    id: string,
    client?: PoolClient,
  ): Promise<{ name: string; fieldKey: string } | null> {
    const run = async (c: PoolClient) => {
      const sql = `
        DELETE FROM custom_field_definitions
        WHERE tenant_id = $1 AND id = $2
        RETURNING name, field_key;
      `;
      const result = await c.query<{ name: string; field_key: string }>(sql, [tenantId, id]);
      const row = result.rows[0];
      return row ? { name: row.name, fieldKey: row.field_key } : null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }
}

export const customFieldRepository = new CustomFieldRepository();
