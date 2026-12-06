# Schema: demo-db (PostgreSQL, schema "public")

categories
  id          integer  PK
  name        text     unique category name, e.g. 'Electronics', 'Books'

products
  id          integer  PK
  name        text
  category_id integer  FK -> categories.id
  price       numeric(10,2)  current list price

customers
  id          integer  PK
  name        text
  email       text     unique
  created_at  timestamptz    signup time

orders
  id           integer  PK
  customer_id  integer  FK -> customers.id
  order_date   timestamptz
  status       text     one of: 'pending', 'processing', 'shipped', 'completed', 'cancelled', 'refunded'
  total_amount numeric(12,2)  equals SUM(order_items.quantity * order_items.unit_price) for the order

order_items
  id          integer  PK
  order_id    integer  FK -> orders.id
  product_id  integer  FK -> products.id
  quantity    integer  > 0
  unit_price  numeric(10,2)  price actually charged (may differ from products.price due to discounts)

payments
  id              integer  PK
  order_id        integer  FK -> orders.id   (an order can have several payment attempts)
  payment_method  text     one of: 'credit_card', 'debit_card', 'paypal', 'bank_transfer', 'gift_card'
  payment_status  text     one of: 'pending', 'completed', 'failed', 'refunded'
  amount          numeric(12,2)

Relationships
  products.category_id   -> categories.id
  orders.customer_id     -> customers.id
  order_items.order_id   -> orders.id
  order_items.product_id -> products.id
  payments.order_id      -> orders.id
