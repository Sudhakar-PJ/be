DROP POLICY IF EXISTS tenant_isolation_policy ON tasks;
CREATE POLICY tenant_isolation_policy ON tasks
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID);

DROP POLICY IF EXISTS tenant_isolation_policy ON projects;
CREATE POLICY tenant_isolation_policy ON projects
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID);

DROP TABLE IF EXISTS project_members;

ALTER TABLE projects
  DROP COLUMN IF EXISTS visibility,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS lead_id;