// Deterministic seed for the demo e-commerce database.
//
// The same code always produces the same rows: every random choice comes from a
// seeded PRNG and all dates fall in a fixed window (never relative to now()), so
// benchmark questions have stable expected answers.
//
// Usage: DEMO_OWNER_DATABASE_URL=... tsx src/seed.ts [--reset]
//   Without --reset the script is a no-op when data already exists.
import pg from 'pg';

const SEED = 42;
const WINDOW_START = Date.UTC(2025, 5, 1); // 2025-06-01
const WINDOW_END = Date.UTC(2026, 10, 30, 23, 59, 59); // 2026-11-30
const CUSTOMER_START = Date.UTC(2025, 0, 1);
const CUSTOMER_COUNT = 120;
const ORDER_COUNT = 600;
const DAY_MS = 86_400_000;

// mulberry32: tiny, fast, good enough for synthetic data, fully reproducible.
function createRng(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(next() * items.length)];
    if (item === undefined) throw new Error('pick() on empty list');
    return item;
  };
  const weighted = <T>(entries: readonly (readonly [T, number])[]): T => {
    const total = entries.reduce((sum, [, w]) => sum + w, 0);
    let roll = next() * total;
    for (const [value, weight] of entries) {
      roll -= weight;
      if (roll < 0) return value;
    }
    const last = entries[entries.length - 1];
    if (!last) throw new Error('weighted() on empty list');
    return last[0];
  };
  return { next, int, pick, weighted };
}

const CATALOG: Record<string, [string, number][]> = {
  Electronics: [
    ['Wireless Noise-Cancelling Headphones', 249.0],
    ['4K Streaming Media Player', 59.99],
    ['Bluetooth Portable Speaker', 89.5],
    ['Smart Fitness Watch', 199.0],
    ['USB-C Charging Hub', 39.99],
  ],
  'Home & Kitchen': [
    ['Stainless Steel Cookware Set', 179.0],
    ['Programmable Coffee Maker', 89.99],
    ['High-Speed Blender', 129.0],
    ['Cast Iron Dutch Oven', 74.5],
    ['Bamboo Cutting Board Set', 29.99],
  ],
  'Sports & Outdoors': [
    ['Ultralight Camping Tent', 219.0],
    ['Adjustable Dumbbell Pair', 299.0],
    ['Yoga Mat Pro', 49.99],
    ['Insulated Water Bottle', 27.5],
    ['Trail Running Backpack', 84.0],
  ],
  Books: [
    ['The Data Warehouse Toolkit', 54.99],
    ['Designing Data-Intensive Applications', 46.5],
    ['Clean Architecture', 34.99],
    ['The Pragmatic Programmer', 41.0],
    ['Storytelling with Data', 29.99],
  ],
  Clothing: [
    ['Merino Wool Sweater', 98.0],
    ['Waterproof Rain Jacket', 139.0],
    ['Organic Cotton T-Shirt', 24.99],
    ['Slim Fit Chinos', 64.5],
    ['Leather Chelsea Boots', 189.0],
  ],
  Beauty: [
    ['Vitamin C Serum', 32.0],
    ['Hydrating Face Moisturizer', 28.5],
    ['Natural Bristle Hair Brush', 22.0],
    ['SPF 50 Mineral Sunscreen', 19.99],
    ['Aromatherapy Diffuser', 45.0],
  ],
  Toys: [
    ['STEM Robotics Kit', 119.0],
    ['Wooden Building Blocks', 39.5],
    ['1000-Piece Jigsaw Puzzle', 21.99],
    ['Remote Control Car', 69.0],
    ['Strategy Board Game', 44.99],
  ],
  Grocery: [
    ['Single-Origin Coffee Beans 1kg', 34.0],
    ['Extra Virgin Olive Oil 1L', 18.5],
    ['Organic Green Tea 100ct', 14.99],
    ['Dark Chocolate Assortment', 26.0],
    ['Raw Wildflower Honey', 16.5],
  ],
};

const FIRST_NAMES = [
  'Aarav', 'Olivia', 'Liam', 'Priya', 'Noah', 'Emma', 'Mateo', 'Sofia', 'Ethan', 'Mia',
  'Lucas', 'Aisha', 'Kenji', 'Chloe', 'Omar', 'Isabella', 'Daniel', 'Zara', 'Leo', 'Hannah',
  'Arjun', 'Grace', 'Diego', 'Nora', 'Samuel', 'Yuki', 'Elena', 'Ravi', 'Lily', 'Jonas',
];
const LAST_NAMES = [
  'Sharma', 'Johnson', 'Garcia', 'Chen', 'Williams', 'Patel', 'Müller', 'Kim', 'Brown', 'Rossi',
  'Nguyen', 'Silva', 'Okafor', 'Tanaka', 'Smith', 'Kowalski', 'Haddad', 'Larsen', 'Dubois', 'Mehta',
];

type Row = (string | number | Date)[];

async function insertMany(client: pg.PoolClient, table: string, columns: string[], rows: Row[]) {
  const chunkSize = 1000;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const params: (string | number | Date)[] = [];
    const tuples = chunk.map((row) => {
      const placeholders = row.map((value) => {
        params.push(value);
        return `$${params.length}`;
      });
      return `(${placeholders.join(', ')})`;
    });
    await client.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')}`,
      params,
    );
  }
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function generate() {
  const rng = createRng(SEED);

  const categories: Row[] = [];
  const products: { id: number; price: number }[] = [];
  const productRows: Row[] = [];
  let categoryId = 0;
  for (const [categoryName, items] of Object.entries(CATALOG)) {
    categoryId += 1;
    categories.push([categoryId, categoryName]);
    for (const [name, price] of items) {
      const id = products.length + 1;
      products.push({ id, price });
      productRows.push([id, name, categoryId, price]);
    }
  }

  const customers: { id: number; createdAt: number }[] = [];
  const customerRows: Row[] = [];
  const usedEmails = new Set<string>();
  for (let id = 1; id <= CUSTOMER_COUNT; id++) {
    const first = rng.pick(FIRST_NAMES);
    const last = rng.pick(LAST_NAMES);
    const base = `${first}.${last}`.toLowerCase().normalize('NFD').replace(/[^a-z.]/g, '');
    let email = `${base}@example.com`;
    for (let n = 2; usedEmails.has(email); n++) email = `${base}${n}@example.com`;
    usedEmails.add(email);
    // Signups span ~18 months, skewed early so most customers can order across the window.
    const createdAt =
      CUSTOMER_START + Math.floor(540 * rng.next() ** 1.6) * DAY_MS + rng.int(0, 86_399) * 1000;
    customers.push({ id, createdAt });
    customerRows.push([id, `${first} ${last}`, email, new Date(createdAt)]);
  }

  // Seasonal weighting: busier in Nov/Dec, quieter in Feb.
  const monthWeight = [0.9, 0.7, 0.9, 1.0, 1.0, 1.0, 1.0, 1.05, 1.0, 1.1, 1.5, 1.6];

  const orderRows: Row[] = [];
  const itemRows: Row[] = [];
  const paymentRows: Row[] = [];
  let itemId = 0;
  let paymentId = 0;

  for (let orderId = 1; orderId <= ORDER_COUNT; orderId++) {
    // Rejection-sample a date in the window (honoring seasonality), then a customer
    // who had already signed up by then.
    let orderTime: number;
    do {
      orderTime = WINDOW_START + Math.floor(rng.next() * (WINDOW_END - WINDOW_START));
    } while (rng.next() >= (monthWeight[new Date(orderTime).getUTCMonth()] ?? 1) / 1.6);
    let customer = rng.pick(customers);
    while (customer.createdAt + DAY_MS > orderTime) customer = rng.pick(customers);

    const daysBeforeEnd = (WINDOW_END - orderTime) / DAY_MS;
    const status =
      daysBeforeEnd < 10
        ? rng.weighted([
            ['pending', 3],
            ['processing', 3],
            ['shipped', 3],
            ['completed', 1],
          ] as const)
        : rng.weighted([
            ['completed', 78],
            ['cancelled', 9],
            ['refunded', 6],
            ['shipped', 4],
            ['processing', 2],
            ['pending', 1],
          ] as const);

    const itemCount = rng.weighted([
      [1, 30],
      [2, 30],
      [3, 20],
      [4, 12],
      [5, 8],
    ] as const);
    const chosen = new Set<number>();
    let total = 0;
    while (chosen.size < itemCount) {
      const product = rng.pick(products);
      if (chosen.has(product.id)) continue;
      chosen.add(product.id);
      const quantity = rng.weighted([
        [1, 60],
        [2, 25],
        [3, 10],
        [4, 5],
      ] as const);
      // Occasional 10% promotional discount captured at purchase time.
      const unitPrice = rng.next() < 0.12 ? round2(product.price * 0.9) : product.price;
      total += quantity * unitPrice;
      itemId += 1;
      itemRows.push([itemId, orderId, product.id, quantity, unitPrice]);
    }
    total = round2(total);
    orderRows.push([orderId, customer.id, new Date(orderTime), status, total]);

    const method = rng.weighted([
      ['credit_card', 45],
      ['debit_card', 20],
      ['paypal', 20],
      ['bank_transfer', 8],
      ['gift_card', 7],
    ] as const);
    const addPayment = (paymentStatus: string, paymentMethod: string = method) => {
      paymentId += 1;
      paymentRows.push([paymentId, orderId, paymentMethod, paymentStatus, total]);
    };
    switch (status) {
      case 'completed':
      case 'shipped':
      case 'processing':
        // ~6% of paid orders had a declined first attempt.
        if (rng.next() < 0.06) addPayment('failed', rng.pick(['credit_card', 'debit_card']));
        addPayment('completed');
        break;
      case 'pending':
        addPayment('pending');
        break;
      case 'cancelled':
        addPayment(rng.next() < 0.6 ? 'failed' : 'refunded');
        break;
      case 'refunded':
        addPayment('refunded');
        break;
    }
  }

  return { categories, productRows, customerRows, orderRows, itemRows, paymentRows };
}

async function main() {
  const url = process.env.DEMO_OWNER_DATABASE_URL;
  if (!url) throw new Error('DEMO_OWNER_DATABASE_URL is required');
  const reset = process.argv.includes('--reset');

  const pool = new pg.Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ n: string }>('SELECT count(*) AS n FROM orders');
    if (Number(rows[0]?.n ?? 0) > 0 && !reset) {
      console.log('[seed] demo data already present; skipping (use --reset to reseed)');
      return;
    }

    const data = generate();
    await client.query('BEGIN');
    await client.query(
      'TRUNCATE payments, order_items, orders, customers, products, categories RESTART IDENTITY',
    );
    await insertMany(client, 'categories', ['id', 'name'], data.categories);
    await insertMany(client, 'products', ['id', 'name', 'category_id', 'price'], data.productRows);
    await insertMany(client, 'customers', ['id', 'name', 'email', 'created_at'], data.customerRows);
    await insertMany(
      client,
      'orders',
      ['id', 'customer_id', 'order_date', 'status', 'total_amount'],
      data.orderRows,
    );
    await insertMany(
      client,
      'order_items',
      ['id', 'order_id', 'product_id', 'quantity', 'unit_price'],
      data.itemRows,
    );
    await insertMany(
      client,
      'payments',
      ['id', 'order_id', 'payment_method', 'payment_status', 'amount'],
      data.paymentRows,
    );
    // Explicit ids were inserted; move identity sequences past them.
    for (const table of ['categories', 'products', 'customers', 'orders', 'order_items', 'payments']) {
      await client.query(
        `SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT max(id) FROM ${table}))`,
      );
    }
    await client.query('COMMIT');
    console.log(
      `[seed] inserted ${data.categories.length} categories, ${data.productRows.length} products, ` +
        `${data.customerRows.length} customers, ${data.orderRows.length} orders, ` +
        `${data.itemRows.length} order items, ${data.paymentRows.length} payments`,
    );
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

await main();
