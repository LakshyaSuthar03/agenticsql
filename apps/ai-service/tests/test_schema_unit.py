from app.config import REPO_ROOT
from app.schema.documents import build_documents, fingerprint
from app.schema.extractor import parse_allowed_values
from app.schema.glossary import load_glossary, parse_glossary
from app.schema.models import ColumnInfo, ForeignKey, GlossaryTerm, SchemaMetadata, TableInfo
from app.schema.retriever import (
    Reason,
    expand_tables,
    rank_tables,
    referenced_tables,
    render_context,
)
from app.schema.store import SearchHit

FKS = [
    ForeignKey(table="products", column="category_id", ref_table="categories", ref_column="id"),
    ForeignKey(table="orders", column="customer_id", ref_table="customers", ref_column="id"),
    ForeignKey(table="order_items", column="order_id", ref_table="orders", ref_column="id"),
    ForeignKey(table="order_items", column="product_id", ref_table="products", ref_column="id"),
    ForeignKey(table="payments", column="order_id", ref_table="orders", ref_column="id"),
]


def col(name: str, **kw: object) -> ColumnInfo:
    return ColumnInfo(name=name, data_type="integer", nullable=False, **kw)  # type: ignore[arg-type]


def metadata() -> SchemaMetadata:
    return SchemaMetadata(
        tables=[
            TableInfo(
                name="categories",
                description="Product categories.",
                columns=[col("id", is_primary_key=True), col("name")],
            ),
            TableInfo(
                name="products",
                description="Catalog.",
                columns=[
                    col("id", is_primary_key=True),
                    col("category_id", references="categories.id"),
                ],
            ),
            TableInfo(
                name="orders",
                description=None,
                columns=[
                    col("id", is_primary_key=True),
                    col("status", allowed_values=["completed", "cancelled"]),
                ],
            ),
        ],
        foreign_keys=FKS[:1],
        glossary=[
            GlossaryTerm(term="Revenue", definition="Completed orders only.", tables=["orders"])
        ],
    )


def test_parse_allowed_values() -> None:
    definition = "CHECK ((status = ANY (ARRAY['pending'::text, 'it''s'::text])))"
    assert parse_allowed_values(definition) == ["pending", "it's"]
    assert parse_allowed_values("CHECK ((price >= (0)::numeric))") == []


def test_parse_glossary_splits_terms_and_finds_tables() -> None:
    md = (
        "# Title\n\nPreamble.\n\n## Revenue\nTables: orders, order_items, secret_table\n"
        "Use `orders.total_amount`; never `payments.amount`.\n\n## Empty\n\n## AOV\nRatio."
    )
    terms = parse_glossary(md, {"orders", "order_items", "payments"})
    assert [t.term for t in terms] == ["Revenue", "AOV"]
    # Declared, visible tables only; prose mentions (payments) are not inferred.
    assert terms[0].tables == ["orders", "order_items"]
    # Unknown declared tables are reported (e.g. after a rename) instead of vanishing.
    assert terms[0].missing_tables == ["secret_table"]
    assert "Tables:" not in terms[0].definition
    assert terms[1].tables == []


def test_real_glossary_loads() -> None:
    terms = load_glossary(
        REPO_ROOT / "knowledge", "demo-db", {"orders", "order_items", "products", "payments"}
    )
    by_name = {t.term: t for t in terms}
    assert by_name["Revenue"].tables == ["orders", "order_items"]
    assert by_name["Completed order"].tables == ["orders"]
    assert load_glossary(REPO_ROOT / "knowledge", "missing-db", set()) == []


def test_build_documents() -> None:
    docs = build_documents(metadata())
    kinds = [(d.kind, d.table_name, d.column_name, d.term) for d in docs]
    assert ("table", "categories", None, None) in kinds
    assert ("column", "products", "category_id", None) in kinds
    assert ("glossary", None, None, "Revenue") in kinds
    # Bare surrogate primary keys are not embedded.
    assert not any(d.column_name == "id" for d in docs)
    products = next(d for d in docs if d.kind == "table" and d.table_name == "products")
    assert "Related tables: categories." in products.content
    status = next(d for d in docs if d.column_name == "status")
    assert "values: completed, cancelled" in status.content


def test_fingerprint_is_stable_and_sensitive() -> None:
    a = fingerprint(metadata(), "m", 1536)
    assert a == fingerprint(metadata(), "m", 1536)
    assert a != fingerprint(metadata(), "other-model", 1536)
    changed = metadata()
    changed.tables[0].description = "Departments."
    assert a != fingerprint(changed, "m", 1536)


def test_rank_tables_uses_best_document_per_table() -> None:
    hits = [
        SearchHit("column", "orders", "status", None, 0.7),
        SearchHit("table", "orders", None, None, 0.4),
        SearchHit("table", "products", None, None, 0.5),
        SearchHit("glossary", None, None, "Revenue", 0.9),
    ]
    assert rank_tables(hits) == [("orders", 0.7), ("products", 0.5)]


def sem(*names: str) -> list[tuple[str, Reason]]:
    return [(n, "semantic") for n in names]


def test_expand_adds_join_bridges() -> None:
    result = expand_tables(sem("categories", "orders"), FKS, max_tables=8)
    assert result == [
        ("categories", "semantic"),
        ("products", "relationship"),
        ("order_items", "relationship"),
        ("orders", "semantic"),
    ]


def test_expand_keeps_adjacent_tables_without_bridges() -> None:
    assert expand_tables(sem("payments", "orders"), FKS, 8) == [
        ("payments", "semantic"),
        ("orders", "semantic"),
    ]


def test_expand_respects_max_tables_and_disconnected_tables() -> None:
    # categories -> customers needs 4 bridges; with max 3 it is skipped entirely.
    assert expand_tables(sem("categories", "customers"), FKS, 3) == [("categories", "semantic")]
    assert expand_tables(sem("categories", "audit_log"), FKS, 8) == [
        ("categories", "semantic"),
        ("audit_log", "semantic"),
    ]


def test_render_context_includes_only_chosen_tables_and_their_relationships() -> None:
    schema, glossary, rels = render_context(
        metadata(), ["products", "categories"], metadata().glossary
    )
    assert schema.startswith("Table products -- Catalog.")
    assert "category_id integer (references categories.id)" in schema
    assert "orders" not in schema
    assert [str(r) for r in rels] == ["products.category_id -> categories.id"]
    assert glossary == "## Revenue\nCompleted orders only."
    schema, glossary, _ = render_context(metadata(), ["orders"], [])
    assert "status integer (one of: 'completed', 'cancelled')" in schema
    assert glossary == "(none)"


def test_referenced_tables_follow_matched_foreign_keys() -> None:
    hits = [
        SearchHit("table", "orders", None, None, 0.63),
        SearchHit("column", "products", "category_id", None, 0.60),
        SearchHit("column", "products", "name", None, 0.59),  # not a foreign key
        SearchHit("column", "missing", "x_id", None, 0.58),  # unknown table
    ]
    assert referenced_tables(hits, metadata()) == ["categories"]
