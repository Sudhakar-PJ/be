DROP INDEX IF EXISTS idx_tasks_tenant_deleted;
ALTER TABLE tasks DROP COLUMN IF EXISTS deleted_at;

DROP INDEX IF EXISTS idx_projects_tenant_deleted;
ALTER TABLE projects DROP COLUMN IF EXISTS deleted_at;

ALTER TABLE users DROP COLUMN IF EXISTS deleted_at;