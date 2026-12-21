DROP INDEX IF EXISTS idx_tasks_board_order;
ALTER TABLE tasks DROP COLUMN IF EXISTS board_position;
