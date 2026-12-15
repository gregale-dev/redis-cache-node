# Redis cache and rate limiting in front of PostgreSQL (Node.js)

[![Deploy on Gregale](https://gregale.dev/deploy-badge.svg)](https://gregale.dev/deploy?repo=https://github.com/gregale-dev/redis-cache-node)

An Express 5 API that reads products from PostgreSQL through a Redis cache,
and limits each client to 60 API requests a minute. Both the cache and the
database are created on the first deploy.

- **Cache-aside reads:** `GET /api/products/:id` asks Redis first and falls
  back to PostgreSQL on a miss, then keeps the row for 60 seconds. The
  `X-Cache` header says `hit` or `miss`.
- **Invalidate on write:** `PUT /api/products/:id` writes PostgreSQL first,
  then deletes the cached copy, so the next read loads the new row.
- **Rate limiting:** one `INCR` per request on a key that expires with its
  one-minute window. Over the limit, the API answers `429` with
  `Retry-After`; every response carries `RateLimit-Limit` and
  `RateLimit-Remaining`.
- **Redis is optional at runtime:** if the cache is unreachable, reads go to
  PostgreSQL and the rate limit is skipped. The API never fails because the
  cache did.
- **Release migrations** with a migration-only database credential, as in
  the other Gregale starters.

The cache is [Valkey](https://valkey.io), the open-source fork of Redis, so
the standard [`redis`](https://www.npmjs.com/package/redis) client works
unchanged. It runs anywhere with Node.js 22, Redis and PostgreSQL. The
`gregale.yaml` deploys it to [Gregale](https://gregale.dev), where the app,
the cache and the database all scale to zero when idle.

## Routes

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/products` | All products (from PostgreSQL). |
| `GET` | `/api/products/:id` | One product, through the cache. |
| `PUT` | `/api/products/:id` | `{"name": "Ristretto", "price_cents": 320}`. Creates or updates, then invalidates. |
| `GET` | `/healthz` | Health check. Touches neither Redis nor PostgreSQL. |

## Run it locally

You need Node.js 22, Redis (or Valkey) and PostgreSQL:

```sh
docker run -d --name cache -p 6379:6379 valkey/valkey:8
docker run -d --name db -e POSTGRES_PASSWORD=dev -p 5432:5432 postgres:17
export REDIS_URL=redis://localhost:6379
export DATABASE_URL=postgresql://postgres:dev@localhost:5432/postgres

npm install
npm run migrate
npm start
```

`npm test` needs neither: the routes run against in-memory fakes.

## Deploy to Gregale

```sh
gregale deploy --name redis-cache-node
```

On the first deploy, `gregale.yaml`:

- creates a 64 MB cache, `redis-cache-node-cache`, and sets `REDIS_URL` on
  the app before it starts. The cache has no public address: only your own
  apps can reach it.
- creates a PostgreSQL 17 database and binds `DATABASE_URL` (rows only) and,
  for the release command alone, `MIGRATION_DATABASE_URL`.
- runs `node migrate.js` before each new version takes traffic.

Caches and managed PostgreSQL need the Hobby plan or higher. Cache names
share a namespace with your apps, so a cache can't have the same name as an
app. The guide [Redis-compatible caches](https://gregale.dev/docs/redis)
covers sizes, eviction and billing.

## Settings

| Variable | Default | |
|---|---|---|
| `RATE_LIMIT_PER_MINUTE` | `60` | API requests per client IP per minute. |

## What it costs to keep running

We deployed this code on Gregale on 2026-12-15:

- **Deploy:** under a minute, including the first migration.
- **Size:** 44 MB root filesystem.
- **The cache bills like an app while it runs:** a 64 MB cache runs in a
  136 MB VM. It parks after 15 minutes without traffic (set
  `idle_timeout` under `create:` to change that) and then costs only its
  snapshot storage.

## Things to know

- **Never keep data only in Redis.** The cache can be evicted, parked or
  replaced. PostgreSQL is the source of truth.
- **Every write must invalidate.** Code that updates `products` outside
  `PUT /api/products/:id` must also delete `product:<id>`, or readers see
  the old row for up to 60 seconds.
- **A fixed window allows short bursts** of up to twice the limit across a
  minute boundary. Use a sliding window or a token bucket if that matters.
- **Behind Gregale's edge**, the client's address is the first entry of
  `X-Forwarded-For`; the app keys the rate limit on it.

## Using a coding agent

`AGENTS.md` tells Codex, Cursor, Claude Code and other agents how to deploy
and check this app with the `gregale` CLI. To let an agent manage your
Gregale account through MCP, see
[Use Gregale from coding agents](https://gregale.dev/docs/agents).

## License

MIT
