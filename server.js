import { createApp } from "./app.js";
import { createCache, createStore } from "./deps.js";

const log = {
  info: (m) => console.log(m),
  warn: (m) => console.warn(m),
  error: (m) => console.error(m),
};

for (const name of ["DATABASE_URL", "REDIS_URL"]) {
  if (!process.env[name]) {
    console.error(`${name} is not set`);
    process.exit(1);
  }
}

const store = createStore(process.env.DATABASE_URL);
const cache = await createCache(process.env.REDIS_URL, log);
const app = createApp({
  store,
  cache,
  rateLimit: {
    limit: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 60),
    windowSeconds: 60,
  },
  log,
});

const port = Number(process.env.PORT ?? 8080);
const server = app.listen(port, "0.0.0.0", () => log.info(JSON.stringify({ msg: "listening", port })));

process.on("SIGTERM", () => {
  server.close(async () => {
    await Promise.allSettled([store.pool.end(), cache.client.quit()]);
    process.exit(0);
  });
});
