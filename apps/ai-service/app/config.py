from functools import lru_cache
from pathlib import Path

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

    prompt_version: str = Field(default="v1", pattern=r"^v\d+$")
    prompts_dir: Path = REPO_ROOT / "prompts"
    knowledge_dir: Path = REPO_ROOT / "knowledge"

    # database_id -> connection URL for the read-only role, as JSON.
    database_urls: dict[str, SecretStr] = Field(default_factory=dict)
    query_timeout_ms: int = Field(default=5000, ge=100, le=60_000)
    query_max_rows: int = Field(default=500, ge=1, le=10_000)
    explanation_sample_rows: int = Field(default=20, ge=1, le=100)

    log_level: str = "INFO"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # populated from the environment
