CREATE TABLE IF NOT EXISTS carts (
  id TEXT PRIMARY KEY,
  items TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  cart_id TEXT NOT NULL,
  customer TEXT NOT NULL,
  email TEXT NOT NULL,
  delivery TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  due TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'needs_review',
  amount_cents INTEGER,
  square_order_id TEXT,
  square_url TEXT,
  venmo_url TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders(created_at);
CREATE INDEX IF NOT EXISTS orders_square_order_id_idx ON orders(square_order_id);
