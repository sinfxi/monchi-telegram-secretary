/**
 * Telegram Business integration test. It exercises the real Worker code while
 * mocking only the Telegram Bot API network boundary.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "business-test-password",
  PANEL_SECRET: "businesstest123",
  SESSION_SECRET: "business-test-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const calls = [];
let cookie = "";
let failures = 0;
let connection = {
  id: "bc-test-1",
  user: { id: 42, is_bot: false, first_name: "Owner", username: "owner" },
  user_chat_id: 4242,
  date: Math.floor(Date.now() / 1000),
  is_enabled: true,
  rights: { can_reply: true, can_read_messages: true },
};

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
  const method = url.split("/").pop();
  let body = {};
  try {
    body = init.body ? JSON.parse(init.body) : {};
  } catch {
    body = {};
  }
  calls.push({ method, body });
  let result = true;
  if (method === "getMe") result = { id: 999, is_bot: true, username: "real_test_bot" };
  if (method === "getWebhookInfo") {
    result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  }
  if (method === "getBusinessConnection") result = connection;
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function call(path, { method = "GET", body, headers = {}, useCookie = true } = {}) {
  const init = { method, headers: { ...headers } };
  // Telegram echoes setWebhook's secret_token in this header on every update.
  if (path.startsWith("/api/tg/") && !init.headers["x-telegram-bot-api-secret-token"]) {
    init.headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
  }
  if (useCookie && cookie) init.headers.cookie = cookie;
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

const sends = () => calls.filter((item) => item.method === "sendMessage");
const businessSends = () => sends().filter((item) => item.body.business_connection_id);

console.log("منشی — Telegram Business test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200 && cookie.includes("monchi_session"));

// Automation now requires a paid panel, so this owner account is a customer.
const seedNow = Date.now();
await env.DB.prepare(
  "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, expires_at, session_epoch, note, created_at, last_login) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, 0, '', ?, 0)"
)
  .bind("bizowner", "Owner", "x", "pro", 0, 5, seedNow + 30 * 86400_000, seedNow)
  .run();
await env.DB.prepare("UPDATE customers SET telegram_chat_id = '42', notify_telegram = 1 WHERE username = 'bizowner'")
  .run();

result = await json("/api/admin/bot/connect", { method: "POST" });
const setWebhook = calls.find((item) => item.method === "setWebhook");
check("اتصال ربات موفق است", result.response.status === 200 && result.data.simulated === false);
check(
  "وبهوک به‌روزرسانی‌های Business را می‌گیرد",
  Array.isArray(setWebhook?.body.allowed_updates) &&
    setWebhook.body.allowed_updates.includes("business_connection") &&
    setWebhook.body.allowed_updates.includes("business_message")
);
check("نام کاربری واقعی ربات ذخیره شده", result.data.username === "real_test_bot");

const webhookPath = String(result.data.webhookUrl || "").replace(base, "");
check("مسیر وبهوک امن است", /^\/api\/tg\/[a-f0-9]{48}$/.test(webhookPath));

/* connection */
result = await call(webhookPath, {
  method: "POST",
  body: { update_id: 900, business_connection: connection },
  useCookie: false,
});
check("آپدیت business_connection پذیرفته می‌شود", result.status === 200);

result = await json("/api/admin/business");
check(
  "اتصال Business در پنل دیده می‌شود",
  result.data.connections.length === 1 &&
    result.data.connections[0].name === "Owner" &&
    result.data.connections[0].canReply === true
);
check(
  "پیام تأیید اتصال برای صاحب حساب ارسال شده",
  sends().some((item) => item.body.chat_id === 4242 && !item.body.business_connection_id)
);

/* rule + incoming business message */
await json("/api/admin/rules", {
  method: "POST",
  body: {
    name: "قیمت",
    keywords: ["قیمت"],
    match_type: "contains",
    reply: "قیمت از ۲۵۰ هزار تومان شروع می‌شود.",
    enabled: true,
    priority: 1,
  },
});
await json("/api/admin/settings", {
  method: "PUT",
  body: {
    settings: {
      secretary_enabled: "1",
      work_hours: Array.from({ length: 7 }, () => ({ on: true, from: "00:00", to: "23:59" })),
    },
  },
});
const beforeReply = businessSends().length;
result = await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 901,
    business_message: {
      message_id: 11,
      business_connection_id: connection.id,
      from: { id: 777, is_bot: false, first_name: "Customer", username: "customer" },
      chat: { id: 777, type: "private", first_name: "Customer", username: "customer" },
      date: Math.floor(Date.now() / 1000),
      text: "قیمت چنده؟",
    },
  },
  useCookie: false,
});
check("پیام Business پذیرفته می‌شود", result.status === 200);
const autoSend = businessSends().at(-1);
check(
  "پاسخ با business_connection_id و از حساب صاحب ارسال می‌شود",
  businessSends().length === beforeReply + 1 &&
    autoSend?.body.business_connection_id === connection.id &&
    autoSend?.body.chat_id === 777 &&
    autoSend?.body.text.includes("۲۵۰")
);

result = await json("/api/admin/conversations/777/messages");
check("گفتگو از حساب Business علامت‌گذاری شده", result.data.contact.business === true);
check(
  "پاسخ خودکار در تاریخچه ذخیره شده",
  result.data.messages.some((message) => message.direction === "auto" && message.text.includes("۲۵۰"))
);

/* owner's own outgoing message must not trigger a reply */
const beforeOwner = businessSends().length;
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 902,
    business_message: {
      message_id: 12,
      business_connection_id: connection.id,
      from: { id: 42, is_bot: false, first_name: "Owner", username: "owner" },
      chat: { id: 777, type: "private", first_name: "Customer", username: "customer" },
      date: Math.floor(Date.now() / 1000),
      text: "خودم جواب می‌دهم",
    },
  },
  useCookie: false,
});
check("پیام خود صاحب حساب پاسخ خودکار نمی‌گیرد", businessSends().length === beforeOwner);

/* manual reply */
result = await json("/api/admin/conversations/777/reply", {
  method: "POST",
  body: { text: "پاسخ دستی از پنل" },
});
const manualSend = businessSends().at(-1);
check("پاسخ دستی پنل موفق است", result.response.status === 200 && result.data.status === "sent");
check(
  "پاسخ دستی هم از حساب Business ارسال می‌شود",
  manualSend?.body.business_connection_id === connection.id &&
    manualSend?.body.text === "پاسخ دستی از پنل"
);

/* revoke reply permission */
connection = { ...connection, rights: { can_reply: false, can_read_messages: true } };
await call(webhookPath, {
  method: "POST",
  body: { update_id: 903, business_connection: connection },
  useCookie: false,
});
const beforeDenied = businessSends().length;
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 904,
    business_message: {
      message_id: 13,
      business_connection_id: connection.id,
      from: { id: 777, is_bot: false, first_name: "Customer", username: "customer" },
      chat: { id: 777, type: "private", first_name: "Customer", username: "customer" },
      date: Math.floor(Date.now() / 1000),
      text: "قیمت؟",
    },
  },
  useCookie: false,
});
check("بدون مجوز پاسخ، پیام خودکار ارسال نمی‌شود", businessSends().length === beforeDenied);
result = await json("/api/admin/conversations/777/reply", {
  method: "POST",
  body: { text: "نباید ارسال شود" },
});
check("پاسخ دستی بدون مجوز با 409 رد می‌شود", result.response.status === 409);

/* restore + refresh */
connection = { ...connection, rights: { can_reply: true } };
result = await json("/api/admin/business/refresh", { method: "POST" });
check(
  "بررسی اتصال از تلگرام مجوز را تازه می‌کند",
  result.response.status === 200 && result.data.connections[0].canReply === true
);
check(
  "زمان و خطای بررسی برای هر اتصال برگردانده می‌شود",
  Number(result.data.connections[0].lastCheckedAt) > 0 &&
    result.data.connections[0].checkError === "" &&
    Number(result.data.checkedAt) > 0,
  JSON.stringify(result.data.connections[0])
);

result = await json("/api/admin/overview");
check("داشبورد اتصال Business را گزارش می‌کند", result.data.status.businessConnected === true);
check("وضعیت وبهوک واقعی خوانده می‌شود", result.data.status.webhookConfigured === true);
check(
  "وضعیت بررسی Business در داشبورد برمی‌گردد",
  Number(result.data.status.businessLastCheckedAt) > 0 &&
    result.data.status.businessCheckError === "",
  JSON.stringify(result.data.status)
);
check(
  "وبهوکی که آدرسش با کلید امن فعلی نمی‌خواند قدیمی تشخیص داده می‌شود",
  result.data.status.webhookStale === true &&
    result.data.status.webhookIssue === "url_mismatch"
);

connection = { ...connection, is_enabled: false };
await call(webhookPath, {
  method: "POST",
  body: { update_id: 905, business_connection: connection },
  useCookie: false,
});
result = await json("/api/admin/overview");
check("قطع اتصال Business در داشبورد دیده می‌شود", result.data.status.businessConnected === false);

result = await json("/api/admin/audit");
check(
  "اتصال و قطع اتصال در رویدادها ثبت شده",
  result.data.events.some((event) => event.action === "business.connected") &&
    result.data.events.some((event) => event.action === "business.disabled")
);

/* expired subscription must stop automation even with Business connected */
connection = { ...connection, is_enabled: true, rights: { can_reply: true } };
await call(webhookPath, {
  method: "POST",
  body: { update_id: 906, business_connection: connection },
  useCookie: false,
});
await env.DB.prepare("UPDATE customers SET expires_at = ? WHERE username = 'bizowner'")
  .bind(Date.now() - 1000)
  .run();
const beforeExpired = businessSends().length;
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 907,
    business_message: {
      message_id: 14,
      business_connection_id: connection.id,
      from: { id: 777, is_bot: false, first_name: "Customer", username: "customer" },
      chat: { id: 777, type: "private", first_name: "Customer", username: "customer" },
      date: Math.floor(Date.now() / 1000),
      text: "قیمت چنده؟",
    },
  },
  useCookie: false,
});
const expiredSend = businessSends().at(-1);
check(
  "اشتراک منقضی، پاسخ خودکار Business را متوقف می‌کند",
  businessSends().length === beforeExpired + 1 &&
    expiredSend?.body.text.includes("اشتراک") &&
    !expiredSend?.body.text.includes("۲۵۰"),
  JSON.stringify(expiredSend?.body?.text || "")
);
const expiredMessages = await json("/api/admin/conversations/777/messages");
const latestMessage = (expiredMessages.data?.messages || []).at(-1);
check(
  "آخرین پیام در حالت منقضی، پاسخ قاعده نیست",
  Boolean(latestMessage) && !String(latestMessage.text || "").includes("۲۵۰"),
  JSON.stringify(latestMessage?.text || "")
);

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های Business موفق"}`);
process.exit(failures ? 1 : 0);
