"""Schema extraction, sync and retrieval against real Postgres.

Requires TEST_READONLY_DATABASE_URL (qp_readonly on demo_ecommerce),
TEST_RAG_DATABASE_URL (qp_ai on querypilot_app) and TEST_APP_DATABASE_URL (qp_app,
used only to create and remove a throwaway tenant and database registration).
"""

import os
import shutil
import threading
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import psycopg
import pytest

from app.config import REPO_ROOT
from app.executor import ReadOnlyExecutor
from app.schema.retriever import SchemaRetriever
from app.schema.store import SchemaStore
from app.schema.sync import SchemaSyncService
from tests.conftest import HashEmbedder


@dataclass
class Env:
    tenant_id: uuid.UUID
    database_id: str
    executor: ReadOnlyExecutor
    store: SchemaStore
    embedder: HashEmbedder
    sync: SchemaSyncService


@pytest.fixture
def env(readonly_url: str, tmp_path: Path) -> Iterator[Env]:
    rag_url = os.environ.get("TEST_RAG_DATABASE_URL")
    app_url = os.environ.get("TEST_APP_DATABASE_URL")
    if not rag_url or not app_url:
        pytest.skip("TEST_RAG_DATABASE_URL / TEST_APP_DATABASE_URL not set")
    tenant_id = uuid.uuid4()
    database_id = f"it-{uuid.uuid4().hex[:8]}"
    with psycopg.connect(app_url, autocommit=True) as conn:
        conn.execute(
            "INSERT INTO tenants (id, slug, name) VALUES (%s, %s, 'IT')", [tenant_id, database_id]
        )
        conn.execute(
            "INSERT INTO databases (id, tenant_id, display_name) VALUES (%s, %s, 'IT')",
            [database_id, tenant_id],
        )
    # The glossary is keyed by database id: give the throwaway id the demo glossary.
    (tmp_path / database_id).mkdir()
    shutil.copy(
        REPO_ROOT / "knowledge" / "demo-db" / "business_glossary.md", tmp_path / database_id
    )
    executor = ReadOnlyExecutor({database_id: readonly_url}, timeout_ms=5000, max_rows=10)
    store = SchemaStore(rag_url)
    executor.open()
    store.open()
    embedder = HashEmbedder()
    sync = SchemaSyncService(
        executor=executor, store=store, embedder=embedder, knowledge_dir=tmp_path
    )
    try:
        yield Env(tenant_id, database_id, executor, store, embedder, sync)
    finally:
        with store.connection() as conn:
            conn.execute("DELETE FROM rag.schema_versions WHERE tenant_id = %s", [tenant_id])
        store.close()
        executor.close()
        with psycopg.connect(app_url, autocommit=True) as conn:
            conn.execute("DELETE FROM databases WHERE id = %s", [database_id])
            conn.execute("DELETE FROM tenants WHERE id = %s", [tenant_id])


def test_extract_reads_structure_keys_checks_and_comments(env: Env) -> None:
    metadata = env.sync.extract(env.database_id)
    names = [t.name for t in metadata.tables]
    assert names == ["categories", "customers", "order_items", "orders", "payments", "products"]
    orders = metadata.table("orders")
    assert orders is not None and orders.description and "Revenue" in orders.description
    by_col = {c.name: c for c in orders.columns}
    assert by_col["id"].is_primary_key
    assert by_col["customer_id"].references == "customers.id"
    assert by_col["status"].allowed_values == [
        "pending",
        "processing",
        "shipped",
        "completed",
        "cancelled",
        "refunded",
    ]
    assert by_col["order_date"].description
    assert {str(fk) for fk in metadata.foreign_keys} == {
        "products.category_id -> categories.id",
        "orders.customer_id -> customers.id",
        "order_items.order_id -> orders.id",
        "order_items.product_id -> products.id",
        "payments.order_id -> orders.id",
    }
    # Migration bookkeeping (schema "migrations") is invisible to the read-only role.
    assert "pgmigrations" not in names
    assert any(g.term == "Revenue" for g in metadata.glossary)


def test_sync_is_idempotent_and_versioned(env: Env) -> None:
    first = env.sync.sync(env.tenant_id, env.database_id)
    assert first.status == "created" and first.version.version == 1
    assert first.version.document_count > 20

    again = env.sync.sync(env.tenant_id, env.database_id)
    assert again.status == "unchanged" and again.version.id == first.version.id
    assert env.embedder.calls == 1  # no re-embedding when nothing changed

    forced = env.sync.sync(env.tenant_id, env.database_id, force=True)
    assert forced.status == "created" and forced.version.version == 2
    versions = env.store.list_versions(env.tenant_id, env.database_id)
    assert [(v.version, v.status) for v in versions] == [(2, "active"), (1, "superseded")]
    with env.store.connection() as conn:
        counts = dict(
            conn.execute(
                "SELECT schema_version_id, count(*) FROM rag.schema_documents "
                "WHERE tenant_id = %s GROUP BY 1",
                [env.tenant_id],
            ).fetchall()
        )
    # Only the active version keeps its vectors.
    assert counts == {forced.version.id: forced.version.document_count}


def test_concurrent_syncs_create_one_version(env: Env) -> None:
    results: list[str] = []

    def run() -> None:
        results.append(env.sync.sync(env.tenant_id, env.database_id).status)

    threads = [threading.Thread(target=run) for _ in range(3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["created", "unchanged", "unchanged"]


def test_retrieval_selects_and_bridges_tables(env: Env) -> None:
    retriever = SchemaRetriever(
        store=env.store,
        embedder=env.embedder,
        sync=env.sync,
        top_tables=2,
        max_tables=8,
        glossary_terms=2,
    )
    # First call builds the index lazily.
    ctx = retriever.retrieve(
        question="revenue for each category", tenant_id=env.tenant_id, database_id=env.database_id
    )
    names = [t.name for t in ctx.tables]
    assert "categories" in names
    # Whatever else was picked, the context is joinable: every table is connected.
    reasons = {t.name: t.reason for t in ctx.tables}
    assert all(r in ("semantic", "definition", "relationship") for r in reasons.values())
    # The Revenue definition requires orders and order_items, so they must be present.
    assert {"orders", "order_items"} <= set(names)
    assert "Table categories" in ctx.schema_text
    assert any(g.term == "Revenue" for g in ctx.glossary)
    if len(names) > 1:
        assert ctx.relationships, "multi-table context must carry its join paths"


def test_search_is_scoped_to_tenant(env: Env) -> None:
    version = env.sync.sync(env.tenant_id, env.database_id).version
    vector = env.embedder.embed_query("orders")
    common = {
        "database_id": env.database_id,
        "version_id": version.id,
        "vector": vector,
        "kinds": ("table",),
        "limit": 5,
    }
    assert env.store.search(tenant_id=env.tenant_id, **common)  # type: ignore[arg-type]
    assert env.store.search(tenant_id=uuid.uuid4(), **common) == []  # type: ignore[arg-type]


def test_model_change_triggers_reindex(env: Env) -> None:
    first = env.sync.ensure_active(env.tenant_id, env.database_id)
    env.embedder.model_name = "hash-embedder-v2"  # type: ignore[misc]
    second = env.sync.ensure_active(env.tenant_id, env.database_id)
    assert second.version == first.version + 1
    assert second.embedding_model == "hash-embedder-v2"


def test_switching_to_a_smaller_model_reindexes_and_searches(env: Env) -> None:
    first = env.sync.ensure_active(env.tenant_id, env.database_id)
    small = HashEmbedder(dimensions=384)
    small.model_name = "hash-384"  # type: ignore[misc]
    sync = SchemaSyncService(
        executor=env.executor, store=env.store, embedder=small, knowledge_dir=Path("/nonexistent")
    )
    second = sync.ensure_active(env.tenant_id, env.database_id)
    assert second.version == first.version + 1
    with env.store.connection() as conn:
        dims = conn.execute(
            "SELECT DISTINCT vector_dims(embedding) FROM rag.schema_documents "
            "WHERE schema_version_id = %s",
            [second.id],
        ).fetchall()
    assert dims == [(384,)]
    hits = env.store.search(
        tenant_id=env.tenant_id,
        database_id=env.database_id,
        version_id=second.id,
        vector=small.embed_query("payment method"),
        kinds=("table", "column"),
        limit=3,
    )
    assert hits and hits[0].table_name == "payments"
