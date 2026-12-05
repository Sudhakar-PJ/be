-- 1. Task Relations Table (Directed Acyclic Graph for Blockers & Links)
CREATE TABLE task_relations (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_task_id UUID NOT NULL,
    target_task_id UUID NOT NULL,
    relation_type VARCHAR(20) NOT NULL
        CHECK (relation_type IN ('BLOCKS', 'BLOCKED_BY', 'RELATES_TO', 'DUPLICATES')),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_task_relations_no_self_link
        CHECK (source_task_id <> target_task_id),
    CONSTRAINT fk_task_relations_tenant_source
        FOREIGN KEY (tenant_id, source_task_id)
        REFERENCES tasks (tenant_id, id)
        ON DELETE CASCADE,
    CONSTRAINT fk_task_relations_tenant_target
        FOREIGN KEY (tenant_id, target_task_id)
        REFERENCES tasks (tenant_id, id)
        ON DELETE CASCADE,
    CONSTRAINT uq_task_relations_edge
        UNIQUE (tenant_id, source_task_id, target_task_id, relation_type)
);

CREATE INDEX idx_task_relations_tenant_source
    ON task_relations (tenant_id, source_task_id);

CREATE INDEX idx_task_relations_tenant_target
    ON task_relations (tenant_id, target_task_id);

ALTER TABLE task_relations ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_relations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON task_relations
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE task_relations TO app_runtime;

-- 2. Custom Field Definitions Table (Tenant-Wide or Project-Scoped)
CREATE TABLE custom_field_definitions (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    project_id UUID,
    name VARCHAR(50) NOT NULL,
    field_key VARCHAR(50) NOT NULL,
    field_type VARCHAR(20) NOT NULL
        CHECK (field_type IN ('TEXT', 'NUMBER', 'DROPDOWN', 'DATE', 'MULTI_SELECT')),
    options_json JSONB,
    is_required BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_custom_fields_tenant_project
        FOREIGN KEY (tenant_id, project_id)
        REFERENCES projects (tenant_id, id)
        ON DELETE CASCADE
);

CREATE UNIQUE INDEX uq_custom_fields_tenant_key
    ON custom_field_definitions (tenant_id, LOWER(field_key))
    WHERE project_id IS NULL;

CREATE UNIQUE INDEX uq_custom_fields_project_key
    ON custom_field_definitions (tenant_id, project_id, LOWER(field_key))
    WHERE project_id IS NOT NULL;

ALTER TABLE custom_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON custom_field_definitions
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE custom_field_definitions TO app_runtime;

-- 3. Add JSONB Custom Field Values + GIN Index to Tasks
ALTER TABLE tasks
    ADD COLUMN custom_field_values JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX idx_tasks_custom_fields
    ON tasks USING GIN (custom_field_values jsonb_path_ops);