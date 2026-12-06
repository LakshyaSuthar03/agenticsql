-- Up Migration
-- Why each schema version was built: manual sync, first question (lazy), DDL
-- event (automatic), startup/reconnect reconciliation, or embedding-model change.
ALTER TABLE rag.schema_versions
  ADD COLUMN sync_trigger text NOT NULL DEFAULT 'manual'
  CHECK (sync_trigger IN ('manual', 'lazy', 'ddl_event', 'reconcile', 'model_change'));

-- Down Migration
ALTER TABLE rag.schema_versions DROP COLUMN sync_trigger;
