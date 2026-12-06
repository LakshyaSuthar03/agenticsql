"""Question -> compact, relationship-complete schema context."""

from collections import deque
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from app.schema.embeddings import Embedder
from app.schema.models import ForeignKey, GlossaryTerm, SchemaMetadata, TableInfo
from app.schema.store import SchemaStore, SearchHit
from app.schema.sync import SchemaSyncService

# semantic: similar to the question; definition: required by a retrieved business
# definition; reference: target of a strongly matching foreign-key column (holds the
# labels, e.g. category names); relationship: bridge table joining the others.
Reason = Literal["semantic", "definition", "reference", "relationship"]


@dataclass(frozen=True)
class RetrievedTable:
    name: str
    reason: Reason
    score: float | None  # best similarity of the table or any of its columns


@dataclass(frozen=True)
class SchemaContext:
    version_id: UUID
    version: int
    tables: list[RetrievedTable]
    glossary: list[GlossaryTerm]
    relationships: list[ForeignKey]
    schema_text: str
    glossary_text: str


def rank_tables(hits: list[SearchHit]) -> list[tuple[str, float]]:
    """Score each table by its best-matching table or column document."""
    best: dict[str, float] = {}
    for hit in hits:
        if hit.table_name is None:
            continue
        best[hit.table_name] = max(best.get(hit.table_name, -1.0), hit.similarity)
    return sorted(best.items(), key=lambda kv: (-kv[1], kv[0]))


def referenced_tables(top_hits: list[SearchHit], metadata: SchemaMetadata) -> list[str]:
    """Tables pointed to by foreign-key columns among the strongest hits.

    "Revenue by category" matches products.category_id; the readable category
    names live in categories, which may rank just below the cut-off on its own.
    """
    result: list[str] = []
    for hit in top_hits:
        if hit.kind != "column" or not hit.table_name or not hit.column_name:
            continue
        table = metadata.table(hit.table_name)
        column = (
            next((c for c in table.columns if c.name == hit.column_name), None) if table else None
        )
        if column and column.references:
            ref_table = column.references.split(".", 1)[0]
            if ref_table not in result:
                result.append(ref_table)
    return result


def expand_tables(
    selected: list[tuple[str, Reason]], foreign_keys: list[ForeignKey], max_tables: int
) -> list[tuple[str, Reason]]:
    """Add the tables needed to join the selected ones.

    For each selected table after the first, a breadth-first search over the
    (undirected) foreign-key graph finds the shortest path from the tables
    already chosen; intermediate tables on that path are added as join bridges.
    E.g. {categories, orders} -> + products, order_items.
    """
    graph: dict[str, set[str]] = {}
    for fk in foreign_keys:
        graph.setdefault(fk.table, set()).add(fk.ref_table)
        graph.setdefault(fk.ref_table, set()).add(fk.table)

    result: dict[str, Reason] = {}
    for table, reason in selected:
        if len(result) >= max_tables:
            break
        if table in result:
            continue
        if not result:
            result[table] = reason
            continue
        path = _shortest_path(set(result), table, graph)
        bridges = [t for t in path[1:-1] if t not in result]
        if len(result) + len(bridges) + 1 > max_tables:
            continue
        for bridge in bridges:
            result[bridge] = "relationship"
        result[table] = reason
    return list(result.items())


def _shortest_path(sources: set[str], target: str, graph: dict[str, set[str]]) -> list[str]:
    queue: deque[list[str]] = deque([s] for s in sorted(sources))
    seen = set(sources)
    while queue:
        path = queue.popleft()
        if path[-1] == target:
            return path
        for neighbour in sorted(graph.get(path[-1], ())):
            if neighbour not in seen:
                seen.add(neighbour)
                queue.append([*path, neighbour])
    return [target]  # not connected: include on its own


def render_table(table: TableInfo) -> str:
    header = f"Table {table.name}"
    if table.description:
        header += f" -- {table.description}"
    lines = [header]
    for col in table.columns:
        notes: list[str] = []
        if col.is_primary_key:
            notes.append("primary key")
        if col.references:
            notes.append(f"references {col.references}")
        if col.allowed_values:
            notes.append("one of: " + ", ".join(f"'{v}'" for v in col.allowed_values))
        line = f"  {col.name} {col.data_type}"
        if notes:
            line += f" ({'; '.join(notes)})"
        if col.description:
            line += f" -- {col.description}"
        lines.append(line)
    return "\n".join(lines)


def render_context(
    metadata: SchemaMetadata, tables: list[str], glossary: list[GlossaryTerm]
) -> tuple[str, str, list[ForeignKey]]:
    chosen = set(tables)
    blocks = [render_table(t) for name in tables if (t := metadata.table(name))]
    relationships = [
        fk for fk in metadata.foreign_keys if fk.table in chosen and fk.ref_table in chosen
    ]
    if relationships:
        blocks.append("Relationships:\n" + "\n".join(f"  {fk}" for fk in relationships))
    glossary_text = "\n\n".join(f"## {g.term}\n{g.definition}" for g in glossary) or "(none)"
    return "\n\n".join(blocks), glossary_text, relationships


class SchemaRetriever:
    def __init__(
        self,
        *,
        store: SchemaStore,
        embedder: Embedder,
        sync: SchemaSyncService,
        top_tables: int,
        max_tables: int,
        glossary_terms: int,
    ) -> None:
        self._store = store
        self._embedder = embedder
        self._sync = sync
        self._top_tables = top_tables
        self._max_tables = max_tables
        self._glossary_terms = glossary_terms

    def retrieve(self, *, question: str, tenant_id: UUID, database_id: str) -> SchemaContext:
        version = self._sync.ensure_active(tenant_id, database_id)
        vector = self._embedder.embed_query(question)
        hits = self._store.search(
            tenant_id=tenant_id,
            database_id=database_id,
            version_id=version.id,
            vector=vector,
            kinds=("table", "column"),
            limit=40,
        )
        ranked = rank_tables(hits)
        scores = dict(ranked)

        glossary_hits = self._store.search(
            tenant_id=tenant_id,
            database_id=database_id,
            version_id=version.id,
            vector=vector,
            kinds=("glossary",),
            limit=self._glossary_terms,
        )
        by_term = {g.term: g for g in version.metadata.glossary}
        glossary = [by_term[h.term] for h in glossary_hits if h.term in by_term]

        # Semantic matches first, then tables required by the retrieved definitions
        # (a definition is useless to the model without its tables), then bridges.
        selected: list[tuple[str, Reason]] = [
            (n, "semantic") for n, _ in ranked[: self._top_tables]
        ]
        selected += [(t, "definition") for g in glossary for t in g.tables]
        strongest = hits[: 2 * self._top_tables]
        selected += [(t, "reference") for t in referenced_tables(strongest, version.metadata)]
        expanded = expand_tables(selected, version.metadata.foreign_keys, self._max_tables)

        names = [name for name, _ in expanded]
        schema_text, glossary_text, relationships = render_context(
            version.metadata, names, glossary
        )
        return SchemaContext(
            version_id=version.id,
            version=version.version,
            tables=[
                RetrievedTable(
                    name=n, reason=r, score=round(scores[n], 4) if r == "semantic" else None
                )
                for n, r in expanded
            ],
            glossary=glossary,
            relationships=relationships,
            schema_text=schema_text,
            glossary_text=glossary_text,
        )
