/**
 * Customer portal test: owner creates a customer, the customer adds a bot,
 * sees only its own conversations, replies with its own token, and loses the
 * session when the owner suspends the account.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "portal-admin-password";
const customerPassword = "customer-pass-123";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "portalpanel",
    SESSION_SECRET: "portal-session",
    TELEGRAM_BOT_TOKEN: "",
  },
});

const webhooks = new Map();
const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const [, token, method] = raw.match(/\/bot([^/]+)\/([A-Za-z]+)$/) || [];
  const payload = init?.body ? JSON.parse(init.body) : {};
  if (method === "getMe") {
    const username = token === "111111:customer-token-aaaaaaaaaaaaaaaa" ? "customer_bot" : "other_bot";
    return Response.json({ ok: true, result: { id: 1, is_bot: true, username } });
  }
  if (method === "setWebhook") {
    webhooks.set(token, payload.url);
    return Response.json({ ok: true, result: true });
  }
  if (method === "getWebhookInfo") {
    return Response.json({
      ok: true,
      result: { url: webhooks.get(token) || "", pending_update_count: 0, last_error_message: "" },
    });
  }
  if (method === "sendMessage") {
    sent.push({ token, payload });
    return Response.json({ ok: true, result: { message_id: 1 } });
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
  return { response, data };
}

console.log("منشی — customer portal test\n");
let result = await call("/api/auth/login", {
  method: "POST",
  body: { username: "admin", password: adminPassword },
});
let adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(adminCookie));

result = await call("/api/admin/settings", {
  method: "PUT",
  cookie: adminCookie,
  body: { settings: { admin_chat_id: "123456789", main_bot_token: "999999:probe-token-value" } },
});
result = await call("/api/admin/settings", {
  method: "PUT",
  cookie: adminCookie,
  body: { settings: { main_bot_token: "" } },
});
check("پاک‌کردن توکن ذخیره‌شده از تنظیمات ذخیره می‌شود", result.response.status === 200, JSON.stringify(result.data));
result = await call("/api/admin/settings", { cookie: adminCookie });
check("توکن پاک‌شده دیگر پیکربندی‌شده نیست", result.data?.settings?.mainBotTokenConfigured === false, JSON.stringify(result.data?.settings || {}));

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: {
    username: "shop1",
    name: "فروشگاه یک",
    plan: "pro",
    status: "active",
    price: 490000,
    bot_limit: 1,
    password: customerPassword,
    expires_at: "2030-01-01",
  },
});
check("مدیر مشتری را می‌سازد", result.response.status === 200 && result.data.created === true, JSON.stringify(result.data));

result = await call("/api/admin/customers", { cookie: adminCookie });
check("مشتری در فهرست مدیر دیده می‌شود", (result.data.customers || []).some((item) => item.username === "shop1"));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "shop1", password: customerPassword },
});
let portalCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مشتری برقرار است", result.response.status === 200 && Boolean(portalCookie), JSON.stringify(result.data));

result = await call("/api/portal/session", { cookie: portalCookie });
check("نشست مشتری معتبر است", result.data.authenticated === true && result.data.customer.username === "shop1");

result = await call("/api/portal/bots", {
  method: "POST",
  cookie: portalCookie,
  body: { token: "111111:customer-token-aaaaaaaaaaaaaaaa", label: "ربات فروشگاه" },
});
const customerBot = (result.data.bots || [])[0];
check(
  "مشتری ربات خودش را با توکن خودش اضافه می‌کند",
  result.response.status === 200 && customerBot?.username === "customer_bot" && customerBot.webhookConfigured === true,
  JSON.stringify(result.data)
);

result = await call("/api/portal/bots", {
  method: "POST",
  cookie: portalCookie,
  body: { token: "222222:second-token-bbbbbbbbbbbbbbbbbb", label: "ربات دوم" },
});
check("سقف پلن رعایت می‌شود", result.response.status === 409);

/* A second bot owned by the owner must stay invisible to the customer. */
await env.DB.prepare(
  `INSERT INTO bots(id, label, token_enc, username, status, last_error, hook_secret, customer_id, created_at, updated_at)
   VALUES ('bowner', 'owner', 'sealed', 'owner_bot', 'online', '', 'ownerhook', 0, ?, ?)`
).bind(Date.now(), Date.now()).run();
await env.DB.prepare(
  `INSERT INTO contacts(chat_id, username, first_name, bot_id, msg_count, unread, first_seen, last_seen)
   VALUES (9001, 'owner_user', 'مالک', 'bowner', 1, 0, ?, ?)`
).bind(Date.now(), Date.now()).run();
await env.DB.prepare(
  `INSERT INTO messages(chat_id, direction, text, bot_id, created_at) VALUES (9001, 'in', 'پیام مالک', 'bowner', ?)`
).bind(Date.now()).run();
await env.DB.prepare(
  `INSERT INTO contacts(chat_id, username, first_name, bot_id, msg_count, unread, first_seen, last_seen)
   VALUES (9002, 'customer_user', 'مشتری', ?, 1, 1, ?, ?)`
).bind(customerBot.id, Date.now(), Date.now()).run();
await env.DB.prepare(
  `INSERT INTO messages(chat_id, direction, text, bot_id, created_at) VALUES (9002, 'in', 'سلام از مشتری', ?, ?)`
).bind(customerBot.id, Date.now()).run();

result = await call("/api/portal/overview", { cookie: portalCookie });
check(
  "آمار پورتال فقط ربات مشتری را می‌شمارد",
  result.data.stats?.contacts === 1 && result.data.stats?.messages === 1 && result.data.stats?.bots === 1,
  JSON.stringify(result.data.stats)
);

result = await call("/api/portal/conversations", { cookie: portalCookie });
const conversations = result.data.conversations || [];
check(
  "گفتگوهای ربات دیگر به مشتری نشان داده نمی‌شود",
  conversations.length === 1 && Number(conversations[0].chatId) === 9002,
  JSON.stringify(conversations)
);

result = await call("/api/portal/conversations/9001/messages?botId=bowner", { cookie: portalCookie });
check("دسترسی به گفتگوی ربات دیگر ۴۰۴ است", result.response.status === 404);

result = await call("/api/portal/conversations/9002/reply", {
  method: "POST",
  cookie: portalCookie,
  body: { text: "پاسخ از پنل مشتری" },
});
check("پاسخ مشتری با توکن ربات خودش ارسال می‌شود", result.response.status === 200 && sent.some((item) => item.token === "111111:customer-token-aaaaaaaaaaaaaaaa"));

result = await call("/api/portal/settings", {
  method: "PUT",
  cookie: portalCookie,
  body: {
    botId: customerBot.id,
    settings: { greeting_message: "سلام از فروشگاه یک", secretary_enabled: true },
  },
});
check("مشتری تنظیمات ربات خودش را ذخیره می‌کند", result.response.status === 200 && result.data.settings?.greeting_message === "سلام از فروشگاه یک", JSON.stringify(result.data));

result = await call(`/api/portal/settings?botId=${encodeURIComponent(customerBot.id)}`, { cookie: portalCookie });
check("تنظیمات ذخیره‌شده برای همان ربات برمی‌گردد", result.data.settings?.greeting_message === "سلام از فروشگاه یک");

/* The customer panel lists Saturday first but each row carries its JS day in
   `d`; the saved array must stay day-indexed so the values do not shift. */
result = await call("/api/portal/settings", {
  method: "PUT",
  cookie: portalCookie,
  body: {
    botId: customerBot.id,
    settings: {
      work_hours: [
        { d: 6, on: true, from: "10:00", to: "14:00" },
        { d: 0, on: true, from: "08:00", to: "16:00" },
        { d: 1, on: false, from: "09:00", to: "18:00" },
        { d: 2, on: true, from: "08:00", to: "16:00" },
        { d: 3, on: true, from: "08:00", to: "16:00" },
        { d: 4, on: false, from: "09:00", to: "18:00" },
        { d: 5, on: false, from: "09:00", to: "18:00" },
      ],
    },
  },
});
check("ساعات کاری مشتری ذخیره می‌شود", result.response.status === 200, JSON.stringify(result.data).slice(0, 160));
const savedHours = JSON.parse(result.data?.settings?.work_hours || "[]");
check(
  "روزهای ساعات کاری بعد از ذخیره جابه‌جا نمی‌شوند",
  savedHours[6]?.on === true &&
    savedHours[6]?.from === "10:00" &&
    savedHours[0]?.on === true &&
    savedHours[0]?.from === "08:00" &&
    savedHours[4]?.on === false,
  JSON.stringify(savedHours)
);

result = await call("/api/portal/rules", {
  method: "POST",
  cookie: portalCookie,
  body: {
    botId: customerBot.id,
    name: "قیمت",
    keywords: "قیمت",
    match_type: "contains",
    reply: "تعرفه ۲۵۰ هزار تومان",
    priority: 1,
    enabled: true,
  },
});
check("مشتری قاعدهٔ ربات خودش را می‌سازد", result.response.status === 200 && (result.data.rules || []).length === 1, JSON.stringify(result.data));

const hook = await env.DB.prepare("SELECT hook_secret FROM bots WHERE id = ?").bind(customerBot.id).first();
await worker.fetch(
  new Request(`${base}/api/tg/${hook.hook_secret}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": hook.hook_secret },
    body: JSON.stringify({
      update_id: 777,
      message: {
        message_id: 778,
        from: { id: 9002, is_bot: false, first_name: "مشتری" },
        chat: { id: 9002, type: "private" },
        date: Math.floor(Date.now() / 1000),
        text: "قیمت چنده؟",
      },
    }),
  }),
  env
);
check(
  "قاعدهٔ مشتری با توکن ربات خودش پاسخ می‌دهد",
  sent.some((item) => item.token === "111111:customer-token-aaaaaaaaaaaaaaaa" && String(item.payload.text).includes("۲۵۰"))
);

env.PRIMARY_ORIGIN = "https://primary.example";
result = await call("/api/portal/overview", { cookie: portalCookie });
check(
  "نسخهٔ پشتیبان وضعیت وبهوک را گمراه‌کننده نشان نمی‌دهد",
  result.data.bots?.[0]?.webhookRemote === true && result.data.bots?.[0]?.webhookConfigured === false
);
result = await call(`/api/portal/bots/${customerBot.id}/connect`, { method: "POST", cookie: portalCookie });
check("اتصال ربات روی نسخهٔ پشتیبان مسدود است", result.response.status === 409);
env.PRIMARY_ORIGIN = "";

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: { id: 1, username: "shop1", status: "suspended", plan: "pro", password: "" },
});
check("مدیر مشتری را غیرفعال می‌کند", result.response.status === 200);

result = await call("/api/portal/session", { cookie: portalCookie });
check("نشست مشتری غیرفعال بلافاصله باطل می‌شود", result.data.authenticated === false);

result = await call("/api/admin/customers/1", { method: "DELETE", cookie: adminCookie });
const remainingContacts = await env.DB.prepare("SELECT COUNT(*) AS c FROM contacts WHERE bot_id = ?")
  .bind(customerBot.id)
  .first();
const remainingBots = await env.DB.prepare("SELECT COUNT(*) AS c FROM bots WHERE customer_id = 1").first();
check("حذف مشتری ربات و داده‌های وابسته را پاک می‌کند", result.response.status === 200 && Number(remainingContacts.c) === 0 && Number(remainingBots.c) === 0);

globalThis.fetch = realFetch;
db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمه تست‌های پنل مشتری موفق");
