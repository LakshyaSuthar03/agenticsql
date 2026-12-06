# Business glossary: demo-db

These definitions are authoritative. Generated SQL must use them exactly and must
not invent alternative definitions.

Each term lists the tables its definition requires (`Tables:`). When a definition
is retrieved for a question, those tables are always included in the schema
context, so the model never sees a definition it cannot apply.

## Completed order
Tables: orders
An order with `orders.status = 'completed'`. Orders that are pending, processing,
shipped, cancelled or refunded are not completed.

## Revenue
Tables: orders, order_items
Money earned (sales) from completed orders only.
- Overall or per-customer / per-period revenue: `SUM(orders.total_amount)` over completed orders.
- Per-product or per-category revenue: `SUM(order_items.quantity * order_items.unit_price)`
  over items belonging to completed orders (join order_items to orders and filter on status).
Both formulas give the same total. Never use `products.price` for revenue (it is
the current list price, not what was charged) and never use `payments.amount`.

## Average order value (AOV)
Tables: orders
Revenue divided by the number of completed orders:
`SUM(orders.total_amount) / COUNT(orders.id)` over completed orders.

## Total orders
Tables: orders
`COUNT(orders.id)` across all statuses, unless the question asks for a specific
status (e.g. "completed orders", "cancelled orders").

## Unique customers
Tables: orders
`COUNT(DISTINCT orders.customer_id)` over completed orders.

## Time periods
Tables: orders
Dates refer to `orders.order_date`. Group by month with
`date_trunc('month', orders.order_date)`. Relative periods ("last 6 months") are
relative to `CURRENT_DATE`.
