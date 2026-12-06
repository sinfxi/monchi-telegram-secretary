/**
 * Customer receipt inbox: a photo is stored, sent to the owner with
 * approve/reject buttons, and the owner's decision reaches the customer
 * and the admin panel.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "sinafxi";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "receiptpanel",
    SESSION_SECRET: "receipt-session",
    TELEGRAM_BOT_TOKEN: "999999:receipt-test-token",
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
    return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "receipt_test_bot" } });
  }
  if (method === "getWebhookInfo") {
    return Response.json({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } });
  }
  sent.push({ method, payload });
  if (method === "copyMessage") return Response.json({ ok: true, result: { message_id: 21 } });
  return Response.json({ ok: true, result: { message_id: 20 } });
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

let updateId = 3000;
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
function callback(chatId, fromId, data, messageId = 21) {
  return {
    update_id: (updateId += 1),
    callback_query: {
      id: `cb${updateId}`,
      from: { id: fromId, is_bot: false, first_name: "مدیر" },
      data,
      message: { message_id: messageId, chat: { id: chatId, type: "private" } },
    },
  };
}

console.log("منشی — تست رسید مشتری\n");

await call("/api/public/config");
await env.DB.prepare("UPDATE settings SET value = '555' WHERE key = 'admin_chat_id'").run();
await env.DB.prepare("UPDATE settings SET value = 'receipthook123' WHERE key = 'webhook_secret'").run();

sent.length = 0;
await telegram(
  message(900, { id: 900, first_name: "سارا", username: "sara" }, { photo: [{ file_id: "small" }, { file_id: "big" }] })
);
const forwarded = sent.find((item) => item.method === "copyMessage");
check(
  "عکس رسید به گفتگوی مدیر فوروارد می‌شود",
  Boolean(forwarded && String(forwarded.payload.chat_id) === "555" && String(forwarded.payload.caption).includes("رسید")),
  JSON.stringify(forwarded?.payload || {})
);
check(
  "دکمهٔ تأیید/رد روی رسید گذاشته می‌شود",
  Boolean(forwarded && JSON.stringify(forwarded.payload.reply_markup).includes("receipt:ok:"))
);
const receiptRow = await env.DB.prepare("SELECT * FROM receipts ORDER BY id DESC LIMIT 1").first();
check(
  "رسید با وضعیت در انتظار در D1 ذخیره می‌شود",
  Boolean(receiptRow) && receiptRow.status === "pending" && receiptRow.file_id === "big",
  JSON.stringify(receiptRow)
);
check(
  "به مشتری کد پیگیری اطلاع داده می‌شود",
  sent.some((item) => item.method === "sendMessage" && String(item.payload.chat_id) === "900" && String(item.payload.text).includes("کد پیگیری"))
);

sent.length = 0;
await telegram(callback(555, 555, `receipt:ok:${receiptRow.id}`));
const approved = await env.DB.prepare("SELECT status FROM receipts WHERE id = ?").bind(receiptRow.id).first();
check("تأیید مدیر وضعیت رسید را عوض می‌کند", approved.status === "approved");
check(
  "نتیجهٔ تأیید به مشتری ارسال می‌شود",
  sent.some((item) => item.method === "sendMessage" && String(item.payload.chat_id) === "900" && String(item.payload.text).includes("تأیید شد"))
);

const login = await call("/api/auth/login", {
  method: "POST",
  body: { username: "1111", password: adminPassword },
});
const cookie = String(login.response.headers.get("set-cookie") || "").split(";")[0];
const list = await call("/api/admin/receipts", { cookie });
check(
  "رسید تأییدشده در پنل ادمین دیده می‌شود",
  Boolean(list.data.receipts?.some((item) => Number(item.id) === Number(receiptRow.id) && item.status === "approved")),
  JSON.stringify(list.data)
);

globalThis.fetch = realFetch;
db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمهٔ تست‌های رسید مشتری موفق");
