/**
 * Bot removal test:
 * - the customer deletes one of its bots from the panel,
 * - the bot row, its contacts, its messages and its business connections
 *   with the same bot_id are deleted,
 * - rows that belong to another bot stay untouched.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "delete-admin-password";
const customerPassword = "delete-customer-123";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "deletepanel",
    SESSION_SECRET: "delete-session",
    TELEGRAM_BOT_TOKEN: "",
  },
});

const deletedWebhooks = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const [, token, method] = raw.match(/\/bot([^/]+)\/([A-Za-z]+)$/) || [];
  if (method === "getMe") {
    const username = String(token).startsWith("111111:") ? "delete_bot" : "keep_bot";
    return Response.json({ ok: true, result: { id: 1, is_bot: true, username } });
  }
  if (method === "setWebhook") return Response.json({ ok: true, result: true });
  if (method === "deleteWebhook") {
    deletedWebhooks.push(token);
    return Response.json({ ok: true, result: true });
  }
  if (method === "getWebhookInfo") {
    return Response.json({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } });
  }
  return Response.json({ ok: true, result: true });
};

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function call(path, { method = "GET", body, cookie = "" } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await worker.fetch(
    new Request(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env
  );
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  return { response, data, cookie: String(response.headers.get("set-cookie") || "").split(";")[0] };
}

async function countOf(table, botId) {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE bot_id = ?`).bind(botId).first();
  return Number(row?.n || 0);
}

console.log("منشی — bot removal test\n");

let result = await call("/api/auth/login", {
  method: "POST",
  body: { username: "admin", password: adminPassword },
});
const adminCookie = result.cookie;
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(adminCookie), String(result.response.status));

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: {
    username: "deleteshop",
    name: "فروشگاه حذف",
    plan: "pro",
    status: "active",
    price: 490000,
    bot_limit: 2,
    password: customerPassword,
    expires_at: "2030-01-01",
  },
});
check("مشتری ساخته می‌شود", result.response.status === 200 && result.data.created === true, JSON.stringify(result.data));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "deleteshop", password: customerPassword },
});
const portalCookie = result.cookie;
check("ورود مشتری برقرار است", result.response.status === 200 && Boolean(portalCookie), JSON.stringify(result.data));

const botToken = "111111:delete-test-token-aaaaaaaaaaaa";
result = await call("/api/portal/bots", {
  method: "POST",
  cookie: portalCookie,
  body: { token: botToken, label: "ربات حذفی" },
});
const bot = (result.data.bots || [])[0];
check("ربات مشتری ساخته می‌شود", result.response.status === 200 && Boolean(bot?.id), JSON.stringify(result.data).slice(0, 200));
const botId = String(bot?.id || "");
if (!botId) {
  console.error("بدون شناسه ربات ادامهٔ تست ممکن نیست");
  globalThis.fetch = realFetch;
  db.close();
  process.exit(1);
}

/* ربات دیگری که نباید با حذف ربات اول آسیب ببیند. */
await env.DB.prepare(
  `INSERT INTO bots(id, label, token_enc, username, status, last_error, hook_secret, customer_id, created_at, updated_at)
   VALUES ('otherbot', 'other', 'sealed', 'keep_bot', 'online', '', 'otherhook', 0, ?, ?)`
)
  .bind(Date.now(), Date.now())
  .run();

const now = Date.now();
for (const [sql, binds] of [
  ["INSERT INTO contacts(chat_id, bot_id, first_seen, last_seen) VALUES (9101, ?, ?, ?)", [botId, now, now]],
  ["INSERT INTO contacts(chat_id, bot_id, first_seen, last_seen) VALUES (9102, ?, ?, ?)", [botId, now, now]],
  ["INSERT INTO messages(chat_id, direction, text, bot_id, created_at) VALUES (9101, 'in', 'سلام', ?, ?)", [botId, now]],
  ["INSERT INTO messages(chat_id, direction, text, bot_id, created_at) VALUES (9101, 'out', 'درود', ?, ?)", [botId, now]],
  ["INSERT INTO messages(chat_id, direction, text, bot_id, created_at) VALUES (9102, 'in', 'قیمت؟', ?, ?)", [botId, now]],
  [
    "INSERT INTO business_connections(id, user_id, bot_id, connected_at, updated_at) VALUES ('conn-del-1', 555, ?, ?, ?)",
    [botId, now, now],
  ],
  [
    "INSERT INTO business_connections(id, user_id, bot_id, connected_at, updated_at) VALUES ('conn-del-2', 556, ?, ?, ?)",
    [botId, now, now],
  ],
]) {
  await env.DB.prepare(sql).bind(...binds).run();
}

await env.DB.prepare("INSERT INTO contacts(chat_id, bot_id, first_seen, last_seen) VALUES (9201, 'otherbot', ?, ?)")
  .bind(now, now)
  .run();
await env.DB.prepare("INSERT INTO messages(chat_id, direction, text, bot_id, created_at) VALUES (9201, 'in', 'مانده', 'otherbot', ?)")
  .bind(now)
  .run();
await env.DB.prepare(
  "INSERT INTO business_connections(id, user_id, bot_id, connected_at, updated_at) VALUES ('conn-keep-1', 557, 'otherbot', ?, ?)"
)
  .bind(now, now)
  .run();

check("داده‌های آزمایشی ربات هدف ساخته شدند", (await countOf("contacts", botId)) === 2 && (await countOf("messages", botId)) === 3 && (await countOf("business_connections", botId)) === 2);

result = await call(`/api/portal/bots/${botId}`, { method: "DELETE", cookie: portalCookie });
check(
  "حذف ربات از پنل انجام می‌شود",
  result.response.status === 200 && (result.data.bots || []).length === 0,
  `${result.response.status} ${JSON.stringify(result.data).slice(0, 160)}`
);

check("وبهوک ربات حذف‌شده برداشته می‌شود", deletedWebhooks.includes(botToken), deletedWebhooks.join(","));

const leftBots = await env.DB.prepare("SELECT COUNT(*) AS n FROM bots WHERE id = ?").bind(botId).first();
check("ردیف ربات از جدول bots پاک شده است", Number(leftBots?.n || 0) === 0, String(leftBots?.n));

check("مخاطب‌های همان bot_id پاک شده‌اند", (await countOf("contacts", botId)) === 0, String(await countOf("contacts", botId)));
check("پیام‌های همان bot_id پاک شده‌اند", (await countOf("messages", botId)) === 0, String(await countOf("messages", botId)));
check(
  "اتصال‌های Business همان bot_id پاک شده‌اند",
  (await countOf("business_connections", botId)) === 0,
  String(await countOf("business_connections", botId))
);

check("مخاطب ربات دیگر سالم مانده است", (await countOf("contacts", "otherbot")) === 1, String(await countOf("contacts", "otherbot")));
check("پیام ربات دیگر سالم مانده است", (await countOf("messages", "otherbot")) === 1, String(await countOf("messages", "otherbot")));
check(
  "اتصال Business ربات دیگر سالم مانده است",
  (await countOf("business_connections", "otherbot")) === 1,
  String(await countOf("business_connections", "otherbot"))
);

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — bot removal");
process.exit(failures ? 1 : 0);
