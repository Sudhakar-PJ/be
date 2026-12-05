DROP INDEX IF EXISTS idx_tasks_tenant_due_date;
DROP INDEX IF EXISTS idx_tasks_tenant_assignee;
DROP INDEX IF EXISTS idx_tasks_parent;

ALTER TABLE tasks
    DROP CONSTRAINT IF EXISTS chk_tasks_date_range,
    DROP CONSTRAINT IF EXISTS chk_tasks_subtask_requires_parent,
    DROP CONSTRAINT IF EXISTS chk_tasks_epic_no_parent,
    DROP CONSTRAINT IF EXISTS chk_tasks_no_self_parent,
    DROP CONSTRAINT IF EXISTS fk_tasks_tenant_project_parent,
    DROP CONSTRAINT IF EXISTS uq_tasks_tenant_project_id;

ALTER TABLE tasks
    DROP COLUMN IF EXISTS logged_hours,
    DROP COLUMN IF EXISTS estimated_hours,
    DROP COLUMN IF EXISTS due_date,
    DROP COLUMN IF EXISTS start_date,
    DROP COLUMN IF EXISTS parent_task_id,
    DROP COLUMN IF EXISTS issue_type;