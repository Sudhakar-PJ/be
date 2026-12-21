-- Migration 032: hand-set order of cards within a board column.
--
-- Lower comes first. Existing tasks keep today's order (newest first) by starting from the
-- negated creation time; new tasks get the same from the clock, so they land on top.
-- NUMERIC so a card can always go between two others (the app renumbers a column when
-- two neighbours get too close).

ALTER TABLE tasks ADD COLUMN board_position NUMERIC;

UPDATE tasks SET board_position = -EXTRACT(EPOCH FROM created_at);

ALTER TABLE tasks
    ALTER COLUMN board_position SET DEFAULT (-EXTRACT(EPOCH FROM clock_timestamp())),
    ALTER COLUMN board_position SET NOT NULL;

CREATE INDEX idx_tasks_board_order
    ON tasks (tenant_id, project_id, status, board_position, created_at, id)
    WHERE deleted_at IS NULL;
