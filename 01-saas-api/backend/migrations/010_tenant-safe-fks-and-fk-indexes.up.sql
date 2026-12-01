-- 0. Purge any legacy cross-tenant / orphaned child rows before enforcing composite FKs
DELETE FROM webhook_deliveries wd
WHERE NOT EXISTS (
    SELECT 1 FROM webhook_subscriptions ws
    WHERE ws.tenant_id = wd.tenant_id AND ws.id = wd.subscription_id
);

DELETE FROM task_labels tl
WHERE NOT EXISTS (
    SELECT 1 FROM tasks t
    WHERE t.tenant_id = tl.tenant_id AND t.id = tl.task_id
)
   OR NOT EXISTS (
    SELECT 1 FROM labels l
    WHERE l.tenant_id = tl.tenant_id AND l.id = tl.label_id
);

DELETE FROM comments c
WHERE NOT EXISTS (
    SELECT 1 FROM tasks t
    WHERE t.tenant_id = c.tenant_id AND t.id = c.task_id
);

DELETE FROM tasks t
WHERE NOT EXISTS (
    SELECT 1 FROM projects p
    WHERE p.tenant_id = t.tenant_id AND p.id = t.project_id
);

-- 1. Add composite UNIQUE (tenant_id, id) constraints on parent tables
ALTER TABLE projects
    ADD CONSTRAINT uq_projects_tenant_id_id UNIQUE (tenant_id, id);

ALTER TABLE tasks
    ADD CONSTRAINT uq_tasks_tenant_id_id UNIQUE (tenant_id, id);

ALTER TABLE labels
    ADD CONSTRAINT uq_labels_tenant_id_id UNIQUE (tenant_id, id);

ALTER TABLE webhook_subscriptions
    ADD CONSTRAINT uq_webhook_subscriptions_tenant_id_id UNIQUE (tenant_id, id);

-- 2. Replace single-column FKs with tenant-safe composite FKs
ALTER TABLE tasks
    DROP CONSTRAINT IF EXISTS tasks_project_id_fkey,
    ADD CONSTRAINT fk_tasks_tenant_project
        FOREIGN KEY (tenant_id, project_id)
        REFERENCES projects (tenant_id, id)
        ON DELETE CASCADE;

ALTER TABLE comments
    DROP CONSTRAINT IF EXISTS comments_task_id_fkey,
    ADD CONSTRAINT fk_comments_tenant_task
        FOREIGN KEY (tenant_id, task_id)
        REFERENCES tasks (tenant_id, id)
        ON DELETE CASCADE;

ALTER TABLE task_labels
    DROP CONSTRAINT IF EXISTS task_labels_task_id_fkey,
    ADD CONSTRAINT fk_task_labels_tenant_task
        FOREIGN KEY (tenant_id, task_id)
        REFERENCES tasks (tenant_id, id)
        ON DELETE CASCADE;

ALTER TABLE task_labels
    DROP CONSTRAINT IF EXISTS task_labels_label_id_fkey,
    ADD CONSTRAINT fk_task_labels_tenant_label
        FOREIGN KEY (tenant_id, label_id)
        REFERENCES labels (tenant_id, id)
        ON DELETE CASCADE;

ALTER TABLE webhook_deliveries
    DROP CONSTRAINT IF EXISTS webhook_deliveries_subscription_id_fkey,
    ADD CONSTRAINT fk_webhook_deliveries_tenant_subscription
        FOREIGN KEY (tenant_id, subscription_id)
        REFERENCES webhook_subscriptions (tenant_id, id)
        ON DELETE CASCADE;

-- 3. Index all unindexed user-referencing FK columns (eliminates seq-scans on user delete)
CREATE INDEX IF NOT EXISTS idx_tasks_assignee_id ON tasks (assignee_id);
CREATE INDEX IF NOT EXISTS idx_tasks_created_by ON tasks (created_by);
CREATE INDEX IF NOT EXISTS idx_projects_created_by ON projects (created_by);
CREATE INDEX IF NOT EXISTS idx_comments_author_id ON comments (author_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id ON audit_logs (actor_id);
CREATE INDEX IF NOT EXISTS idx_webhook_subscriptions_created_by ON webhook_subscriptions (created_by);
CREATE INDEX IF NOT EXISTS idx_pats_user_id ON personal_access_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user_id ON auth_tokens (user_id);