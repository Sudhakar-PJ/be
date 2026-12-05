-- Project keys must be unique among LIVE projects only. The table-level
-- UNIQUE (tenant_id, key) from 002 also counted soft-deleted (trashed) projects, so a
-- workspace could never reuse a key after deleting a project, and the app-level
-- check (which ignores deleted rows) surfaced it as a 500 instead of a 409.
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_tenant_id_key_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_tenant_key_active
    ON projects (tenant_id, key)
    WHERE deleted_at IS NULL;
