/**
 * Customer receipt inbox: only receipt-like captions are stored, the owner
 * gets approve/reject buttons, and a missing admin never promises forwarding.
 * Also checks the sales bot keeps its plan prompt when no order exists.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "sinafxi",
  PANEL_SECRET: "receiptpanel",
  SESSION_SECRET: "receipt-session",
  TELEGRAM_BOT_TOKEN: "999999:receipt-test-token",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const calls = [];
let cookie = "";
let failures = 0;

const connection = {
  id: "bc-receipt-1",
  user: { id: 42, is_bot: false, first_name: "Owner", username: "owner" },
  user_chat_id: 4242,
  date: Math.floor(Date.now() / 1000),
  is_enabled: true,
  rights: { can_reply: true, can_read_messages: true },
};

const realFetch = globalThis.fetch;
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
  if (method === "getMe") result = { id: 999, is_bot: true, username: "receipt_test_bot" };
  if (method === "getWebhookInfo") result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  if (method === "getBusinessConnection") result = connection;
  if (method === "sendMessage") result = { message_id: calls.length };
  if (method === "copyMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function call(path, { method = "GET", body, useCookie = true } = {}) {
  const headers = {};
  if (path.startsWith("/api/tg/")) headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
  if (useCookie && cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  return worker.fetch(
    new Request(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env
  );
}

async function json(path, options) {
  const response = await call(path, options);
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  return { response, data };
}

const sendMessages = () => calls.filter((item) => item.method === "sendMessage");
const lastSendTo = (chatId) => sendMessages().filter((item) => Number(item.body.chat_id) === Number(chatId)).at(-1);

console.log("منشی — تست رسید مشتری\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(cookie));

result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data.webhookUrl || "").replace(base, "");
check("وبهوک ربات ثبت می‌شود", Boolean(webhookPath));

await call(webhookPath, {
  method: "POST",
  body: { update_id: 900, business_connection: connection },
  useCookie: false,
});

await json("/api/admin/settings", {
  method: "PUT",
  body: { settings: { admin_chat_id: "555" } },
});

const before = calls.length;
result = await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 901,
    business_message: {
      message_id: 31,
      business_connection_id: connection.id,
      from: { id: 777, is_bot: false, first_name: "Customer", username: "customer" },
      chat: { id: 777, type: "private", first_name: "Customer", username: "customer" },
      date: Math.floor(Date.now() / 1000),
      caption: "رسید واریز ۵۰۰ هزار تومان",
      photo: [{ file_id: "small" }, { file_id: "big" }],
    },
  },
  useCookie: false,
});
const forwarded = calls.slice(before).find((item) => item.method === "copyMessage");
check(
  "عکس با توضیح رسید به گفتگوی مدیر فوروارد می‌شود",
  Boolean(forwarded && String(forwarded.body.chat_id) === "555" && String(forwarded.body.caption).includes("رسید")),
  JSON.stringify(forwarded?.body || {})
);
check(
  "دکمهٔ تأیید/رد روی رسید گذاشته می‌شود",
  Boolean(forwarded && JSON.stringify(forwarded.body.reply_markup).includes("receipt:ok:"))
);
const receiptRow = await env.DB.prepare("SELECT * FROM receipts ORDER BY id DESC LIMIT 1").first();
check(
  "رسید با وضعیت در انتظار در D1 ذخیره می‌شود",
  Boolean(receiptRow) && receiptRow.status === "pending" && receiptRow.file_id === "big",
  JSON.stringify(receiptRow)
);
check(
  "به مشتری کد پیگیری اطلاع داده می‌شود",
  String(lastSendTo(777)?.body.text || "").includes("کد پیگیری")
);

const beforeApprove = calls.length;
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 902,
    callback_query: {
      id: "cb-receipt",
      from: { id: 555, is_bot: false, first_name: "مدیر" },
      data: `receipt:ok:${receiptRow.id}`,
      message: { message_id: 41, chat: { id: 555, type: "private" }, caption: "🧾 رسید" },
    },
  },
  useCookie: false,
});
const approved = await env.DB.prepare("SELECT status FROM receipts WHERE id = ?").bind(receiptRow.id).first();
check("تأیید مدیر وضعیت رسید را عوض می‌کند", approved.status === "approved");
const approvalNotice = calls
  .slice(beforeApprove)
  .find((item) => item.method === "sendMessage" && Number(item.body.chat_id) === 777);
check(
  "نتیجهٔ تأیید با اتصال Business به مشتری ارسال می‌شود",
  Boolean(approvalNotice && approvalNotice.body.business_connection_id === connection.id && String(approvalNotice.body.text).includes("تأیید شد"))
);

const list = await json("/api/admin/receipts");
check(
  "رسید تأییدشده در پنل ادمین دیده می‌شود",
  Boolean(list.data.receipts?.some((item) => Number(item.id) === Number(receiptRow.id) && item.status === "approved")),
  JSON.stringify(list.data)
);

/* A Business chat photo goes to the receipt inbox even without a caption. */
const beforeBusinessPhoto = await env.DB.prepare("SELECT COUNT(*) AS c FROM receipts").first();
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 903,
    business_message: {
      message_id: 32,
      business_connection_id: connection.id,
      from: { id: 778, is_bot: false, first_name: "Other", username: "other" },
      chat: { id: 778, type: "private", first_name: "Other", username: "other" },
      date: Math.floor(Date.now() / 1000),
      caption: "این عکس محصول است",
      photo: [{ file_id: "product" }],
    },
  },
  useCookie: false,
});
const afterBusinessPhoto = await env.DB.prepare("SELECT COUNT(*) AS c FROM receipts").first();
check(
  "عکس چت Business بدون کپشن رسید هم ثبت می‌شود",
  Number(afterBusinessPhoto.c) === Number(beforeBusinessPhoto.c) + 1,
  `${beforeBusinessPhoto.c} -> ${afterBusinessPhoto.c}`
);

/* Sales bot with no open order must keep the plan prompt. */
const beforeSales = calls.length;
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 904,
    message: {
      message_id: 51,
      from: { id: 900, is_bot: false, first_name: "سارا", username: "sara" },
      chat: { id: 900, type: "private" },
      date: Math.floor(Date.now() / 1000),
      caption: "رسید واریز ۵۰۰ هزار تومان",
      photo: [{ file_id: "sale-photo" }],
    },
  },
  useCookie: false,
});
const salesReply = calls
  .slice(beforeSales)
  .find((item) => item.method === "sendMessage" && Number(item.body.chat_id) === 900);
check(
  "ربات فروش بدون سفارش همان پیام انتخاب پلن را می‌دهد",
  Boolean(salesReply && JSON.stringify(salesReply.body.reply_markup || {}).includes("sale:plan:")),
  JSON.stringify(salesReply?.body || {})
);
const salesReceipt = await env.DB.prepare("SELECT COUNT(*) AS c FROM receipts WHERE chat_id = 900").first();
check("برای ربات فروش بدون سفارش رسید ساخته نمی‌شود", Number(salesReceipt.c) === 0);

/* Without an admin id, the customer must not be told it went to the admin. */
await json("/api/admin/settings", { method: "PUT", body: { settings: { admin_chat_id: "" } } });
const beforeNoAdmin = calls.length;
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 905,
    business_message: {
      message_id: 33,
      business_connection_id: connection.id,
      from: { id: 779, is_bot: false, first_name: "NoAdmin", username: "noadmin" },
      chat: { id: 779, type: "private", first_name: "NoAdmin", username: "noadmin" },
      date: Math.floor(Date.now() / 1000),
      caption: "رسید پرداخت",
      photo: [{ file_id: "no-admin" }],
    },
  },
  useCookie: false,
});
const noAdminNotice = calls
  .slice(beforeNoAdmin)
  .find((item) => item.method === "sendMessage" && Number(item.body.chat_id) === 779);
check(
  "بدون ادمین، وضعیت واقعی ارسال نشدن به مشتری گفته می‌شود",
  Boolean(noAdminNotice) &&
    String(noAdminNotice.body.text).includes("ثبت شد") &&
    String(noAdminNotice.body.text).includes("ارسال نشد") &&
    !String(noAdminNotice.body.text).includes("ارسال شد") &&
    !String(noAdminNotice.body.text).includes("بعد از بررسی"),
  JSON.stringify(noAdminNotice?.body || {})
);

const botUsers = await json("/api/admin/bot-users");
check(
  "همهٔ کاربران ربات در پنل دیده می‌شوند",
  Boolean(botUsers.data.users?.some((user) => Number(user.chatId) === 777)) && Number(botUsers.data.stats?.total) >= 3,
  JSON.stringify(botUsers.data)
);
const receiptUsers = await json("/api/admin/bot-users?status=receipts");
check(
  "فیلتر کاربران دارای رسید کار می‌کند",
  Boolean(receiptUsers.data.users?.length) &&
    receiptUsers.data.users.every((user) => Number(user.receiptCount) > 0),
  JSON.stringify(receiptUsers.data)
);
const searched = await json("/api/admin/bot-users?q=customer");
check(
  "جستجوی کاربر ربات کار می‌کند",
  Boolean(searched.data.users?.some((user) => String(user.username).includes("customer"))),
  JSON.stringify(searched.data)
);

globalThis.fetch = realFetch;
db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمهٔ تست‌های رسید مشتری موفق");
