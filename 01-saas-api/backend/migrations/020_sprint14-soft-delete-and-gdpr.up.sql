-- 1. Soft-delete timestamp on users (for GDPR anonymization)
ALTER TABLE users
    ADD COLUMN deleted_at TIMESTAMPTZ;

-- 2. Soft-delete timestamps & partial trash indexes on projects and tasks
ALTER TABLE projects
    ADD COLUMN deleted_at TIMESTAMPTZ;

CREATE INDEX idx_projects_tenant_deleted
    ON projects (tenant_id, deleted_at DESC)
    WHERE deleted_at IS NOT NULL;

ALTER TABLE tasks
    ADD COLUMN deleted_at TIMESTAMPTZ;

CREATE INDEX idx_tasks_tenant_deleted
    ON tasks (tenant_id, deleted_at DESC)
    WHERE deleted_at IS NOT NULL;