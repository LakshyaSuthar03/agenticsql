from typing import Protocol

from langchain_openai import OpenAIEmbeddings

# Fixed by the rag.schema_documents.embedding column type (vector(1536)).
EMBEDDING_DIMENSIONS = 1536


class EmbeddingError(Exception):
    """Embedding call failed or returned vectors of the wrong size."""


class Embedder(Protocol):
    model_name: str

    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str) -> list[float]: ...


class OpenAIEmbedder:
    def __init__(
        self, *, api_key: str, model: str, timeout_s: float, base_url: str | None = None
    ) -> None:
        self.model_name = model
        self._client = OpenAIEmbeddings(
            model=model,
            openai_api_key=api_key,
            openai_api_base=base_url,
            # text-embedding-3-* can be shortened; older models are fixed-size.
            dimensions=EMBEDDING_DIMENSIONS if model.startswith("text-embedding-3") else None,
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
        return [self._check(v) for v in vectors]

    def embed_query(self, text: str) -> list[float]:
        try:
            return self._check(self._client.embed_query(text))
        except EmbeddingError:
            raise
        except Exception as exc:
            raise EmbeddingError(f"embedding call failed: {type(exc).__name__}") from exc

    @staticmethod
    def _check(vector: list[float]) -> list[float]:
        if len(vector) != EMBEDDING_DIMENSIONS:
            raise EmbeddingError(
                f"expected {EMBEDDING_DIMENSIONS}-dimensional embeddings, got {len(vector)}"
            )
        return vector
