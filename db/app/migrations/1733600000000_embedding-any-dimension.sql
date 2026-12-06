-- Up Migration
-- Allow embedding models of any size (e.g. 384-d local models as well as 1536-d
-- OpenAI). Each schema version records its embedding_dimensions, and every search
-- is scoped to one version, so vectors of different sizes are never compared.
-- (An HNSW index would need a fixed size; document sets here are small enough for
-- exact search.)
ALTER TABLE rag.schema_documents ALTER COLUMN embedding TYPE vector;

-- Down Migration
DELETE FROM rag.schema_documents WHERE vector_dims(embedding) <> 1536;
ALTER TABLE rag.schema_documents ALTER COLUMN embedding TYPE vector(1536);
