/**
 * In-bot sales flow: /start menu → plan → receipt → owner approval →
 * customer account created and credentials delivered in Telegram.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "sinafxi";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "salespanel",
    SESSION_SECRET: "sales-session",
    TELEGRAM_BOT_TOKEN: "999999:sales-test-token",
  },
});

const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = raw.split("/").pop();
  const payload = init?.body ? JSON.parse(init.body) : {};
  if (method === "getMe") {
    return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "monchi_sales_bot" } });
  }
  if (method === "getWebhookInfo") {
    return Response.json({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } });
  }
  sent.push({ method, payload });
  if (method === "copyMessage") return Response.json({ ok: true, result: { message_id: 11 } });
  return Response.json({ ok: true, result: { message_id: 10 } });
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

async function telegram(payload) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'webhook_secret'").first();
  await worker.fetch(
    new Request(`${base}/api/tg/${row.value}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": row.value },
      body: JSON.stringify(payload),
    }),
    env
  );
}

let updateId = 1000;
function message(chatId, from, extra = {}) {
  return {
    update_id: (updateId += 1),
    message: {
      message_id: (updateId += 1),
      from: { id: from.id, is_bot: false, first_name: from.first_name || "کاربر", username: from.username },
      chat: { id: chatId, type: "private" },
      date: Math.floor(Date.now() / 1000),
      ...extra,
    },
  };
}
function callback(chatId, fromId, data, messageId = 5) {
  return {
    update_id: (updateId += 1),
    callback_query: {
      id: `cb${updateId}`,
      from: { id: fromId, is_bot: false, first_name: "کاربر" },
      data,
      message: { message_id: messageId, chat: { id: chatId, type: "private" } },
    },
  };
}

console.log("منشی — in-bot sales test\n");

await call("/api/public/config");
await env.DB.prepare("UPDATE settings SET value = '555' WHERE key = 'admin_chat_id'").run();
await env.DB.prepare("UPDATE settings SET value = '6037-1234-5678-9012' WHERE key = 'billing_card'").run();
await env.DB.prepare("UPDATE settings SET value = 'saleshooktest123' WHERE key = 'webhook_secret'").run();

let result = await call("/api/auth/login", {
  method: "POST",
  body: { username: "1111", password: adminPassword },
});
const adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر با نام کاربری 1111 و رمز sinafxi", result.response.status === 200 && Boolean(adminCookie), JSON.stringify(result.data));

// The settings above were written straight to D1; one panel save clears the
// isolate cache so the webhook below reads them.
await call("/api/admin/settings", {
  method: "PUT",
  body: { settings: { admin_chat_id: "555" } },
  cookie: adminCookie,
});

sent.length = 0;
await telegram(message(900, { id: 900, first_name: "سارا", username: "sara" }, { text: "/start" }));
const menu = sent.find((item) => item.method === "sendMessage" && item.payload.chat_id === 900);
check(
  "‏/start منوی خرید اشتراک را نشان می‌دهد",
  Boolean(menu && JSON.stringify(menu.payload.reply_markup || {}).includes("sale:plans")),
  JSON.stringify(menu?.payload || {})
);

sent.length = 0;
await telegram(callback(900, 900, "sale:months:pro:1"));
const saleRow = await env.DB.prepare("SELECT * FROM sales WHERE chat_id = 900 ORDER BY id DESC LIMIT 1").first();
check(
  "انتخاب پلن یک سفارش در انتظار رسید می‌سازد",
  Boolean(saleRow) && saleRow.status === "awaiting_receipt" && Number(saleRow.amount) === 490000,
  JSON.stringify(saleRow)
);

sent.length = 0;
await telegram(
  message(900, { id: 900, first_name: "سارا", username: "sara" }, { photo: [{ file_id: "small" }, { file_id: "big" }] })
);
const forwarded = sent.find((item) => item.method === "copyMessage");
check(
  "رسید به گفتگوی مدیر فوروارد می‌شود",
  Boolean(forwarded && String(forwarded.payload.chat_id) === "555" && forwarded.payload.caption.includes("درخواست اشتراک")),
  JSON.stringify(forwarded?.payload || {})
);
check(
  "دکمهٔ تأیید/رد روی رسید گذاشته می‌شود",
  Boolean(forwarded && JSON.stringify(forwarded.payload.reply_markup).includes(`sale:ok:${saleRow.id}`))
);
const afterReceipt = await env.DB.prepare("SELECT status FROM sales WHERE id = ?").bind(saleRow.id).first();
check("وضعیت سفارش به «در انتظار تأیید» می‌رود", afterReceipt.status === "review");

sent.length = 0;
await telegram(callback(555, 555, `sale:ok:${saleRow.id}`, 11));
const customer = await env.DB.prepare("SELECT * FROM customers WHERE telegram_chat_id = '900'").first();
check(
  "تأیید مدیر حساب مشتری را می‌سازد",
  Boolean(customer) && customer.plan === "pro" && customer.status === "active" && Number(customer.expires_at) > Date.now(),
  JSON.stringify(customer)
);
const approvalMessage = sent.find(
  (item) => item.method === "sendMessage" && String(item.payload.chat_id) === "900" && String(item.payload.text).includes("نام کاربری")
);
check("مشخصات ورود و پنل برای مشتری ارسال می‌شود", Boolean(approvalMessage), JSON.stringify(sent.map((s) => s.payload?.text || s.method)));
const credentials = String(approvalMessage?.payload?.text || "").match(/نام کاربری: <code>([^<]+)<\/code>\n🔑 رمز موقت: <code>([^<]+)<\/code>/);
check("پیام تأیید شامل نام کاربری و رمز موقت است", Boolean(credentials));

if (credentials) {
  result = await call("/api/portal/login", {
    method: "POST",
    body: { username: credentials[1], password: credentials[2] },
  });
  check("مشتری با رمز ارسال‌شده وارد پنل می‌شود", result.response.status === 200, JSON.stringify(result.data));
}

const saleAfter = await env.DB.prepare("SELECT status FROM sales WHERE id = ?").bind(saleRow.id).first();
check("سفارش تأییدشده ثبت می‌شود", saleAfter.status === "approved");

globalThis.fetch = realFetch;
db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمه تست‌های فروش درون‌رباتی موفق");
