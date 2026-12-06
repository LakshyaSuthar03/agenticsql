"""Schema synchronization: extract -> fingerprint -> (re)embed -> publish version."""

import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from uuid import UUID

import structlog

from app.executor import ReadOnlyExecutor
from app.schema.documents import build_documents, fingerprint
from app.schema.embeddings import Embedder
from app.schema.extractor import extract_schema
from app.schema.glossary import load_glossary
from app.schema.models import SchemaMetadata
from app.schema.store import SchemaStore, SchemaVersion, SyncTrigger

log = structlog.get_logger(__name__)


@dataclass(frozen=True)
class SyncResult:
    status: Literal["created", "unchanged"]
    version: SchemaVersion
    duration_ms: int


class SchemaSyncService:
    def __init__(
        self,
        *,
        executor: ReadOnlyExecutor,
        store: SchemaStore,
        embedder: Embedder,
        knowledge_dir: Path,
    ) -> None:
        self._executor = executor
        self._store = store
        self._embedder = embedder
        self._knowledge_dir = knowledge_dir

    def extract(self, database_id: str) -> SchemaMetadata:
        with self._executor.connection(database_id) as conn:
            tables, foreign_keys = extract_schema(conn)
        glossary = load_glossary(self._knowledge_dir, database_id, {t.name for t in tables})
        for term in glossary:
            if term.missing_tables:
                # Usually a renamed/dropped table: the glossary file needs updating.
                log.warning(
                    "glossary.unknown_tables",
                    database_id=database_id,
                    term=term.term,
                    tables=term.missing_tables,
                )
        return SchemaMetadata(tables=tables, foreign_keys=foreign_keys, glossary=glossary)

    def sync(
        self,
        tenant_id: UUID,
        database_id: str,
        *,
        force: bool = False,
        trigger: SyncTrigger = "manual",
    ) -> SyncResult:
        started = time.perf_counter()
        metadata = self.extract(database_id)
        fp = fingerprint(metadata, self._embedder.model_name, self._embedder.dimensions)

        with self._store.connection() as conn, conn.transaction():
            SchemaStore.lock(conn, tenant_id, database_id)
            active = SchemaStore._active(conn, tenant_id, database_id)
            if active is not None and active.fingerprint == fp and not force:
                return SyncResult("unchanged", active, _elapsed(started))

            documents = build_documents(metadata)
            vectors = self._embedder.embed_documents([d.content for d in documents])
            version = SchemaStore.publish(
                conn,
                tenant_id=tenant_id,
                database_id=database_id,
                fingerprint=fp,
                embedding_model=self._embedder.model_name,
                dimensions=self._embedder.dimensions,
                metadata=metadata,
                documents=documents,
                vectors=vectors,
                sync_trigger=trigger,
            )
        log.info(
            "schema.synced",
            database_id=database_id,
            version=version.version,
            trigger=trigger,
            documents=len(documents),
            tables=len(metadata.tables),
            duration_ms=_elapsed(started),
        )
        return SyncResult("created", version, _elapsed(started))

    def ensure_active(self, tenant_id: UUID, database_id: str) -> SchemaVersion:
        """The active version, (re)building it lazily when there is none or when it
        was embedded with a different model (vectors from two models are not
        comparable)."""
        active = self._store.get_active(tenant_id, database_id)
        if active is not None and active.embedding_model == self._embedder.model_name:
            return active
        trigger: SyncTrigger = "lazy" if active is None else "model_change"
        log.info("schema.lazy_sync", database_id=database_id, trigger=trigger)
        return self.sync(tenant_id, database_id, trigger=trigger).version


def _elapsed(started: float) -> int:
    return round((time.perf_counter() - started) * 1000)
