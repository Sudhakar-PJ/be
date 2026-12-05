DROP INDEX IF EXISTS idx_tasks_custom_fields;

ALTER TABLE tasks
    DROP COLUMN IF EXISTS custom_field_values;

DROP POLICY IF EXISTS tenant_isolation_policy ON custom_field_definitions;
DROP TABLE IF EXISTS custom_field_definitions;

DROP POLICY IF EXISTS tenant_isolation_policy ON task_relations;
DROP TABLE IF EXISTS task_relations;