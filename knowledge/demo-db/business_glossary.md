# Business glossary: demo-db

These definitions are authoritative. Generated SQL must use them exactly and must
not invent alternative definitions.

## Completed order
An order with `orders.status = 'completed'`. Orders that are pending, processing,
shipped, cancelled or refunded are not completed.

## Revenue
Money earned from completed orders only.
- Overall or per-customer / per-period revenue: `SUM(orders.total_amount)` over completed orders.
- Per-product or per-category revenue: `SUM(order_items.quantity * order_items.unit_price)`
  over items belonging to completed orders.
Both formulas give the same total. Never use `products.price` for revenue (it is
the current list price, not what was charged) and never use `payments.amount`.

## Average order value (AOV)
Revenue divided by the number of completed orders:
`SUM(orders.total_amount) / COUNT(orders.id)` over completed orders.

## Total orders
`COUNT(orders.id)` across all statuses, unless the question asks for a specific
status (e.g. "completed orders", "cancelled orders").

## Unique customers
`COUNT(DISTINCT orders.customer_id)` over completed orders.

## Time periods
Dates refer to `orders.order_date`. Group by month with
`date_trunc('month', orders.order_date)`. Relative periods ("last 6 months") are
relative to `CURRENT_DATE`.
