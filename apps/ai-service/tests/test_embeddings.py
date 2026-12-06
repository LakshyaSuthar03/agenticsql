import math
import os

import pytest
from pydantic import SecretStr

from app.config import Settings
from app.main import build_embedder
from app.schema.embeddings import LocalEmbedder, OpenAIEmbedder

TOKEN = "test-internal-token-1234567890"


def settings(**kw: object) -> Settings:
    return Settings(ai_service_token=TOKEN, rag_database_url="postgresql://unused", **kw)  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def isolated_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in list(os.environ):
        if name.startswith(("OPENAI_", "EMBEDDING_")):
            monkeypatch.delenv(name)


def test_provider_selection() -> None:
    assert build_embedder(settings()) is None  # openai provider without a key
    openai = build_embedder(settings(openai_api_key=SecretStr("sk-test")))
    assert isinstance(openai, OpenAIEmbedder)
    assert (openai.model_name, openai.dimensions) == ("text-embedding-3-small", 1536)
    # Local needs no key and does not load the model until first use.
    local = build_embedder(settings(embedding_provider="local"))
    assert isinstance(local, LocalEmbedder)
    assert (local.model_name, local.dimensions) == ("BAAI/bge-small-en-v1.5", 384)


def test_unknown_local_model_fails_fast() -> None:
    with pytest.raises(ValueError, match="unsupported local embedding model"):
        LocalEmbedder(model="not/a-model")


def _cos(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True)) / (
        math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b))
    )


@pytest.mark.skipif(
    not os.environ.get("RUN_LOCAL_EMBEDDING_TESTS"),
    reason="downloads ~67 MB model; set RUN_LOCAL_EMBEDDING_TESTS=1",
)
def test_local_model_is_semantic() -> None:
    embedder = LocalEmbedder(model="BAAI/bge-small-en-v1.5")
    docs = embedder.embed_documents(
        [
            "Table payments: payment attempts (transactions) for orders, with payment method.",
            "Table categories: product categories (departments) such as Books or Clothing.",
        ]
    )
    query = embedder.embed_query("How do customers pay?")
    assert len(query) == 384 and all(len(d) == 384 for d in docs)
    # No word overlap with "pay" vs "payments" stemming needed: semantic match.
    assert _cos(query, docs[0]) > _cos(query, docs[1])
