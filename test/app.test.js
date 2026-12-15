import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../app.js";
import { connectionString } from "../deps.js";

function fakes({ cacheDown = false } = {}) {
  const rows = new Map([[1, { id: 1, name: "Espresso", price_cents: 300 }]]);
  const kv = new Map();
  const counts = { db: 0 };
  const fail = async () => {
    throw new Error("ECONNREFUSED");
  };
  const store = {
    listProducts: async () => [...rows.values()],
    getProduct: async (id) => {
      counts.db++;
      return rows.get(id) ?? null;
    },
    upsertProduct: async (id, name, price_cents) => {
      const row = { id, name, price_cents };
      rows.set(id, row);
      return row;
    },
  };
  const cache = cacheDown
    ? { get: fail, set: fail, del: fail, incrWithExpiry: fail }
    : {
        get: async (k) => kv.get(k) ?? null,
        set: async (k, v) => void kv.set(k, v),
        del: async (k) => void kv.delete(k),
        incrWithExpiry: async (k) => {
          const n = (kv.get(k) ?? 0) + 1;
          kv.set(k, n);
          return n;
        },
      };
  return { store, cache, counts };
}

async function serve(deps, rateLimit) {
  const app = createApp({ ...deps, rateLimit, log: {} });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => server.close() };
}

test("second read is served from the cache", async () => {
  const deps = fakes();
  const { base, close } = await serve(deps);
  try {
    const a = await fetch(`${base}/api/products/1`);
    assert.equal(a.headers.get("x-cache"), "miss");
    const b = await fetch(`${base}/api/products/1`);
    assert.equal(b.headers.get("x-cache"), "hit");
    assert.deepEqual(await b.json(), { id: 1, name: "Espresso", price_cents: 300 });
    assert.equal(deps.counts.db, 1);
  } finally {
    close();
  }
});

test("a write invalidates the cached copy", async () => {
  const deps = fakes();
  const { base, close } = await serve(deps);
  try {
    await fetch(`${base}/api/products/1`);
    const put = await fetch(`${base}/api/products/1`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Doppio", price_cents: 350 }),
    });
    assert.equal(put.status, 200);
    const after = await fetch(`${base}/api/products/1`);
    assert.equal(after.headers.get("x-cache"), "miss");
    assert.equal((await after.json()).name, "Doppio");
  } finally {
    close();
  }
});

test("requests over the limit get 429", async () => {
  const { base, close } = await serve(fakes(), { limit: 2, windowSeconds: 60 });
  try {
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await fetch(`${base}/api/products`)).status);
    assert.deepEqual(codes, [200, 200, 429]);
  } finally {
    close();
  }
});

test("the API keeps answering from PostgreSQL when Redis is down", async () => {
  const deps = fakes({ cacheDown: true });
  const { base, close } = await serve(deps);
  try {
    const res = await fetch(`${base}/api/products/1`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-cache"), "miss");
  } finally {
    close();
  }
});

test("bad input is refused", async () => {
  const { base, close } = await serve(fakes());
  try {
    assert.equal((await fetch(`${base}/api/products/abc`)).status, 400);
    assert.equal((await fetch(`${base}/api/products/99`)).status, 404);
    const put = await fetch(`${base}/api/products/2`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "", price_cents: -1 }),
    });
    assert.equal(put.status, 400);
  } finally {
    close();
  }
});

test("sslmode=require becomes verify-full", () => {
  assert.equal(connectionString("postgres://u:p@h/db?sslmode=require"), "postgres://u:p@h/db?sslmode=verify-full");
  assert.equal(connectionString("postgres://u:p@h/db?a=1&sslmode=require&b=2"), "postgres://u:p@h/db?a=1&sslmode=verify-full&b=2");
  assert.equal(connectionString("postgres://u:p@localhost/db"), "postgres://u:p@localhost/db");
});
