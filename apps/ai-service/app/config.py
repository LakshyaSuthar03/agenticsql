from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

# apps/ai-service/app/config.py -> repository root
REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore", env_ignore_empty=True)

    ai_service_token: SecretStr = Field(min_length=16)

    openai_api_key: SecretStr | None = None
    # Optional OpenAI-compatible endpoint (gateway/proxy, or the e2e mock server).
    openai_base_url: str | None = None
    openai_model: str = "gpt-4.1-mini"
    # Some reasoning models only accept the default temperature; set to 1 for those.
    openai_temperature: float = 0.0
    openai_timeout_s: float = 30.0

    prompt_version: str = Field(default="v2", pattern=r"^v\d+$")
    prompts_dir: Path = REPO_ROOT / "prompts"
    knowledge_dir: Path = REPO_ROOT / "knowledge"

    # "openai": OpenAI embeddings API (same key/base URL as chat unless overridden).
    # "local": open-source model run in-process; for chat providers without an
    # embeddings API (e.g. Groq) or keyless setups.
    embedding_provider: Literal["openai", "local"] = "openai"
    # Defaults per provider: text-embedding-3-small / BAAI/bge-small-en-v1.5.
    embedding_model: str | None = None
    # Where the local model is downloaded and cached.
    embedding_cache_dir: Path | None = None
    # Schema index (pgvector) in the app database, role qp_ai.
    rag_database_url: SecretStr
    # Re-sync automatically when the analytics schema changes (event triggers +
    # LISTEN/NOTIFY), debounced so a multi-statement migration syncs once.
    schema_watch_enabled: bool = True
    schema_watch_debounce_ms: int = Field(default=2000, ge=0, le=60_000)
    retrieval_top_tables: int = Field(default=3, ge=1, le=20)
    retrieval_max_tables: int = Field(default=8, ge=1, le=50)
    retrieval_glossary_terms: int = Field(default=3, ge=0, le=20)

    # database_id -> connection URL for the read-only role, as JSON.
    database_urls: dict[str, SecretStr] = Field(default_factory=dict)
    query_timeout_ms: int = Field(default=5000, ge=100, le=60_000)
    query_max_rows: int = Field(default=500, ge=1, le=10_000)
    explanation_sample_rows: int = Field(default=20, ge=1, le=100)

    log_level: str = "INFO"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # populated from the environment
