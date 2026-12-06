-- Up Migration
-- Curated descriptions for schema elements. They are indexed for schema retrieval
-- (v0.2.0) and describe meaning only; business metric definitions live in the
-- approved glossary (knowledge/<database>/business_glossary.md).
COMMENT ON TABLE categories IS 'Product categories (departments) such as Electronics, Books or Clothing.';
COMMENT ON COLUMN categories.name IS 'Category name, unique.';

COMMENT ON TABLE products IS 'Product catalog: the items sold, each belonging to one category, with its current list price.';
COMMENT ON COLUMN products.name IS 'Product name.';
COMMENT ON COLUMN products.category_id IS 'Category the product belongs to.';
COMMENT ON COLUMN products.price IS 'Current list price. Not the price actually charged on past orders; see order_items.unit_price.';

COMMENT ON TABLE customers IS 'Customers (shoppers, buyers, users) who place orders.';
COMMENT ON COLUMN customers.name IS 'Customer full name.';
COMMENT ON COLUMN customers.email IS 'Customer email address (personal data).';
COMMENT ON COLUMN customers.created_at IS 'When the customer signed up (registration date).';

COMMENT ON TABLE orders IS 'Customer orders (purchases, sales). One row per order with its date, status and total amount. Revenue counts completed orders only.';
COMMENT ON COLUMN orders.customer_id IS 'Customer who placed the order.';
COMMENT ON COLUMN orders.order_date IS 'When the order was placed. Use for time periods, trends, monthly or yearly breakdowns.';
COMMENT ON COLUMN orders.status IS 'Order lifecycle status (completed, cancelled, refunded, shipped, processing, pending).';
COMMENT ON COLUMN orders.total_amount IS 'Order total: sum of quantity * unit_price over the order''s items. Basis for revenue and average order value.';

COMMENT ON TABLE order_items IS 'Line items of each order: which products were bought, in what quantity and at what unit price. Use for product or category level sales and revenue.';
COMMENT ON COLUMN order_items.order_id IS 'Order this line item belongs to.';
COMMENT ON COLUMN order_items.product_id IS 'Product purchased.';
COMMENT ON COLUMN order_items.quantity IS 'Number of units purchased (units sold).';
COMMENT ON COLUMN order_items.unit_price IS 'Price actually charged per unit, after any discount.';

COMMENT ON TABLE payments IS 'Payment attempts (transactions) for orders. An order may have a failed attempt followed by a completed one.';
COMMENT ON COLUMN payments.order_id IS 'Order being paid for.';
COMMENT ON COLUMN payments.payment_method IS 'How the customer paid (credit card, debit card, PayPal, bank transfer, gift card).';
COMMENT ON COLUMN payments.payment_status IS 'Outcome of the payment attempt (completed, failed, pending, refunded).';
COMMENT ON COLUMN payments.amount IS 'Amount of the payment attempt. Not revenue; see the business glossary.';

-- Down Migration
COMMENT ON TABLE categories IS NULL;
COMMENT ON COLUMN categories.name IS NULL;
COMMENT ON TABLE products IS NULL;
COMMENT ON COLUMN products.name IS NULL;
COMMENT ON COLUMN products.category_id IS NULL;
COMMENT ON COLUMN products.price IS NULL;
COMMENT ON TABLE customers IS NULL;
COMMENT ON COLUMN customers.name IS NULL;
COMMENT ON COLUMN customers.email IS NULL;
COMMENT ON COLUMN customers.created_at IS NULL;
COMMENT ON TABLE orders IS 'One row per customer order. Revenue counts only status = completed.';
COMMENT ON COLUMN orders.customer_id IS NULL;
COMMENT ON COLUMN orders.order_date IS NULL;
COMMENT ON COLUMN orders.status IS NULL;
COMMENT ON COLUMN orders.total_amount IS 'Sum of quantity * unit_price over the order''s items.';
COMMENT ON TABLE order_items IS NULL;
COMMENT ON COLUMN order_items.order_id IS NULL;
COMMENT ON COLUMN order_items.product_id IS NULL;
COMMENT ON COLUMN order_items.quantity IS NULL;
COMMENT ON COLUMN order_items.unit_price IS NULL;
COMMENT ON TABLE payments IS 'Payment attempts. An order may have a failed attempt followed by a completed one.';
COMMENT ON COLUMN payments.order_id IS NULL;
COMMENT ON COLUMN payments.payment_method IS NULL;
COMMENT ON COLUMN payments.payment_status IS NULL;
COMMENT ON COLUMN payments.amount IS NULL;
