-- Migration 036: a GIN index for the task list's custom-field filters.
--
-- GET /tasks?customField= and ?customFieldAny= test custom_field_values with JSON
-- containment (@>): customFieldAny ORs one containment test per option. Without an index
-- each test scans the tenant's tasks; with it, each is a bitmap index scan and the ORs
-- combine as a BitmapOr. jsonb_path_ops is smaller and faster than the default jsonb_ops
-- and supports @>, the only operator these filters use.
--
-- Note: plain CREATE INDEX briefly blocks writes to tasks while it builds. On a large
-- production table, create it by hand with CREATE INDEX CONCURRENTLY first (outside a
-- transaction); IF NOT EXISTS then makes this migration a no-op.

CREATE INDEX IF NOT EXISTS idx_tasks_custom_field_values_gin
    ON tasks USING GIN (custom_field_values jsonb_path_ops);
