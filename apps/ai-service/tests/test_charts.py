import datetime as dt
from decimal import Decimal

from app.charts import suggest_chart


def test_empty_result_is_table() -> None:
    assert suggest_chart(["a"], []).type == "table"


def test_single_value_is_metric() -> None:
    chart = suggest_chart(["revenue"], [[Decimal("123.45")]])
    assert chart.type == "metric"
    assert chart.y_axis == "revenue"


def test_single_row_of_measures_is_metric() -> None:
    chart = suggest_chart(["revenue", "average_order_value"], [[Decimal("10"), Decimal("2.5")]])
    assert (chart.type, chart.y_axis) == ("metric", "revenue")


def test_category_and_measure_is_bar() -> None:
    chart = suggest_chart(["category", "revenue"], [["Books", Decimal(1)], ["Toys", Decimal(2)]])
    assert (chart.type, chart.x_axis, chart.y_axis) == ("bar", "category", "revenue")


def test_id_columns_are_not_measures() -> None:
    chart = suggest_chart(
        ["product_id", "product_name", "revenue"], [[1, "A", Decimal(5)], [2, "B", Decimal(3)]]
    )
    assert (chart.type, chart.x_axis, chart.y_axis) == ("bar", "product_id", "revenue")


def test_month_text_is_line() -> None:
    chart = suggest_chart(["month", "revenue"], [["2026-01", 1.0], ["2026-02", 2.0]])
    assert (chart.type, chart.x_axis, chart.y_axis) == ("line", "month", "revenue")


def test_date_values_are_temporal() -> None:
    rows = [[dt.date(2026, 1, 1), 3], [dt.date(2026, 2, 1), 4]]
    assert suggest_chart(["d", "orders"], rows).type == "line"


def test_long_format_gets_series_key() -> None:
    rows = [["2026-01", "Books", 1.0], ["2026-01", "Toys", 2.0], ["2026-02", "Books", 3.0]]
    chart = suggest_chart(["month", "category", "revenue"], rows)
    assert (chart.type, chart.x_axis, chart.series_key) == ("line", "month", "category")


def test_no_measure_is_table() -> None:
    assert suggest_chart(["name", "email"], [["a", "b"]]).type == "table"


def test_too_many_categories_is_table() -> None:
    rows = [[f"c{i}", i] for i in range(51)]
    assert suggest_chart(["customer", "orders"], rows).type == "table"
