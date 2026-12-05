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
