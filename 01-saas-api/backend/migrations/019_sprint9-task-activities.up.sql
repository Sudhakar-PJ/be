CREATE TABLE task_activities (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    task_id UUID NOT NULL,
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(50) NOT NULL,
    field_name VARCHAR(50),
    old_value TEXT,
    new_value TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_task_activities_tenant_task
        FOREIGN KEY (tenant_id, task_id)
        REFERENCES tasks (tenant_id, id)
        ON DELETE CASCADE
);

CREATE INDEX idx_task_activities_task
    ON task_activities (tenant_id, task_id, created_at DESC, id DESC);

CREATE INDEX idx_task_activities_actor_id
    ON task_activities (actor_id)
    WHERE actor_id IS NOT NULL;

ALTER TABLE task_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_activities FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON task_activities
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE task_activities TO app_runtime;