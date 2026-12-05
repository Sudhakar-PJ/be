-- Fails if a live and a trashed project now share a key; resolve those first.
DROP INDEX IF EXISTS uq_projects_tenant_key_active;
ALTER TABLE projects ADD CONSTRAINT projects_tenant_id_key_key UNIQUE (tenant_id, key);
