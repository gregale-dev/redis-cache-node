// The real Redis and PostgreSQL clients behind the small interfaces app.js uses.
import pg from "pg";
import { createClient } from "redis";

// node-postgres treats sslmode=require as verify-full and logs a warning about
// it. Gregale's database certificates verify, so ask for verify-full outright.
export function connectionString(url) {
  return url.replace(/([?&])sslmode=(prefer|require|verify-ca)(?=&|$)/, "$1sslmode=verify-full");
}

export function createStore(databaseUrl) {
  // DATABASE_URL on Gregale goes through a transaction-mode pooler: keep the
  // pool small and don't use named prepared statements.
  const pool = new pg.Pool({ connectionString: connectionString(databaseUrl), max: 5, idleTimeoutMillis: 10_000 });
  const columns = "id::int AS id, name, price_cents, updated_at";
  return {
    pool,
    async listProducts() {
      const { rows } = await pool.query(`SELECT ${columns} FROM products ORDER BY id LIMIT 100`);
      return rows;
    },
    async getProduct(id) {
      const { rows } = await pool.query(`SELECT ${columns} FROM products WHERE id = $1`, [id]);
      return rows[0] ?? null;
    },
    async upsertProduct(id, name, priceCents) {
      const { rows } = await pool.query(
        `INSERT INTO products (id, name, price_cents) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, price_cents = EXCLUDED.price_cents, updated_at = now()
         RETURNING ${columns}`,
        [id, name, priceCents],
      );
      return rows[0];
    },
  };
}

export async function createCache(redisUrl, log = console) {
  // A parked cache wakes on the first connection, so allow a few seconds to
  // connect, and fail commands fast instead of queueing them while offline.
  const client = createClient({
    url: redisUrl,
    disableOfflineQueue: true,
    socket: { connectTimeout: 5_000, reconnectStrategy: (retries) => Math.min(retries * 200, 2_000) },
  });
  client.on("error", (err) => log.warn?.(JSON.stringify({ msg: "redis error", error: String(err) })));
  client.connect().catch(() => {}); // reconnectStrategy keeps trying
  return {
    client,
    get: (key) => client.get(key),
    set: (key, value, ttl) => client.set(key, value, { EX: ttl }),
    del: (key) => client.del(key),
    async incrWithExpiry(key, ttl) {
      const [count] = await client.multi().incr(key).expire(key, ttl, "NX").exec();
      return Number(count);
    },
  };
}
