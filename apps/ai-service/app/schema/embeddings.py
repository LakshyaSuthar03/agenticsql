import threading
from pathlib import Path
from typing import Any, Protocol

from langchain_openai import OpenAIEmbeddings

OPENAI_DEFAULT_MODEL = "text-embedding-3-small"
LOCAL_DEFAULT_MODEL = "BAAI/bge-small-en-v1.5"


class EmbeddingError(Exception):
    """Embedding call failed or returned vectors of the wrong size."""


class Embedder(Protocol):
    model_name: str
    dimensions: int

    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str) -> list[float]: ...


def _check(vector: list[float], dimensions: int) -> list[float]:
    if len(vector) != dimensions:
        raise EmbeddingError(f"expected {dimensions}-dimensional embeddings, got {len(vector)}")
    return vector


class OpenAIEmbedder:
    """OpenAI (or an OpenAI-compatible endpoint that serves embeddings)."""

    dimensions = 1536

    def __init__(
        self, *, api_key: str, model: str, timeout_s: float, base_url: str | None = None
    ) -> None:
        self.model_name = model
        self._client = OpenAIEmbeddings(
            model=model,
            openai_api_key=api_key,
            openai_api_base=base_url,
            # text-embedding-3-* can be shortened; older models are fixed-size.
            dimensions=self.dimensions if model.startswith("text-embedding-3") else None,
            # Documents are short; send plain strings rather than tiktoken token ids.
            check_embedding_ctx_length=False,
            request_timeout=timeout_s,
            max_retries=2,
        )

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        try:
            vectors = self._client.embed_documents(texts)
        except Exception as exc:
            raise EmbeddingError(f"embedding call failed: {type(exc).__name__}") from exc
        return [_check(v, self.dimensions) for v in vectors]

    def embed_query(self, text: str) -> list[float]:
        try:
            vector = self._client.embed_query(text)
        except Exception as exc:
            raise EmbeddingError(f"embedding call failed: {type(exc).__name__}") from exc
        return _check(vector, self.dimensions)


class LocalEmbedder:
    """Open-source embedding model run in-process on CPU (fastembed / ONNX Runtime).

    For chat providers that offer no embeddings API (e.g. Groq), and for keyless
    setups. Schema metadata and questions never leave the container for embedding.
    The model is downloaded once into cache_dir on first use.
    """

    def __init__(self, *, model: str, cache_dir: Path | None = None) -> None:
        from fastembed import TextEmbedding

        supported = {m["model"]: m for m in TextEmbedding.list_supported_models()}
        if model not in supported:
            raise ValueError(f"unsupported local embedding model: {model}")
        self.model_name = model
        self.dimensions = int(supported[model]["dim"])
        self._cache_dir = cache_dir
        self._model: Any = None
        self._lock = threading.Lock()

    def _load(self) -> Any:
        # FastAPI runs handlers in a thread pool; load the model exactly once.
        with self._lock:
            if self._model is None:
                from fastembed import TextEmbedding

                self._model = TextEmbedding(
                    model_name=self.model_name,
                    cache_dir=str(self._cache_dir) if self._cache_dir else None,
                )
            return self._model

    def warm_up(self) -> None:
        self.embed_query("warm up")

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        try:
            vectors = [v.tolist() for v in self._load().embed(texts)]
        except Exception as exc:
            raise EmbeddingError(f"local embedding failed: {type(exc).__name__}") from exc
        return [_check(v, self.dimensions) for v in vectors]

    def embed_query(self, text: str) -> list[float]:
        try:
            vector = next(iter(self._load().query_embed(text))).tolist()
        except Exception as exc:
            raise EmbeddingError(f"local embedding failed: {type(exc).__name__}") from exc
        return _check(vector, self.dimensions)
