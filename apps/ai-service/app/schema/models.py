"""Schema metadata snapshot. Stored as JSON in rag.schema_versions.metadata.

Contains structure, descriptions and approved definitions only, never data rows.
"""

from pydantic import BaseModel, Field


class ColumnInfo(BaseModel):
    name: str
    data_type: str
    nullable: bool
    description: str | None = None
    is_primary_key: bool = False
    # "table.column" this column references, if it is a foreign key.
    references: str | None = None
    # Values permitted by a CHECK (col IN (...)) constraint. Schema metadata, not data.
    allowed_values: list[str] = Field(default_factory=list)


class TableInfo(BaseModel):
    name: str
    description: str | None = None
    columns: list[ColumnInfo]


class ForeignKey(BaseModel):
    table: str
    column: str
    ref_table: str
    ref_column: str

    def __str__(self) -> str:
        return f"{self.table}.{self.column} -> {self.ref_table}.{self.ref_column}"


class GlossaryTerm(BaseModel):
    term: str
    definition: str
    # Tables the definition requires (declared in the glossary, not inferred).
    tables: list[str] = Field(default_factory=list)
    # Declared tables that do not exist or are not visible (renamed/dropped?).
    missing_tables: list[str] = Field(default_factory=list)


class SchemaMetadata(BaseModel):
    tables: list[TableInfo]
    foreign_keys: list[ForeignKey]
    glossary: list[GlossaryTerm]

    def table(self, name: str) -> TableInfo | None:
        return next((t for t in self.tables if t.name == name), None)
