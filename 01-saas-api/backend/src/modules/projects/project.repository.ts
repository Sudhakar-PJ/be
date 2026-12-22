import { type PoolClient } from "pg";
import { withTenantTransaction } from "../../config/database";
import {
  type ProjectListOptions,
  type ProjectResponse,
  type ProjectStatus,
  type ProjectVisibility,
} from "./project.schema";
import { buildKeysetPage, resolveKeysetParams, type PaginatedResult } from "../../lib/pagination";

export interface ProjectRecord {
  id: string;
  tenant_id: string;
  name: string;
  key: string;
  description: string | null;
  lead_id: string | null;
  status: ProjectStatus;
  visibility: ProjectVisibility;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

export interface CreateProjectRepoInput {
  id: string;
  name: string;
  key: string;
  description?: string | undefined;
  visibility?: ProjectVisibility | undefined;
  leadId?: string | undefined;
  createdBy: string;
}

export interface UpdateProjectRepoInput {
  name?: string | undefined;
  description?: string | undefined;
  leadId?: string | null | undefined;
  visibility?: ProjectVisibility | undefined;
}

const PROJECT_COLUMNS =
  "id, tenant_id, name, key, description, lead_id, status, visibility, created_by, created_at, updated_at";

/**
 * Transforms a raw snake_case database row into a camelCase API response contract.
 */
export function toProjectResponse(row: ProjectRecord): ProjectResponse {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    key: row.key,
    description: row.description,
    leadId: row.lead_id,
    status: row.status,
    visibility: row.visibility,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class ProjectRepository {
  /**
   * Inserts a new project into the tenant workspace.
   * RLS policy validates that tenant_id matches app.current_tenant.
   */
  async create(
    tenantId: string,
    input: CreateProjectRepoInput,
    client?: PoolClient,
  ): Promise<ProjectRecord> {
    const run = async (c: PoolClient): Promise<ProjectRecord> => {
      const sql = `
        INSERT INTO projects (id, tenant_id, name, key, description, visibility, lead_id, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING ${PROJECT_COLUMNS};
      `;
      const result = await c.query<ProjectRecord>(sql, [
        input.id,
        tenantId,
        input.name,
        input.key,
        input.description ?? null,
        input.visibility ?? "WORKSPACE",
        input.leadId ?? input.createdBy,
        input.createdBy,
      ]);

      const row = result.rows[0];
      if (!row) {
        throw new Error("Failed to insert project record");
      }

      // Auto-assign creator as project LEAD so PRIVATE projects are immediately accessible to them
      await c.query(
        `INSERT INTO project_members (project_id, user_id, tenant_id, role)
         VALUES ($1, $2, $3, 'LEAD')
         ON CONFLICT (project_id, user_id) DO NOTHING;`,
        [row.id, input.createdBy, tenantId],
      );

      return row;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Lists all projects belonging to the active tenant (and visible to the caller under RLS).
   */
  async findAllByTenant(
    tenantId: string,
    options: ProjectListOptions = {},
    client?: PoolClient,
  ): Promise<PaginatedResult<ProjectResponse>> {
    interface ProjectKeysetRow extends ProjectRecord {
      cursor_ts: string;
    }

    const { cursorPayload, limit, fetchLimit } = resolveKeysetParams(options);

    const run = async (c: PoolClient): Promise<PaginatedResult<ProjectResponse>> => {
      const conditions = ["tenant_id = $1", "deleted_at IS NULL"];
      const values: unknown[] = [tenantId];
      let paramIndex = 2;

      if (options.status) {
        conditions.push(`status = $${paramIndex++}`);
        values.push(options.status);
      }

      if (options.q) {
        // A literal substring of the name or key: % and _ in the search aren't wildcards.
        conditions.push(
          `(name ILIKE $${paramIndex} ESCAPE '\\' OR key ILIKE $${paramIndex} ESCAPE '\\')`,
        );
        values.push(`%${options.q.replace(/[\\%_]/g, "\\$&")}%`);
        paramIndex++;
      }

      if (cursorPayload) {
        conditions.push(
          `(created_at, id) < ($${paramIndex++}::timestamptz, $${paramIndex++}::uuid)`,
        );
        values.push(cursorPayload.createdAt, cursorPayload.id);
      }

      values.push(fetchLimit);

      const sql = `
        SELECT
          ${PROJECT_COLUMNS},
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
        FROM projects
        WHERE ${conditions.join(" AND ")}
        ORDER BY created_at DESC, id DESC
        LIMIT $${paramIndex};
      `;

      const result = await c.query<ProjectKeysetRow>(sql, values);
      return buildKeysetPage(result.rows, limit, toProjectResponse);
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Finds a specific project by UUID within the tenant.
   */
  async findById(tenantId: string, id: string, client?: PoolClient): Promise<ProjectRecord | null> {
    const run = async (c: PoolClient): Promise<ProjectRecord | null> => {
      const sql = `
        SELECT ${PROJECT_COLUMNS}
        FROM projects
        WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
        LIMIT 1;
      `;
      const result = await c.query<ProjectRecord>(sql, [tenantId, id]);
      return result.rows[0] ?? null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Finds a project by its unique workspace key within the tenant.
   */
  async findByKey(
    tenantId: string,
    key: string,
    client?: PoolClient,
  ): Promise<ProjectRecord | null> {
    const run = async (c: PoolClient): Promise<ProjectRecord | null> => {
      const sql = `
        SELECT ${PROJECT_COLUMNS}
        FROM projects
        WHERE tenant_id = $1 AND key = $2 AND deleted_at IS NULL
        LIMIT 1;
      `;
      const result = await c.query<ProjectRecord>(sql, [tenantId, key]);
      return result.rows[0] ?? null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Updates project attributes dynamically within the tenant workspace.
   */
  async update(
    tenantId: string,
    id: string,
    input: UpdateProjectRepoInput,
    client?: PoolClient,
  ): Promise<ProjectRecord | null> {
    const run = async (c: PoolClient): Promise<ProjectRecord | null> => {
      const updates: string[] = [];
      const values: unknown[] = [tenantId, id];
      let paramIndex = 3;

      if (input.name !== undefined) {
        updates.push(`name = $${paramIndex++}`);
        values.push(input.name);
      }

      if (input.description !== undefined) {
        updates.push(`description = $${paramIndex++}`);
        values.push(input.description);
      }

      if (input.leadId !== undefined) {
        updates.push(`lead_id = $${paramIndex++}`);
        values.push(input.leadId);
      }

      if (input.visibility !== undefined) {
        updates.push(`visibility = $${paramIndex++}`);
        values.push(input.visibility);
      }

      if (updates.length === 0) {
        return this.findById(tenantId, id, c);
      }

      updates.push(`updated_at = CURRENT_TIMESTAMP`);

      const sql = `
        UPDATE projects
        SET ${updates.join(", ")}
        WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
        RETURNING ${PROJECT_COLUMNS};
      `;

      const result = await c.query<ProjectRecord>(sql, values);
      return result.rows[0] ?? null;
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  /**
   * Deletes a project by ID within the tenant workspace.
   */
  /** Moves the project and its tasks to the trash. Its name and key, or null if not found. */
  async delete(
    tenantId: string,
    id: string,
    client?: PoolClient,
  ): Promise<{ name: string; key: string } | null> {
    const run = async (c: PoolClient): Promise<{ name: string; key: string } | null> => {
      const res = await c.query<{ name: string; key: string }>(
        `UPDATE projects
       SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
       RETURNING name, key;`,
        [tenantId, id],
      );
      const project = res.rows[0];
      if (!project) {
        return null;
      }
      await c.query(
        `UPDATE tasks
       SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND project_id = $2 AND deleted_at IS NULL;`,
        [tenantId, id],
      );
      return { name: project.name, key: project.key };
    };

    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  async addMember(
    tenantId: string,
    projectId: string,
    userId: string,
    role: "LEAD" | "CONTRIBUTOR" | "VIEWER",
    client?: PoolClient,
  ): Promise<void> {
    const run = async (c: PoolClient): Promise<void> => {
      await c.query(
        `INSERT INTO project_members (project_id, user_id, tenant_id, role)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role;`,
        [projectId, userId, tenantId, role],
      );
    };
    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  async removeMember(
    tenantId: string,
    projectId: string,
    userId: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const run = async (c: PoolClient): Promise<boolean> => {
      const res = await c.query(
        `DELETE FROM project_members
         WHERE tenant_id = $1 AND project_id = $2 AND user_id = $3;`,
        [tenantId, projectId, userId],
      );
      return (res.rowCount ?? 0) > 0;
    };
    return client ? run(client) : withTenantTransaction(tenantId, run);
  }

  async listMembers(
    tenantId: string,
    projectId: string,
  ): Promise<
    Array<{ user_id: string; email: string; full_name: string; role: string; created_at: Date }>
  > {
    return withTenantTransaction(tenantId, async (client) => {
      const res = await client.query<{
        user_id: string;
        email: string;
        full_name: string;
        role: string;
        created_at: Date;
      }>(
        `SELECT pm.user_id, u.email, u.full_name, pm.role, pm.created_at
         FROM project_members pm
         JOIN users u ON u.id = pm.user_id
         WHERE pm.tenant_id = $1 AND pm.project_id = $2
         ORDER BY pm.created_at ASC;`,
        [tenantId, projectId],
      );
      return res.rows;
    });
  }

  async setStatus(
    tenantId: string,
    projectId: string,
    status: ProjectStatus,
    client?: PoolClient,
  ): Promise<ProjectRecord | null> {
    const run = async (c: PoolClient): Promise<ProjectRecord | null> => {
      const res = await c.query<ProjectRecord>(
        `UPDATE projects
         SET status = $3, updated_at = CURRENT_TIMESTAMP
         WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
         RETURNING ${PROJECT_COLUMNS};`,
        [tenantId, projectId, status],
      );
      return res.rows[0] ?? null;
    };
    return client ? run(client) : withTenantTransaction(tenantId, run);
  }
}

export const projectRepository = new ProjectRepository();
