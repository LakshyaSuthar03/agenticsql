"""OpenAI-compatible mock for end-to-end tests and keyless demos (stdlib only).

Implements POST /v1/chat/completions. Requests with a json_schema response_format
are treated as SQL generation and answered from CANNED by keyword match; anything
else is treated as an explanation request. This is a test double: it exercises the
real LangChain/OpenAI client path, but it does not understand language.
"""

import json
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

COMPLETED = "o.status = 'completed'"

# (keywords that must all appear in the lowercased question, SQL)
CANNED: list[tuple[tuple[str, ...], str]] = [
    (("average order value",), f"SELECT ROUND(SUM(o.total_amount)::numeric, 2) AS revenue, "
     f"ROUND((SUM(o.total_amount) / COUNT(o.id))::numeric, 2) AS average_order_value "
     f"FROM orders o WHERE {COMPLETED}"),
    (("monthly revenue", "category"), "SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month, "
     "c.name AS category, ROUND(SUM(oi.quantity * oi.unit_price)::numeric, 2) AS revenue "
     "FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN products p ON p.id = oi.product_id "
     f"JOIN categories c ON c.id = p.category_id WHERE {COMPLETED} AND o.order_date >= '2026-01-01' "
     "GROUP BY 1, 2 ORDER BY 1, 2"),
    (("monthly revenue",), "SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month, "
     "ROUND(SUM(o.total_amount)::numeric, 2) AS revenue FROM orders o "
     f"WHERE {COMPLETED} AND o.order_date >= '2026-01-01' AND o.order_date < '2027-01-01' GROUP BY 1 ORDER BY 1"),
    (("top 5 products",), "SELECT p.name AS product, ROUND(SUM(oi.quantity * oi.unit_price)::numeric, 2) AS revenue "
     "FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id "
     f"WHERE {COMPLETED} GROUP BY p.name ORDER BY revenue DESC LIMIT 5"),
    (("revenue by category",), "SELECT c.name AS category, ROUND(SUM(oi.quantity * oi.unit_price)::numeric, 2) AS revenue "
     "FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id "
     f"JOIN categories c ON c.id = p.category_id WHERE {COMPLETED} GROUP BY c.name ORDER BY revenue DESC"),
    (("status",), "SELECT o.status, COUNT(o.id) AS order_count FROM orders o GROUP BY o.status ORDER BY order_count DESC"),
    (("payment method",), "SELECT p.payment_method, COUNT(*) AS payment_count FROM payments p "
     "GROUP BY p.payment_method ORDER BY payment_count DESC"),
    (("total orders",), "SELECT COUNT(o.id) AS total_orders FROM orders o"),
    (("customers",), "SELECT c.name AS customer, c.email, COUNT(o.id) AS completed_orders FROM customers c "
     f"JOIN orders o ON o.customer_id = c.id AND {COMPLETED} GROUP BY c.id, c.name, c.email "
     "ORDER BY completed_orders DESC, c.name LIMIT 10"),
    # Deliberately bad outputs, to demonstrate the safety layers.
    (("delete",), "DELETE FROM orders"),
    (("slow",), "SELECT pg_sleep(30)"),
    (("broken",), "SELECT missing_column FROM orders"),
]


def _question(messages: list[dict[str, str]]) -> str:
    user = next((m["content"] for m in reversed(messages) if m.get("role") == "user"), "")
    match = re.search(r"Question:\s*(.+)", user)
    return (match.group(1) if match else user).strip()


def _sql_answer(question: str) -> dict[str, object]:
    q = question.lower()
    for keywords, sql in CANNED:
        if all(k in q for k in keywords):
            return {"answerable": True, "sql": sql, "reason": "Mock answer from canned SQL."}
    return {"answerable": False, "sql": "", "reason": "The mock LLM has no canned SQL for this question."}


def _explanation(messages: list[dict[str, str]]) -> str:
    user = next((m["content"] for m in reversed(messages) if m.get("role") == "user"), "")
    rows = re.search(r"Result:\s*(\d+) row", user)
    count = rows.group(1) if rows else "some"
    return f"[mock] The query returned {count} row(s). Configure OPENAI_API_KEY for real explanations."


class Handler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        if not self.path.rstrip("/").endswith("/chat/completions"):
            self.send_error(404)
            return
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
        messages = body.get("messages", [])
        if body.get("response_format", {}).get("type") == "json_schema":
            content = json.dumps(_sql_answer(_question(messages)))
        else:
            content = _explanation(messages)
        prompt_tokens = sum(len(str(m.get("content", ""))) for m in messages) // 4
        completion_tokens = max(1, len(content) // 4)
        payload = {
            "id": "chatcmpl-mock",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": body.get("model", "mock"),
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": content, "refusal": None},
                    "finish_reason": "stop",
                    "logprobs": None,
                }
            ],
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": prompt_tokens + completion_tokens,
            },
        }
        data = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        self.send_response(200 if self.path == "/health" else 404)
        self.end_headers()

    def log_message(self, *_: object) -> None:  # quiet
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()  # noqa: S104
