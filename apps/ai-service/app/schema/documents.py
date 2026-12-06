"""Turns schema metadata into the text documents that get embedded."""

import hashlib
import json
from dataclasses import dataclass
from typing import Literal

from app.schema.models import ColumnInfo, SchemaMetadata, TableInfo

# Bump when document wording changes, so a sync re-embeds even if metadata did not.
DOCUMENT_TEMPLATE_VERSION = 1

DocumentKind = Literal["table", "column", "glossary"]


@dataclass(frozen=True)
class SchemaDocument:
    kind: DocumentKind
    content: str
    table_name: str | None = None
    column_name: str | None = None
    term: str | None = None


def _humanize(identifier: str) -> str:
    return identifier.replace("_", " ")


def _column_phrase(column: ColumnInfo) -> str:
    parts = [f"{column.name} ({column.data_type})"]
    if column.description:
        parts.append(column.description)
    if column.references:
        parts.append(f"references {column.references}")
    if column.allowed_values:
        parts.append("values: " + ", ".join(column.allowed_values))
    return " - ".join(parts)


def table_document(table: TableInfo, metadata: SchemaMetadata) -> SchemaDocument:
    related = sorted(
        {fk.ref_table for fk in metadata.foreign_keys if fk.table == table.name}
        | {fk.table for fk in metadata.foreign_keys if fk.ref_table == table.name}
    )
    lines = [f"Table {table.name} ({_humanize(table.name)})."]
    if table.description:
        lines.append(table.description)
    lines.append("Columns: " + ", ".join(c.name for c in table.columns) + ".")
    if related:
        lines.append("Related tables: " + ", ".join(related) + ".")
    return SchemaDocument(kind="table", table_name=table.name, content=" ".join(lines))


def column_document(table: TableInfo, column: ColumnInfo) -> SchemaDocument:
    content = (
        f"Column {table.name}.{column.name} ({_humanize(column.name)}) in table {table.name}: "
    )
    content += _column_phrase(column)
    return SchemaDocument(
        kind="column", table_name=table.name, column_name=column.name, content=content
    )


def build_documents(metadata: SchemaMetadata) -> list[SchemaDocument]:
    docs: list[SchemaDocument] = []
    for table in metadata.tables:
        docs.append(table_document(table, metadata))
        for column in table.columns:
            # Bare surrogate keys carry no meaning worth retrieving on their own.
            if column.name == "id" and column.is_primary_key:
                continue
            docs.append(column_document(table, column))
    for term in metadata.glossary:
        docs.append(
            SchemaDocument(
                kind="glossary",
                term=term.term,
                content=f"Business definition: {term.term}. {term.definition}",
            )
        )
    return docs


def fingerprint(metadata: SchemaMetadata, embedding_model: str, dimensions: int) -> str:
    """Stable hash of everything that affects the index."""
    payload = {
        "metadata": metadata.model_dump(mode="json"),
        "embedding_model": embedding_model,
        "dimensions": dimensions,
        "template": DOCUMENT_TEMPLATE_VERSION,
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()
