from datetime import datetime
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, JsonValue

from app.schema.models import TableInfo


class ErrorCode(StrEnum):
    LLM_NOT_CONFIGURED = "LLM_NOT_CONFIGURED"
    DATABASE_NOT_CONFIGURED = "DATABASE_NOT_CONFIGURED"
    SQL_GENERATION_FAILED = "SQL_GENERATION_FAILED"
    LLM_RATE_LIMITED = "LLM_RATE_LIMITED"
    QUESTION_NOT_ANSWERABLE = "QUESTION_NOT_ANSWERABLE"
    UNSAFE_SQL = "UNSAFE_SQL"
    QUERY_EXECUTION_FAILED = "QUERY_EXECUTION_FAILED"
    QUERY_TIMEOUT = "QUERY_TIMEOUT"
    DATABASE_UNAVAILABLE = "DATABASE_UNAVAILABLE"
    SCHEMA_RETRIEVAL_FAILED = "SCHEMA_RETRIEVAL_FAILED"
    SCHEMA_SYNC_FAILED = "SCHEMA_SYNC_FAILED"


class QueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: str = Field(min_length=1, max_length=100)
    tenant_id: UUID
    user_id: UUID
    database_id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,62}$")
    question: str = Field(min_length=3, max_length=500)


class ChartSpec(BaseModel):
    type: Literal["bar", "line", "metric", "table"]
    x_axis: str | None = None
    y_axis: str | None = None
    # Long-format results (e.g. month, category, revenue): one series per value of this column.
    series_key: str | None = None


class TokenUsage(BaseModel):
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0

    def __add__(self, other: "TokenUsage") -> "TokenUsage":
        return TokenUsage(
            input_tokens=self.input_tokens + other.input_tokens,
            output_tokens=self.output_tokens + other.output_tokens,
            total_tokens=self.total_tokens + other.total_tokens,
        )


class RetrievedTableOut(BaseModel):
    name: str
    reason: Literal["semantic", "definition", "reference", "relationship"]
    score: float | None


class SchemaContextOut(BaseModel):
    """What the SQL generator was shown: returned so users can inspect retrieval."""

    schema_version_id: UUID
    schema_version: int
    tables: list[RetrievedTableOut]
    glossary_terms: list[str]
    relationships: list[str]


class QueryError(BaseModel):
    code: ErrorCode
    message: str


class QueryResponse(BaseModel):
    status: Literal["completed", "failed"]
    sql: str | None = None
    columns: list[str] = Field(default_factory=list)
    rows: list[list[JsonValue]] = Field(default_factory=list)
    row_count: int = 0
    truncated: bool = False
    explanation: str | None = None
    chart: ChartSpec | None = None
    execution_time_ms: int | None = None
    prompt_version: str
    model: str
    token_usage: TokenUsage = Field(default_factory=TokenUsage)
    schema_context: SchemaContextOut | None = None
    error: QueryError | None = None


class SchemaSyncRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tenant_id: UUID
    database_id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,62}$")
    force: bool = False


class SchemaVersionOut(BaseModel):
    version_id: UUID
    version: int
    status: str
    fingerprint: str
    embedding_model: str
    document_count: int
    created_at: datetime
    activated_at: datetime | None
    sync_trigger: str


class SchemaSyncResponse(BaseModel):
    status: Literal["created", "unchanged", "failed"]
    version: SchemaVersionOut | None = None
    duration_ms: int = 0
    error: QueryError | None = None


class SchemaInfoResponse(BaseModel):
    active: SchemaVersionOut
    tables: list[TableInfo]
    relationships: list[str]
    glossary_terms: list[str]
    # e.g. a glossary term declaring a table that was renamed or dropped
    glossary_warnings: list[str]
    versions: list[SchemaVersionOut]


class SqlGeneration(BaseModel):
    """Structured output requested from the LLM."""

    answerable: bool = Field(
        description="False when the question cannot be answered from the given schema."
    )
    sql: str = Field(
        description="A single PostgreSQL SELECT statement, or an empty string if not answerable."
    )
    reason: str = Field(
        description="One short sentence: why it is not answerable, or key assumptions made."
    )
