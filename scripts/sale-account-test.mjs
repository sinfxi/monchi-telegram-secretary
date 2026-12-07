/**
 * Regression test for the "purchased account" (sale:account) flow:
 * menu button → account view with credentials/panel + glass buttons,
 * resetcreds bumps session_epoch (COALESCE-safe) and issues a new password,
 * refresh button replies.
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
    new Request(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    env
  );
  let data = {};
  try { data = await response.json(); } catch { data = {}; }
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

let updateId = 2000;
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

console.log("منشی — sale:account regression test\n");

await call("/api/public/config");
await env.DB.prepare("UPDATE settings SET value = '555' WHERE key = 'admin_chat_id'").run();
await env.DB.prepare("UPDATE settings SET value = '6037-1234-5678-9012' WHERE key = 'billing_card'").run();
await env.DB.prepare("UPDATE settings SET value = 'saleshooktest123' WHERE key = 'webhook_secret'").run();

let result = await call("/api/auth/login", { method: "POST", body: { username: "1111", password: adminPassword } });
const adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];

// The settings above were written straight to D1; one panel save clears the
// isolate cache so the webhook below reads them.
await call("/api/admin/settings", {
  method: "PUT",
  body: { settings: { admin_chat_id: "555" } },
  cookie: adminCookie,
});

// Create a sale and approve it to produce a customer account.
sent.length = 0;
await telegram({ update_id: ++updateId, message: { message_id: ++updateId, from: { id: 900, is_bot: false, first_name: "سارا", username: "sara" }, chat: { id: 900, type: "private" }, date: Math.floor(Date.now() / 1000), text: "/start" } });
await telegram({ update_id: ++updateId, callback_query: { id: `cb${updateId}`, from: { id: 900, is_bot: false, first_name: "سارا" }, data: "sale:months:pro:1", message: { message_id: 5, chat: { id: 900, type: "private" } } } });
const saleRow = await env.DB.prepare("SELECT * FROM sales WHERE chat_id = 900 ORDER BY id DESC LIMIT 1").first();
await telegram({ update_id: ++updateId, message: { message_id: ++updateId, from: { id: 900, is_bot: false, first_name: "سارا", username: "sara" }, chat: { id: 900, type: "private" }, date: Math.floor(Date.now() / 1000), photo: [{ file_id: "small" }, { file_id: "big" }] } });
await telegram({ update_id: ++updateId, callback_query: { id: `cb${updateId}`, from: { id: 555, is_bot: false, first_name: "admin" }, data: `sale:ok:${saleRow.id}`, message: { message_id: 11, chat: { id: 555, type: "private" } } } });

const customer = await env.DB.prepare("SELECT * FROM customers WHERE telegram_chat_id = '900'").first();
check("customer created", Boolean(customer) && customer.status === "active", JSON.stringify(customer));

// 1) sale:account shows credentials + panel + glass buttons
sent.length = 0;
await telegram(callback(900, 900, "sale:account"));
const accountMsg = sent.find((m) => m.method === "sendMessage" && String(m.payload.chat_id) === "900");
check("sale:account sends a message", Boolean(accountMsg), JSON.stringify(sent.map((s) => s.method)));
check("sale:account shows username", Boolean(accountMsg && String(accountMsg.payload.text).includes("نام کاربری: " + customer.username)), JSON.stringify(accountMsg?.payload));
check("sale:account shows resetcreds button", Boolean(accountMsg && JSON.stringify(accountMsg.payload.reply_markup || {}).includes("sale:resetcreds")));
check("sale:account shows refresh button", Boolean(accountMsg && JSON.stringify(accountMsg.payload.reply_markup || {}).includes("sale:refresh")));

// 2) sale:resetcreds issues new password and bumps session_epoch (COALESCE-safe)
const beforeEpoch = Number(customer.session_epoch || 0);
sent.length = 0;
await telegram(callback(900, 900, "sale:resetcreds"));
const resetMsg = sent.find((m) => m.method === "sendMessage" && String(m.payload.chat_id) === "900" && String(m.payload.text).includes("اعتبارنامهٔ جدید"));
check("resetcreds sends new credentials", Boolean(resetMsg), JSON.stringify(sent.map((s) => s.payload?.text || s.method)));
const after = await env.DB.prepare("SELECT session_epoch, pass_hash FROM customers WHERE id = ?").bind(customer.id).first();
check("session_epoch is not null after reset", after.session_epoch !== null && after.session_epoch !== undefined, JSON.stringify(after));
check("session_epoch incremented", Number(after.session_epoch) === beforeEpoch + 1, `before=${beforeEpoch} after=${after.session_epoch}`);
check("pass_hash changed", after.pass_hash !== customer.pass_hash);

// 3) sale:refresh replies
sent.length = 0;
await telegram(callback(900, 900, "sale:refresh"));
const refreshMsg = sent.find((m) => m.method === "sendMessage" && String(m.payload.chat_id) === "900");
check("sale:refresh sends reply", Boolean(refreshMsg), JSON.stringify(sent.map((s) => s.method)));

// 5) non-active customer gets locked out of sale:account
await env.DB.prepare("UPDATE customers SET status = 'expired' WHERE id = ?").bind(customer.id).run();
sent.length = 0;
await telegram(callback(900, 900, "sale:account"));
const lockedMsg = sent.find((m) => m.method === "sendMessage" && String(m.payload.chat_id) === "900");
check("non-active customer sees lock message", Boolean(lockedMsg && String(lockedMsg.payload.text).includes("حساب فعالی ندارید")), JSON.stringify(lockedMsg?.payload));

globalThis.fetch = realFetch;
db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمه تست‌های sale:account موفق");
