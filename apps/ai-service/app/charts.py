"""Deterministic chart suggestion from result shape. No LLM involved."""

import datetime as dt
import re
from decimal import Decimal
from typing import Any

from app.models import ChartSpec

_TEMPORAL_NAME = re.compile(r"(^|_)(date|day|week|month|quarter|year|period|time)(_|$)", re.I)
_ID_NAME = re.compile(r"(^id$|_id$)", re.I)
MAX_BAR_ROWS = 50


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float | Decimal) and not isinstance(value, bool)


def _column_kind(name: str, values: list[Any]) -> str:
    present = [v for v in values if v is not None]
    if not present:
        return "empty"
    if all(isinstance(v, dt.date | dt.datetime) for v in present):
        return "temporal"
    if all(_is_number(v) for v in present):
        # ids and bare years are labels, not measures
        if _ID_NAME.search(name) or name.lower() in {"year", "month", "quarter", "week"}:
            return "temporal" if _TEMPORAL_NAME.search(name) else "category"
        return "measure"
    if _TEMPORAL_NAME.search(name):
        return "temporal"
    return "category"


def suggest_chart(columns: list[str], rows: list[list[Any]]) -> ChartSpec:
    if not rows or not columns:
        return ChartSpec(type="table")

    kinds = {name: _column_kind(name, [row[i] for row in rows]) for i, name in enumerate(columns)}
    measures = [c for c in columns if kinds[c] == "measure"]
    temporals = [c for c in columns if kinds[c] == "temporal"]
    categories = [c for c in columns if kinds[c] == "category"]

    if not measures:
        return ChartSpec(type="table")
    if len(rows) == 1 and not temporals and not categories:
        return ChartSpec(type="metric", y_axis=measures[0])

    y = measures[0]
    if temporals:
        x = temporals[0]
        # (period, category, measure) in long format -> one line per category
        series = categories[0] if len(categories) == 1 else None
        if len(rows) < 2:
            return ChartSpec(type="bar", x_axis=x, y_axis=y, series_key=series)
        return ChartSpec(type="line", x_axis=x, y_axis=y, series_key=series)
    if categories and len(rows) <= MAX_BAR_ROWS:
        return ChartSpec(type="bar", x_axis=categories[0], y_axis=y)
    return ChartSpec(type="table")
