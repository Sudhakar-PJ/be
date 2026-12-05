-- Projects RLS: separate read visibility from write admission.
--
-- 016 declared the two-tier policy as `FOR ALL USING (...)` with no WITH CHECK, so
-- Postgres reused the visibility predicate as the write check. A MEMBER creating a
-- PRIVATE project failed: the new row has no project_members entry yet, so it was
-- "invisible" to its own creator and the INSERT ... RETURNING was rejected.
--
-- Read (USING): unchanged, plus the project's creator can always see it.
-- Write (WITH CHECK): tenant isolation only. Who may change visibility / lead is an
-- application-level rule (project.service.ts), not a row-visibility rule.

DROP POLICY IF EXISTS tenant_isolation_policy ON projects;
CREATE POLICY tenant_isolation_policy ON projects
    FOR ALL
    USING (
        tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID
        AND (
            visibility = 'WORKSPACE'
            OR NULLIF(current_setting('app.current_user', true), '') IS NULL
            OR current_setting('app.current_tenant_role', true) IN ('OWNER', 'ADMIN')
            OR created_by = NULLIF(current_setting('app.current_user', true), '')::UUID
            OR EXISTS (
                SELECT 1 FROM project_members pm
                WHERE pm.project_id = projects.id
                  AND pm.user_id = NULLIF(current_setting('app.current_user', true), '')::UUID
            )
        )
    )
    WITH CHECK (
        tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID
    );
