"""pgvector-backed schema index in querypilot_app.rag (role qp_ai)."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from app.schema.documents import SchemaDocument
from app.schema.models import SchemaMetadata

SyncTrigger = Literal["manual", "lazy", "ddl_event", "reconcile", "model_change"]


@dataclass(frozen=True)
class SchemaVersion:
    id: UUID
    version: int
    fingerprint: str
    status: str
    embedding_model: str
    document_count: int
    metadata: SchemaMetadata
    created_at: datetime
    activated_at: datetime | None
    sync_trigger: str


@dataclass(frozen=True)
class SearchHit:
    kind: str
    table_name: str | None
    column_name: str | None
    term: str | None
    similarity: float


def _vector_literal(vector: Sequence[float]) -> str:
    # pgvector's text input format. Avoids a numpy dependency for the adapter.
    return "[" + ",".join(f"{x:.7g}" for x in vector) + "]"


_VERSION_COLUMNS = (
    "id, version, fingerprint, status, embedding_model, document_count, metadata, "
    "created_at, activated_at, sync_trigger"
)


def _to_version(row: tuple[Any, ...]) -> SchemaVersion:
    return SchemaVersion(
        id=row[0],
        version=row[1],
        fingerprint=row[2],
        status=row[3],
        embedding_model=row[4],
        document_count=row[5],
        metadata=SchemaMetadata.model_validate(row[6]),
        created_at=row[7],
        activated_at=row[8],
        sync_trigger=row[9],
    )


class SchemaStore:
    def __init__(self, url: str) -> None:
        self._pool = ConnectionPool(url, min_size=1, max_size=5, open=False, name="rag")

    def open(self) -> None:
        self._pool.open(wait=False)

    def close(self) -> None:
        self._pool.close()

    def connection(self) -> Any:
        return self._pool.connection(timeout=10)

    def get_active(self, tenant_id: UUID, database_id: str) -> SchemaVersion | None:
        with self.connection() as conn:
            return self._active(conn, tenant_id, database_id)

    @staticmethod
    def _active(
        conn: psycopg.Connection[Any], tenant_id: UUID, database_id: str
    ) -> SchemaVersion | None:
        row = conn.execute(
            f"SELECT {_VERSION_COLUMNS} FROM rag.schema_versions "  # noqa: S608 (constant)
            "WHERE tenant_id = %s AND database_id = %s AND status = 'active'",
            [tenant_id, database_id],
        ).fetchone()
        return _to_version(row) if row else None

    def list_versions(
        self, tenant_id: UUID, database_id: str, limit: int = 10
    ) -> list[SchemaVersion]:
        with self.connection() as conn:
            rows = conn.execute(
                f"SELECT {_VERSION_COLUMNS} FROM rag.schema_versions "  # noqa: S608 (constant)
                "WHERE tenant_id = %s AND database_id = %s ORDER BY version DESC LIMIT %s",
                [tenant_id, database_id, limit],
            ).fetchall()
        return [_to_version(r) for r in rows]

    def tenants_with_index(self, database_id: str) -> list[UUID]:
        """Tenants that have an active index for this database (those to keep fresh)."""
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT tenant_id FROM rag.schema_versions "
                "WHERE database_id = %s AND status = 'active' ORDER BY tenant_id",
                [database_id],
            ).fetchall()
        return [r[0] for r in rows]

    @staticmethod
    def lock(conn: psycopg.Connection[Any], tenant_id: UUID, database_id: str) -> None:
        """Serialize syncs per (tenant, database) for the rest of the transaction."""
        conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"{tenant_id}:{database_id}"]
        )

    @staticmethod
    def publish(
        conn: psycopg.Connection[Any],
        *,
        tenant_id: UUID,
        database_id: str,
        fingerprint: str,
        embedding_model: str,
        dimensions: int,
        metadata: SchemaMetadata,
        documents: list[SchemaDocument],
        vectors: list[list[float]],
        sync_trigger: SyncTrigger,
    ) -> SchemaVersion:
        """Insert a new version with its documents and make it the active one.

        Must run inside the caller's transaction (after lock()), so readers see
        either the old version or the complete new one, never a partial index.
        """
        next_version = conn.execute(
            "SELECT coalesce(max(version), 0) + 1 FROM rag.schema_versions "
            "WHERE tenant_id = %s AND database_id = %s",
            [tenant_id, database_id],
        ).fetchone()
        assert next_version is not None
        previous = conn.execute(
            "UPDATE rag.schema_versions SET status = 'superseded' "
            "WHERE tenant_id = %s AND database_id = %s AND status = 'active' RETURNING id",
            [tenant_id, database_id],
        ).fetchall()
        row = conn.execute(
            "INSERT INTO rag.schema_versions (tenant_id, database_id, version, fingerprint, "  # noqa: S608 (constant)
            "status, embedding_model, embedding_dimensions, metadata, document_count, "
            "activated_at, sync_trigger) "
            "VALUES (%s, %s, %s, %s, 'active', %s, %s, %s, %s, now(), %s) "
            f"RETURNING {_VERSION_COLUMNS}",
            [
                tenant_id,
                database_id,
                next_version[0],
                fingerprint,
                embedding_model,
                dimensions,
                Jsonb(metadata.model_dump(mode="json")),
                len(documents),
                sync_trigger,
            ],
        ).fetchone()
        assert row is not None
        version = _to_version(row)
        with conn.cursor() as cur:
            cur.executemany(
                "INSERT INTO rag.schema_documents (schema_version_id, tenant_id, database_id, "
                "kind, table_name, column_name, term, content, embedding) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::vector)",
                [
                    (
                        version.id,
                        tenant_id,
                        database_id,
                        d.kind,
                        d.table_name,
                        d.column_name,
                        d.term,
                        d.content,
                        _vector_literal(v),
                    )
                    for d, v in zip(documents, vectors, strict=True)
                ],
            )
        # Superseded versions keep their metadata (history) but not their vectors.
        if previous:
            conn.execute(
                "DELETE FROM rag.schema_documents WHERE schema_version_id = ANY(%s)",
                [[p[0] for p in previous]],
            )
        return version

    def search(
        self,
        *,
        tenant_id: UUID,
        database_id: str,
        version_id: UUID,
        vector: Sequence[float],
        kinds: Sequence[str],
        limit: int,
    ) -> list[SearchHit]:
        literal = _vector_literal(vector)
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT kind, table_name, column_name, term, "
                "1 - (embedding <=> %(q)s::vector) AS similarity "
                "FROM rag.schema_documents "
                "WHERE tenant_id = %(t)s AND database_id = %(d)s AND schema_version_id = %(v)s "
                "AND kind = ANY(%(kinds)s) "
                "ORDER BY embedding <=> %(q)s::vector LIMIT %(k)s",
                {
                    "q": literal,
                    "t": tenant_id,
                    "d": database_id,
                    "v": version_id,
                    "kinds": list(kinds),
                    "k": limit,
                },
            ).fetchall()
        return [SearchHit(r[0], r[1], r[2], r[3], float(r[4])) for r in rows]
