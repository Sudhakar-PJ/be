DROP INDEX IF EXISTS idx_auth_tokens_user_id;
DROP INDEX IF EXISTS idx_pats_user_id;
DROP INDEX IF EXISTS idx_webhook_subscriptions_created_by;
DROP INDEX IF EXISTS idx_audit_logs_actor_id;
DROP INDEX IF EXISTS idx_comments_author_id;
DROP INDEX IF EXISTS idx_projects_created_by;
DROP INDEX IF EXISTS idx_tasks_created_by;
DROP INDEX IF EXISTS idx_tasks_assignee_id;

ALTER TABLE webhook_deliveries
    DROP CONSTRAINT IF EXISTS fk_webhook_deliveries_tenant_subscription,
    ADD CONSTRAINT webhook_deliveries_subscription_id_fkey
        FOREIGN KEY (subscription_id) REFERENCES webhook_subscriptions (id) ON DELETE CASCADE;

ALTER TABLE task_labels
    DROP CONSTRAINT IF EXISTS fk_task_labels_tenant_label,
    ADD CONSTRAINT task_labels_label_id_fkey
        FOREIGN KEY (label_id) REFERENCES labels (id) ON DELETE CASCADE;

ALTER TABLE task_labels
    DROP CONSTRAINT IF EXISTS fk_task_labels_tenant_task,
    ADD CONSTRAINT task_labels_task_id_fkey
        FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE CASCADE;

ALTER TABLE comments
    DROP CONSTRAINT IF EXISTS fk_comments_tenant_task,
    ADD CONSTRAINT comments_task_id_fkey
        FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE CASCADE;

ALTER TABLE tasks
    DROP CONSTRAINT IF EXISTS fk_tasks_tenant_project,
    ADD CONSTRAINT tasks_project_id_fkey
        FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE CASCADE;

ALTER TABLE webhook_subscriptions DROP CONSTRAINT IF EXISTS uq_webhook_subscriptions_tenant_id_id;
ALTER TABLE labels DROP CONSTRAINT IF EXISTS uq_labels_tenant_id_id;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS uq_tasks_tenant_id_id;
ALTER TABLE projects DROP CONSTRAINT IF EXISTS uq_projects_tenant_id_id;