import datetime as dt
import uuid
from decimal import Decimal

import pytest

from app.config import REPO_ROOT
from app.executor import to_json_value
from app.prompts import PromptRegistry


@pytest.mark.parametrize("version", ["v1", "v2"])
def test_prompts_render_with_all_placeholders(version: str) -> None:
    registry = PromptRegistry(REPO_ROOT / "prompts", version)
    system, user = registry.get("sql_generation").render(
        schema="S", glossary="G", question="Q?", max_rows=500
    )
    assert "LIMIT 500" in system and "\nS\n" in system and "\nG" in system
    assert user == "Question: Q?"
    system, user = registry.get("result_explanation").render(
        question="Q", row_count=1, truncated_note="", columns="a", sample_size=1, rows="[[1]]"
    )
    assert "[[1]]" in user


def test_missing_placeholder_raises() -> None:
    registry = PromptRegistry(REPO_ROOT / "prompts", "v1")
    with pytest.raises(KeyError):
        registry.get("sql_generation").render(question="Q")


def test_unknown_prompt_version() -> None:
    with pytest.raises(FileNotFoundError):
        PromptRegistry(REPO_ROOT / "prompts", "v999")


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (Decimal("12.50"), 12.5),
        (dt.date(2026, 1, 2), "2026-01-02"),
        (dt.datetime(2026, 1, 2, 3, 4, 5, tzinfo=dt.UTC), "2026-01-02T03:04:05+00:00"),
        (uuid.UUID(int=1), "00000000-0000-0000-0000-000000000001"),
        (b"\x00", "<binary>"),
        (float("nan"), None),
        (True, True),
        (None, None),
    ],
)
def test_to_json_value(value: object, expected: object) -> None:
    assert to_json_value(value) == expected
