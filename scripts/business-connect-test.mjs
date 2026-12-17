/**
 * Business connection sweep, owner-only account link and per-panel isolation.
 * Telegram network calls are mocked; the Worker code and D1 run for real.
 */
import worker, { clearRuntimeCaches } from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "business-connect-password",
  PANEL_SECRET: "businessconnect123",
  SESSION_SECRET: "business-connect-session",
  TELEGRAM_BOT_TOKEN: "123456:MAIN_TOKEN_VALUE",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const TOKEN_A = `333333:${"C".repeat(30)}`;
const MAIN_SECRET = "mainsecret123";
const calls = [];
let adminCookie = "";
let portalCookie = "";
let portalCookie2 = "";
let failures = 0;
let updateId = 3000;

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const match = url.match(/\/bot([^/]+)\/([A-Za-z]+)$/);
  const token = match?.[1] || "";
  const method = match?.[2] || "";
  let body = {};
  try {
    body = init.body ? JSON.parse(init.body) : {};
  } catch {
    body = {};
  }
  calls.push({ token, method, body });
  let result = true;
  if (method === "getMe") {
    result = { id: 333333, is_bot: true, username: "tenant_bot_a" };
  }
  if (method === "getWebhookInfo") {
    result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  }
  if (method === "getBusinessConnection") {
    const id = String(body.business_connection_id || "");
    if (id.startsWith("bc-par-")) await new Promise((resolve) => setTimeout(resolve, 150));
    const uid = id === "bc-legacy-main" ? 777 : 5000;
    result = {
      id,
      user: { id: uid, is_bot: false, first_name: "Owner" },
      user_chat_id: uid,
      date: Math.floor(Date.now() / 1000),
      is_enabled: true,
      rights: { can_reply: true, can_read_messages: true },
    };
  }
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function call(path, { method = "GET", body, headers = {}, cookie = "" } = {}) {
  const init = { method, headers: { ...headers } };
  const jar =
    cookie ||
    (path.startsWith("/api/portal/") || path === "/api/portal/login" || path === "/api/portal/logout"
      ? portalCookie
      : adminCookie);
  if (jar) init.headers.cookie = jar;
  if (path.startsWith("/api/tg/") && !init.headers["x-telegram-bot-api-secret-token"]) {
    init.headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
  }
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return worker.fetch(new Request(`${base}${path}`, init), env);
}

async function json(path, options) {
  const response = await call(path, options);
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}

const messageUpdate = (chatId, text, name = "مشتری") => {
  updateId += 1;
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      from: { id: chatId, is_bot: false, first_name: name },
      chat: { id: chatId, type: "private" },
      date: Math.floor(Date.now() / 1000),
      text,
    },
  };
};

const lastSend = () => calls.filter((item) => item.method === "sendMessage").at(-1);

async function makeCustomer(username, telegramId) {
  const res = await json("/api/admin/customers", {
    method: "POST",
    body: {
      username,
      name: username,
      plan: "pro",
      status: "active",
      price: 490000,
      bot_limit: 1,
      password: "customer-pass-1",
      expires_at: "2030-01-01",
    },
  });
  await db.prepare("UPDATE customers SET telegram_chat_id = ? WHERE username = ?").bind(String(telegramId), username).run();
  return db.prepare("SELECT * FROM customers WHERE username = ?").bind(username).first();
}

async function portalLogin(username) {
  const res = await json("/api/portal/login", {
    method: "POST",
    body: { username, password: "customer-pass-1" },
  });
  return String(res.response.headers.get("set-cookie") || "").split(";")[0];
}

console.log("منشی — Business connect test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(adminCookie));

const shop1 = await makeCustomer("shop1", 777);
const shop2 = await makeCustomer("shop2", 888);
portalCookie = await portalLogin("shop1");
portalCookie2 = await portalLogin("shop2");
check("ورود مشتری‌ها برقرار است", Boolean(portalCookie) && Boolean(portalCookie2));

result = await json("/api/portal/bots", {
  method: "POST",
  body: { token: TOKEN_A, label: "A" },
});
const created = result.data?.bots?.[0] || {};
const botId = String(created.id || result.data?.id || "");
check("ربات مشتری ساخته شد", result.response.status === 200 && Boolean(botId), JSON.stringify(result.data));
check(
  "پنل لینک اتصال حساب تلگرام را برمی‌گرداند",
  /^https:\/\/t\.me\/tenant_bot_a\?start=connect_[A-Za-z0-9]+$/.test(String(created.telegramLink || "")),
  String(created.telegramLink)
);
const connectCode = String(created.telegramLink || "").split("start=connect_")[1] || "";
const hook = String((await db.prepare("SELECT hook_secret FROM bots WHERE id = ?").bind(botId).first())?.hook_secret || "");
const webhookPath = `/api/tg/${hook}`;
const now = Math.floor(Date.now() / 1000);

/* before any link, a Business connection is rejected (no auto owner binding) */
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: (updateId += 1),
    business_connection: {
      id: "bc-early",
      user: { id: 777, is_bot: false, first_name: "Owner" },
      user_chat_id: 777,
      date: now,
      is_enabled: true,
      rights: { can_reply: true },
    },
  },
});
check(
  "اتصال Business قبل از اتصال حساب در پنل رد می‌شود",
  !(await db.prepare("SELECT 1 AS x FROM business_connections WHERE id = 'bc-early'").first())
);

/* another person cannot use the link, even before the owner links */
await call(webhookPath, {
  method: "POST",
  body: messageUpdate(888, `/start connect_${connectCode}`),
});
let ownerRow = await db.prepare("SELECT owner_telegram_id, connect_code FROM bots WHERE id = ?").bind(botId).first();
check("حساب غیرصاحب با لینک اتصال رد می‌شود", Number(ownerRow?.owner_telegram_id) === 0, String(ownerRow?.owner_telegram_id));
check(
  "پیام رد شدن برای حساب غیرصاحب ارسال شد",
  String(lastSend()?.body?.text || "").includes("فقط برای حساب تلگرام صاحب پنل"),
  String(lastSend()?.body?.text || "").slice(0, 50)
);

/* the real owner (customer.telegram_chat_id) links successfully */
await call(webhookPath, {
  method: "POST",
  body: messageUpdate(777, `/start connect_${connectCode}`),
});
ownerRow = await db.prepare("SELECT owner_telegram_id, connect_code FROM bots WHERE id = ?").bind(botId).first();
check("فقط حساب واقعی صاحب پنل ربات را وصل کرد", Number(ownerRow?.owner_telegram_id) === 777, String(ownerRow?.owner_telegram_id));
check("کد لینک بعد از استفاده عوض شد", String(ownerRow?.connect_code || "") !== connectCode && String(ownerRow?.connect_code || "").length >= 6);
const linkReply = lastSend();
check(
  "پیام تأیید اتصال با توکن همان ربات ارسال شد",
  linkReply?.token === TOKEN_A && linkReply?.body?.chat_id === 777 && String(linkReply?.body?.text || "").includes("وصل شد"),
  JSON.stringify({ token: linkReply?.token?.slice(0, 6), text: String(linkReply?.body?.text || "").slice(0, 40) })
);

/* the new link works for the same owner and stays blocked for others */
result = await json("/api/portal/bots", { cookie: portalCookie });
const newLink = String((result.data?.bots || []).find((bot) => bot.id === botId)?.telegramLink || "");
const newCode = newLink.split("start=connect_")[1] || "";
check("لینک تازه در پنل نمایش داده می‌شود", newCode.length >= 6 && newCode !== connectCode, newCode);
await call(webhookPath, {
  method: "POST",
  body: messageUpdate(888, `/start connect_${newCode}`),
});
ownerRow = await db.prepare("SELECT owner_telegram_id FROM bots WHERE id = ?").bind(botId).first();
check("حساب دیگر با لینک تازه هم نمی‌تواند وصل شود", Number(ownerRow?.owner_telegram_id) === 777, String(ownerRow?.owner_telegram_id));

/* a foreign Business account cannot attach to a customer bot */
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: (updateId += 1),
    business_connection: {
      id: "bc-foreign",
      user: { id: 999, is_bot: false, first_name: "Other" },
      user_chat_id: 999,
      date: now,
      is_enabled: true,
      rights: { can_reply: true },
    },
  },
});
check(
  "اتصال Business حساب بیگانه ذخیره نشد",
  !(await db.prepare("SELECT 1 AS x FROM business_connections WHERE id = 'bc-foreign'").first())
);
check(
  "رد شدن اتصال بیگانه در گزارش ثبت شد",
  Boolean(await db.prepare("SELECT 1 AS x FROM audit WHERE action = 'business.rejected' ORDER BY id DESC LIMIT 1").first())
);

/* the owner's Business connection attaches to this bot and this customer */
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: (updateId += 1),
    business_connection: {
      id: "bc-owner-1",
      user: { id: 777, is_bot: false, first_name: "Owner" },
      user_chat_id: 777,
      date: now,
      is_enabled: true,
      rights: { can_reply: true, can_read_messages: true },
    },
  },
});
const ownerConn = await db
  .prepare("SELECT bot_id, customer_id, is_enabled FROM business_connections WHERE id = 'bc-owner-1'")
  .first();
check(
  "اتصال Business صاحب ربات به همان ربات و مشتری وصل شد",
  ownerConn?.bot_id === botId && Number(ownerConn?.customer_id) === Number(shop1.id) && Number(ownerConn?.is_enabled) === 1,
  JSON.stringify(ownerConn)
);

result = await json("/api/portal/bots", { cookie: portalCookie });
const listBot = (result.data?.bots || []).find((bot) => bot.id === botId);
check(
  "وضعیت اتصال Business در پنل مشتری دیده می‌شود",
  listBot?.businessConnected === true && String(listBot?.businessName || "").includes("Owner"),
  JSON.stringify({ connected: listBot?.businessConnected, name: listBot?.businessName })
);

/* existing Business chats on the main bot move to the owner's panel */
await db
  .prepare("INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES ('webhook_secret', ?, ?)")
  .bind(MAIN_SECRET, Date.now())
  .run();
await clearRuntimeCaches(env);
await db
  .prepare(
    "INSERT INTO business_connections(id, user_id, bot_id, customer_id, is_enabled, can_reply, rights_json, connected_at, updated_at) VALUES ('bc-legacy-main', 777, 'main', 0, 1, 1, '{}', ?, ?)"
  )
  .bind(now * 1000, now * 1000)
  .run();

const mainWebhook = `/api/tg/${MAIN_SECRET}`;
await call(mainWebhook, {
  method: "POST",
  body: {
    update_id: (updateId += 1),
    business_message: {
      message_id: 9001,
      business_connection_id: "bc-legacy-main",
      from: { id: 5555, is_bot: false, first_name: "Partner" },
      chat: { id: 5555, type: "private", first_name: "Partner" },
      date: now,
      text: "سلام بیزینس",
    },
  },
});
let legacy = await db.prepare("SELECT customer_id FROM business_connections WHERE id = 'bc-legacy-main'").first();

/* refresh sweep also links an old unowned connection to its real customer */
result = await json("/api/admin/business/refresh", { method: "POST", cookie: adminCookie });
legacy = await db.prepare("SELECT customer_id FROM business_connections WHERE id = 'bc-legacy-main'").first();
check(
  "اتصال قدیمی ربات اصلی به مشتری واقعی نسبت داده شد",
  Number(legacy?.customer_id) === Number(shop1.id),
  String(legacy?.customer_id)
);

result = await json("/api/portal/conversations", { cookie: portalCookie });
const conv1 = (result.data?.conversations || []).find((row) => Number(row.chatId) === 5555);
check("گفتگوی Business ربات اصلی در پنل صاحبش دیده می‌شود", Boolean(conv1?.business), JSON.stringify(result.data?.conversations || []).slice(0, 200));

result = await json("/api/portal/conversations/5555/messages?botId=main", { cookie: portalCookie });
check(
  "پیام‌های Business در پنل صاحبش نمایش داده می‌شود",
  result.response.status === 200 && (result.data?.messages || []).some((m) => m.text === "سلام بیزینس"),
  JSON.stringify(result.data?.error || (result.data?.messages || []).length)
);

const beforeReply = calls.length;
result = await json("/api/portal/conversations/5555/reply", {
  method: "POST",
  cookie: portalCookie,
  body: { text: "پاسخ از پنل" },
});
const replySend = calls.slice(beforeReply).filter((item) => item.method === "sendMessage").at(-1);
check(
  "پاسخ مشتری از پنل از طریق اتصال Business ربات اصلی ارسال شد",
  result.response.status === 200 &&
    replySend?.token === vars.TELEGRAM_BOT_TOKEN &&
    replySend?.body?.business_connection_id === "bc-legacy-main" &&
    replySend?.body?.chat_id === 5555 &&
    String(replySend?.body?.text || "").includes("پاسخ از پنل"),
  JSON.stringify({ status: result.response.status, send: replySend?.body })
);

result = await json("/api/portal/overview", { cookie: portalCookie });
check(
  "آمار پنل صاحب، پیام‌های Business او را هم می‌شمارد",
  Number(result.data?.stats?.messages || 0) >= 1 && (result.data?.recent || []).some((m) => m.text === "سلام بیزینس"),
  JSON.stringify(result.data?.stats)
);

/* another customer must not see or reply to this conversation */
result = await json("/api/portal/conversations", { cookie: portalCookie2 });
check(
  "مشتری دیگر گفتگوی Business این شخص را نمی‌بیند",
  !(result.data?.conversations || []).some((row) => Number(row.chatId) === 5555)
);
result = await json("/api/portal/conversations/5555/messages", { cookie: portalCookie2 });
check("مشتری دیگر به پیام‌های این گفتگو دسترسی ندارد", result.response.status === 404, String(result.response.status));
result = await json("/api/portal/conversations/5555/reply", {
  method: "POST",
  cookie: portalCookie2,
  body: { text: "نفوذ" },
});
check("مشتری دیگر نمی‌تواند به این گفتگو پاسخ دهد", result.response.status === 404, String(result.response.status));

/* the refresh sweep still checks all connections in parallel */
for (let i = 1; i <= 6; i += 1) {
  await db
    .prepare(
      "INSERT INTO business_connections(id, user_id, bot_id, is_enabled, can_reply, rights_json, connected_at, updated_at) VALUES (?, ?, 'main', 1, 1, '{}', ?, ?)"
    )
    .bind(`bc-par-${i}`, 5000 + i, now * 1000, now * 1000)
    .run();
}
const started = Date.now();
result = await json("/api/admin/business/refresh", { method: "POST", cookie: adminCookie });
const elapsed = Date.now() - started;
const checkedRows = await db
  .prepare("SELECT COUNT(*) AS c FROM business_connections WHERE id LIKE 'bc-par-%' AND last_checked_at > 0")
  .first();
check("بررسی اتصال‌ها موفق بود", result.response.status === 200 && result.data?.ok === true, JSON.stringify(result.data?.errors || []));
check("همهٔ اتصال‌ها بررسی شدند", Number(checkedRows?.c) === 6, String(checkedRows?.c));
// 6 x 150ms sequential would be at least 900ms; parallel stays well below that.
check(`بررسی اتصال‌ها موازی اجرا شد (${elapsed}ms)`, elapsed < 700, `${elapsed}ms`);

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های اتصال Business موفق"}`);
process.exit(failures ? 1 : 0);
