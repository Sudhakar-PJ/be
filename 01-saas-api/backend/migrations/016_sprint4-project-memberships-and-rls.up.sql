

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS lead_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'WORKSPACE'
    CHECK (visibility IN ('WORKSPACE', 'PRIVATE'));

CREATE TABLE project_members (
    project_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL DEFAULT 'CONTRIBUTOR'
        CHECK (role IN ('LEAD', 'CONTRIBUTOR', 'VIEWER')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (project_id, user_id),
    CONSTRAINT fk_project_members_tenant_project
        FOREIGN KEY (tenant_id, project_id)
        REFERENCES projects (tenant_id, id)
        ON DELETE CASCADE
);

CREATE INDEX idx_project_members_user ON project_members (tenant_id, user_id);

ALTER TABLE project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_members FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON project_members
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID);

-- Two-Tier RLS Policy on projects
DROP POLICY IF EXISTS tenant_isolation_policy ON projects;
CREATE POLICY tenant_isolation_policy ON projects
    FOR ALL
    USING (
        tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID
        AND (
            visibility = 'WORKSPACE'
            OR NULLIF(current_setting('app.current_user', true), '') IS NULL
            OR current_setting('app.current_tenant_role', true) IN ('OWNER', 'ADMIN')
            OR EXISTS (
                SELECT 1 FROM project_members pm
                WHERE pm.project_id = projects.id
                  AND pm.user_id = NULLIF(current_setting('app.current_user', true), '')::UUID
            )
        )
    );

-- Two-Tier RLS Policy on tasks (inherits project visibility via projects RLS)
DROP POLICY IF EXISTS tenant_isolation_policy ON tasks;
CREATE POLICY tenant_isolation_policy ON tasks
    FOR ALL
    USING (
        tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID
        AND (
            NULLIF(current_setting('app.current_user', true), '') IS NULL
            OR current_setting('app.current_tenant_role', true) IN ('OWNER', 'ADMIN')
            OR EXISTS (
                SELECT 1 FROM projects p
                WHERE p.id = tasks.project_id
                  AND p.tenant_id = tasks.tenant_id
            )
        )
    );