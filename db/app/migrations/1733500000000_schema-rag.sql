-- Up Migration
-- Schema index for retrieval-augmented SQL generation (v0.2.0). Requires the
-- vector extension and the qp_ai role, both created by db/src/provision.ts.
CREATE SCHEMA rag;

-- One row per indexed snapshot of a database's schema. A new version is created
-- only when the fingerprint (metadata + glossary + embedding config) changes.
CREATE TABLE rag.schema_versions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants (id),
  database_id          text NOT NULL REFERENCES public.databases (id),
  version              integer NOT NULL,
  fingerprint          text NOT NULL,
  status               text NOT NULL CHECK (status IN ('building', 'active', 'superseded', 'failed')),
  embedding_model      text NOT NULL,
  embedding_dimensions integer NOT NULL,
  -- Extracted tables/columns/keys/descriptions and glossary terms. Schema metadata
  -- only: never data rows.
  metadata             jsonb NOT NULL,
  document_count       integer NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL DEFAULT now(),
  activated_at         timestamptz,
  UNIQUE (tenant_id, database_id, version)
);
CREATE UNIQUE INDEX schema_versions_one_active_idx
  ON rag.schema_versions (tenant_id, database_id) WHERE status = 'active';

CREATE TABLE rag.schema_documents (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  schema_version_id uuid NOT NULL REFERENCES rag.schema_versions (id) ON DELETE CASCADE,
  -- Denormalized so every retrieval query filters on tenant and database explicitly.
  tenant_id         uuid NOT NULL,
  database_id       text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('table', 'column', 'glossary')),
  table_name        text,
  column_name       text,
  term              text,
  content           text NOT NULL,
  embedding         vector(1536) NOT NULL
);
-- Per-database document sets are small (tens to hundreds of rows), so filtered exact
-- search is used; an HNSW index would only pay off at a much larger scale.
CREATE INDEX schema_documents_scope_idx
  ON rag.schema_documents (tenant_id, database_id, schema_version_id, kind);

GRANT USAGE ON SCHEMA rag TO qp_ai;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA rag TO qp_ai;

-- Record which schema version and context each query used.
ALTER TABLE queries
  ADD COLUMN schema_version_id uuid REFERENCES rag.schema_versions (id) ON DELETE SET NULL,
  ADD COLUMN schema_context jsonb;

-- Down Migration
ALTER TABLE queries DROP COLUMN schema_context, DROP COLUMN schema_version_id;
DROP SCHEMA rag CASCADE;
