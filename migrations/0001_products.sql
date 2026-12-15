CREATE TABLE products (
  id bigint PRIMARY KEY,
  name text NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO products (id, name, price_cents) VALUES
  (1, 'Espresso', 300),
  (2, 'Flat white', 450),
  (3, 'Cold brew', 500);
