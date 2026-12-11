/**
 * Load simulation: many visitors at the same time.
 *
 * It drives the real Worker (bot.js) in one process against a local SQLite
 * stand-in for D1, with a fixed number of in-flight requests. Each scenario
 * reports throughput, latency percentiles, error count and how many database
 * queries the page needed.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const VARS = {
  ADMIN_PASSWORD: "load-admin-password",
  PANEL_SECRET: "loadpanel",
  SESSION_SECRET: "load-session",
  TOKEN_KEY: "load-token-key",
  TELEGRAM_BOT_TOKEN: "",
};
const BASE = "http://localhost";
const CONCURRENCY = 200;

const { env, db } = createEnv({ dbPath: ":memory:", vars: VARS });

/* A database with a realistic amount of rows, so a query is not free. */
async function seed() {
  const now = Date.now();
  const stmts = [];
  for (let i = 0; i < 300; i += 1) {
    stmts.push(
      env.DB.prepare(
        "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(`shop${i}`, `فروشگاه ${i}`, "pbkdf2$probe", "pro", "active", 490000, 2, "", now, now + 86400000)
    );
  }
  for (let i = 0; i < 2000; i += 1) {
    stmts.push(
      env.DB.prepare("INSERT INTO contacts(chat_id, bot_id, first_seen, last_seen, unread) VALUES (?, ?, ?, ?, ?)").bind(
        500000 + i,
        "main",
        now,
        now - i * 1000,
        i % 3
      )
    );
  }
  for (let i = 0; i < 20000; i += 1) {
    stmts.push(
      env.DB.prepare("INSERT INTO messages(chat_id, direction, text, bot_id, created_at) VALUES (?, ?, ?, ?, ?)").bind(
        500000 + (i % 2000),
        i % 2 ? "out" : "in",
        `پیام آزمایشی شمارهٔ ${i} دربارهٔ قیمت و پشتیبانی`,
        "main",
        now - i * 1000
      )
    );
  }
  for (let i = 0; i < 5000; i += 1) {
    stmts.push(
      env.DB.prepare("INSERT INTO audit(action, detail, ip, created_at) VALUES (?, ?, ?, ?)").bind(
        "test.event",
        `رویداد ${i}`,
        "127.0.0.1",
        now - i * 1000
      )
    );
  }
  await env.DB.batch(stmts);
}


/* Count the D1 round-trips of a scenario. */
let queries = 0;
const realDb = env.DB;
env.DB = new Proxy(realDb, {
  get(target, prop) {
    const value = Reflect.get(target, prop);
    if (typeof value !== "function") return value;
    if (prop === "prepare") {
      return (...args) => {
        queries += 1;
        return value.apply(target, args);
      };
    }
    return value.bind(target);
  },
});

const login = await worker.fetch(
  new Request(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: VARS.ADMIN_PASSWORD }),
  }),
  env
);
const cookie = String(login.headers.get("set-cookie") || "").split(";")[0];

/* The login above builds the schema, so the seed can run after it. */
await seed();

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function runScenario({ name, makeRequest, total, concurrency = CONCURRENCY }) {
  queries = 0;
  const latencies = [];
  const statuses = new Map();
  let errors = 0;
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = next++;
        if (index >= total) break;
        const t0 = performance.now();
        try {
          const response = await worker.fetch(makeRequest(index), env, {});
          statuses.set(response.status, (statuses.get(response.status) || 0) + 1);
          if (!response.ok) errors += 1;
          await response.arrayBuffer();
        } catch {
          errors += 1;
        }
        latencies.push(performance.now() - t0);
      }
    })
  );
  const wall = performance.now() - started;
  latencies.sort((a, b) => a - b);
  const queryTotal = queries;
  return {
    name,
    total,
    concurrency,
    seconds: wall / 1000,
    rps: total / (wall / 1000),
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99),
    max: latencies[latencies.length - 1] || 0,
    errors,
    statuses: Object.fromEntries(statuses),
    queriesPerRequest: queryTotal / total,
  };
}

const get = (path, extraHeaders = {}) => () =>
  new Request(`${BASE}${path}`, { headers: { ...extraHeaders } });

const scenarios = [
  { name: "صفحهٔ اصلی", path: "/", total: 20000 },
  { name: "API عمومی config (کش)", path: "/api/public/config", total: 20000 },
  { name: "API عمومی plans (کش)", path: "/api/public/plans", total: 20000 },
  { name: "healthz (یک کوئری دیتابیس)", path: "/healthz", total: 20000 },
  { name: "پنل مدیر: overview", path: "/api/admin/overview", total: 2000, cookie: true },
  { name: "پنل مدیر: مخاطبین", path: "/api/admin/contacts", total: 2000, cookie: true },
  { name: "پنل مدیر: گفتگوها", path: "/api/admin/conversations", total: 2000, cookie: true },
];

const only = String(process.env.ONLY || "").trim();
const picked = only
  ? scenarios.filter((item) => item.name.includes(only) || item.path.includes(only))
  : scenarios;

const results = [];
for (const scenario of picked) {
  const path = scenario.path;
  const result = await runScenario({
    name: scenario.name,
    total: scenario.total,
    makeRequest: get(path, scenario.cookie ? { cookie } : {}),
  });
  results.push(result);
  console.log(
    `${result.name}: ${Math.round(result.rps)} درخواست/ثانیه · p50 ${result.p50.toFixed(1)}ms · p99 ${result.p99.toFixed(1)}ms · ${result.queriesPerRequest.toFixed(1)} کوئری/درخواست · خطا ${result.errors}`
  );
}

const mixed = only ? null : await runScenario({
  name: "کاربر ترکیبی (سه درخواست صفحهٔ اول)",
  total: 20000,
  makeRequest: (index) => {
    const pick = index % 3;
    const path = pick === 0 ? "/" : pick === 1 ? "/api/public/config" : "/healthz";
    return new Request(`${BASE}${path}`);
  },
});
if (mixed) results.push(mixed);

console.log(JSON.stringify(results, null, 2));
db.close();
