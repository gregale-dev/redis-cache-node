// HTTP routes. Every dependency comes in through createApp, so the tests can
// run the routes against in-memory fakes with no Redis and no PostgreSQL.
import express from "express";

export const CACHE_TTL_SECONDS = 60;

export function createApp({ store, cache, rateLimit = { limit: 60, windowSeconds: 60 }, log = console }) {
  const app = express();
  app.use(express.json({ limit: "16kb" }));
  app.disable("x-powered-by");

  app.get("/healthz", (_req, res) => res.json({ ok: true }));

  // Fixed-window rate limit per client IP: one INCR per request, and the key
  // expires with its window. When the cache is down, requests go through.
  app.use("/api", async (req, res, next) => {
    const window = Math.floor(Date.now() / 1000 / rateLimit.windowSeconds);
    const key = `ratelimit:${clientIp(req)}:${window}`;
    let count;
    try {
      count = await cache.incrWithExpiry(key, rateLimit.windowSeconds);
    } catch (err) {
      log.warn?.(JSON.stringify({ msg: "rate limit skipped, cache unavailable", error: String(err) }));
      return next();
    }
    res.set("RateLimit-Limit", String(rateLimit.limit));
    res.set("RateLimit-Remaining", String(Math.max(0, rateLimit.limit - count)));
    if (count > rateLimit.limit) {
      res.set("Retry-After", String(rateLimit.windowSeconds));
      return res.status(429).json({ error: "rate_limited" });
    }
    next();
  });

  app.get("/api/products", async (_req, res, next) => {
    try {
      res.json(await store.listProducts());
    } catch (err) {
      next(err);
    }
  });

  // Cache-aside: read Redis first, fall back to PostgreSQL on a miss and keep
  // the row for CACHE_TTL_SECONDS. X-Cache says which one answered.
  app.get("/api/products/:id", async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "invalid_id" });
    const key = `product:${id}`;
    try {
      let cached = null;
      try {
        cached = await cache.get(key);
      } catch (err) {
        log.warn?.(JSON.stringify({ msg: "cache read failed", error: String(err) }));
      }
      if (cached) {
        res.set("X-Cache", "hit");
        return res.json(JSON.parse(cached));
      }
      const product = await store.getProduct(id);
      if (!product) return res.status(404).json({ error: "not_found" });
      try {
        await cache.set(key, JSON.stringify(product), CACHE_TTL_SECONDS);
      } catch (err) {
        log.warn?.(JSON.stringify({ msg: "cache write failed", error: String(err) }));
      }
      res.set("X-Cache", "miss");
      res.json(product);
    } catch (err) {
      next(err);
    }
  });

  // Writes go to PostgreSQL first, then delete the cached copy, so the next
  // read loads the new row.
  app.put("/api/products/:id", async (req, res, next) => {
    const id = parseId(req.params.id);
    const { name, price_cents: priceCents } = req.body ?? {};
    if (!id) return res.status(400).json({ error: "invalid_id" });
    if (typeof name !== "string" || name.trim() === "" || name.length > 200 || !Number.isSafeInteger(priceCents) || priceCents < 0) {
      return res.status(400).json({ error: "expected {name: string, price_cents: integer >= 0}" });
    }
    try {
      const product = await store.upsertProduct(id, name.trim(), priceCents);
      try {
        await cache.del(`product:${id}`);
      } catch (err) {
        log.warn?.(JSON.stringify({ msg: "cache delete failed; stale for up to the TTL", error: String(err) }));
      }
      res.json(product);
    } catch (err) {
      next(err);
    }
  });

  app.use((err, _req, res, _next) => {
    log.error?.(JSON.stringify({ msg: "request failed", error: String(err) }));
    res.status(500).json({ error: "internal_error" });
  });

  return app;
}

function parseId(raw) {
  if (!/^[1-9][0-9]{0,14}$/.test(raw)) return null;
  return Number(raw);
}

// Gregale's edge sets X-Forwarded-For; its first entry is the client.
function clientIp(req) {
  const fwd = req.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0] : req.socket.remoteAddress ?? "unknown").trim();
}
