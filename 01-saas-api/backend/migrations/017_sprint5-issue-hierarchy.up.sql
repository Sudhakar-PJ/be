-- 1. Add Issue Hierarchy, Scheduling, and Estimation columns to tasks
ALTER TABLE tasks
    ADD COLUMN issue_type VARCHAR(20) NOT NULL DEFAULT 'TASK'
        CHECK (issue_type IN ('EPIC', 'TASK', 'BUG', 'SUBTASK')),
    ADD COLUMN parent_task_id UUID,
    ADD COLUMN start_date TIMESTAMPTZ,
    ADD COLUMN due_date TIMESTAMPTZ,
    ADD COLUMN estimated_hours NUMERIC(6, 2) CHECK (estimated_hours >= 0),
    ADD COLUMN logged_hours NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (logged_hours >= 0);

-- 2. Enforce same-tenant + same-project parenting via composite UNIQUE + FK
ALTER TABLE tasks
    ADD CONSTRAINT uq_tasks_tenant_project_id UNIQUE (tenant_id, project_id, id),
    ADD CONSTRAINT fk_tasks_tenant_project_parent
        FOREIGN KEY (tenant_id, project_id, parent_task_id)
        REFERENCES tasks (tenant_id, project_id, id)
        ON DELETE CASCADE;

-- 3. Structural hierarchy & date-range invariants
ALTER TABLE tasks
    ADD CONSTRAINT chk_tasks_no_self_parent
        CHECK (parent_task_id IS NULL OR parent_task_id <> id),
    ADD CONSTRAINT chk_tasks_epic_no_parent
        CHECK (issue_type <> 'EPIC' OR parent_task_id IS NULL),
    ADD CONSTRAINT chk_tasks_subtask_requires_parent
        CHECK (issue_type <> 'SUBTASK' OR parent_task_id IS NOT NULL),
    ADD CONSTRAINT chk_tasks_date_range
        CHECK (start_date IS NULL OR due_date IS NULL OR due_date >= start_date);

-- 4. Indexes for hierarchy lookups & multi-dimensional filtering
CREATE INDEX idx_tasks_parent
    ON tasks (tenant_id, parent_task_id)
    WHERE parent_task_id IS NOT NULL;

CREATE INDEX idx_tasks_tenant_assignee
    ON tasks (tenant_id, assignee_id)
    WHERE assignee_id IS NOT NULL;

CREATE INDEX idx_tasks_tenant_due_date
    ON tasks (tenant_id, due_date)
    WHERE due_date IS NOT NULL;