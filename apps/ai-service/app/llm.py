import json
from typing import Any, Protocol

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from pydantic import JsonValue

from app.models import SqlGeneration, TokenUsage
from app.prompts import PromptRegistry


class LLMError(Exception):
    """The LLM call failed or returned unusable output. Message is safe to log, not to show."""


class LLMRateLimitError(LLMError):
    """The provider rejected the call with HTTP 429 (after the client's own retries)."""


def _call_error(what: str, exc: Exception) -> LLMError:
    import openai

    if isinstance(exc, openai.RateLimitError):
        return LLMRateLimitError(f"{what} rate limited")
    return LLMError(f"{what} call failed: {type(exc).__name__}")


class LLMClient(Protocol):
    model_name: str
    prompt_version: str

    def generate_sql(
        self, *, question: str, schema: str, glossary: str, max_rows: int
    ) -> tuple[SqlGeneration, TokenUsage]: ...

    def explain(
        self,
        *,
        question: str,
        columns: list[str],
        rows: list[list[JsonValue]],
        row_count: int,
        truncated: bool,
    ) -> tuple[str, TokenUsage]: ...


def _usage(message: Any) -> TokenUsage:
    meta = getattr(message, "usage_metadata", None) or {}
    return TokenUsage(
        input_tokens=int(meta.get("input_tokens", 0)),
        output_tokens=int(meta.get("output_tokens", 0)),
        total_tokens=int(meta.get("total_tokens", 0)),
    )


class OpenAIClient:
    """OpenAI chat model via LangChain. All prompt text comes from the prompt registry."""

    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        temperature: float,
        timeout_s: float,
        prompts: PromptRegistry,
        base_url: str | None = None,
    ) -> None:
        self.model_name = model
        self.prompt_version = prompts.version
        self._prompts = prompts
        self._chat = ChatOpenAI(
            model=model,
            api_key=api_key,
            base_url=base_url,
            temperature=temperature,
            timeout=timeout_s,
            max_retries=2,
        )
        self._sql_chain = self._chat.with_structured_output(
            SqlGeneration, method="json_schema", strict=True, include_raw=True
        )

    def generate_sql(
        self, *, question: str, schema: str, glossary: str, max_rows: int
    ) -> tuple[SqlGeneration, TokenUsage]:
        system, user = self._prompts.get("sql_generation").render(
            schema=schema, glossary=glossary, question=question, max_rows=max_rows
        )
        try:
            result = self._sql_chain.invoke(self._messages(system, user))
        except Exception as exc:  # network, auth, rate-limit, timeout
            raise _call_error("sql generation", exc) from exc
        if not isinstance(result, dict):
            raise LLMError("unexpected structured output shape")
        usage = _usage(result.get("raw"))
        parsed = result.get("parsed")
        if not isinstance(parsed, SqlGeneration):
            raise LLMError(f"could not parse structured output: {result.get('parsing_error')}")
        return parsed, usage

    def explain(
        self,
        *,
        question: str,
        columns: list[str],
        rows: list[list[JsonValue]],
        row_count: int,
        truncated: bool,
    ) -> tuple[str, TokenUsage]:
        system, user = self._prompts.get("result_explanation").render(
            question=question,
            row_count=row_count,
            truncated_note=" (result was truncated at the row limit)" if truncated else "",
            columns=", ".join(columns),
            sample_size=len(rows),
            rows=json.dumps(rows, default=str),
        )
        try:
            message = self._chat.invoke(self._messages(system, user))
        except Exception as exc:
            raise _call_error("explanation", exc) from exc
        if not isinstance(message, AIMessage) or not isinstance(message.content, str):
            raise LLMError("unexpected explanation output")
        return message.content.strip(), _usage(message)

    @staticmethod
    def _messages(system: str, user: str) -> list[BaseMessage]:
        return [SystemMessage(content=system), HumanMessage(content=user)]
