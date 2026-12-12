/**
 * Free-plan limits: a site signup gets a one-month free period, and a free
 * account with no explicit expiry loses the bot one month after creation.
 * A plan the owner priced in the panel («شروع») is not a free plan: once the
 * customer's row records a payment, the one-month cap does not apply.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "free-test-password",
  PANEL_SECRET: "freetest123",
  SESSION_SECRET: "free-test-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const calls = [];
let cookie = "";
let failures = 0;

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
  if (method === "getMe") result = { id: 9, is_bot: true, username: "free_bot" };
  if (method === "getWebhookInfo") {
    result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  }
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
const sends = () => calls.filter((item) => item.method === "sendMessage");
const sentTo = (chatId, text) => sends().some((item) => item.body.chat_id === chatId && item.body.text === text);

async function call(path, { method = "GET", body } = {}) {
  const init = { method, headers: { cookie } };
  if (path.startsWith("/api/tg/")) {
    init.headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
    delete init.headers.cookie;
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

console.log("منشی — free plan test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];

result = await json("/api/admin/billing");
check("بخش رایگان پیش‌فرض ۳۰ روز است", Number(result.data?.trialDays) === 30, String(result.data?.trialDays));

const now = Date.now();
result = await json("/api/site/signup", {
  method: "POST",
  body: { name: "Free One", username: "freeone", password: "secret123", plan: "starter" },
});
check("ثبت‌نام رایگان ۱ ماه اعتبار می‌دهد", Number(result.data?.trialDays) === 30, String(result.data?.trialDays));
const signupRow = await env.DB.prepare("SELECT expires_at FROM customers WHERE username = 'freeone'").first();
check(
  "تاریخ انقضای ثبت‌نام حدود ۳۰ روز بعد است",
  Number(signupRow?.expires_at || 0) >= now + 29 * 86400_000,
  String(signupRow?.expires_at)
);

result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) => call(webhookPath, { method: "POST", body: update });
const message = (updateId, chatId, text) => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    from: { id: chatId, is_bot: false, first_name: "User" },
    chat: { id: chatId, type: "private", first_name: "User" },
    date: Math.floor(Date.now() / 1000),
    text,
  },
});

await json("/api/admin/rules", {
  method: "POST",
  body: { name: "سلام", keywords: ["سلام"], match_type: "contains", reply: "FREE-OK", priority: 1 },
});

// A free account the panel created without a date: one month after creation the
// bot has to stop even though expires_at is still 0.
await env.DB.prepare(
  "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, expires_at, session_epoch, note, created_at, last_login, telegram_chat_id, notify_telegram) VALUES ('oldfree', 'Old Free', 'x', 'starter', 'active', 0, 1, 0, 0, '', ?, 0, '801', 1)"
)
  .bind(now - 31 * 86400_000)
  .run();
await env.DB.prepare(
  "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, expires_at, session_epoch, note, created_at, last_login, telegram_chat_id, notify_telegram) VALUES ('newfree', 'New Free', 'x', 'starter', 'active', 0, 1, 0, 0, '', ?, 0, '802', 1)"
)
  .bind(now)
  .run();

await post(message(1, 801, "سلام"));
check(
  "بعد از یک ماه رایگان ربات جواب نمی‌دهد",
  !sentTo(801, "FREE-OK"),
  JSON.stringify(sends().filter((item) => item.body.chat_id === 801).map((item) => item.body.text))
);
check(
  "بعد از یک ماه رایگان پیام توقف فرستاده می‌شود",
  sends().some((item) => item.body.chat_id === 801 && item.body.text.includes("اشتراک"))
);

await post(message(2, 802, "سلام"));
check("در ماه اول رایگان ربات جواب می‌دهد", sentTo(802, "FREE-OK"));

// A referral bonus must not stretch the free month: 30 days is the cap.
await env.DB.prepare(
  "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, expires_at, session_epoch, note, created_at, last_login, telegram_chat_id, notify_telegram, referral_code) VALUES ('inviter', 'Inviter', 'x', 'pro', 'active', 490000, 1, ?, 0, '', ?, 0, '804', 1, 'INVITE30')"
)
  .bind(now + 20 * 86400_000, now - 10 * 86400_000)
  .run();
result = await json("/api/site/signup", {
  method: "POST",
  body: { name: "Referred", username: "referred", password: "secret123", plan: "starter", ref: "INVITE30" },
});
check(
  "ثبت‌نام با کد معرف هم بیش از یک ماه نمی‌دهد",
  Number(result.data?.trialDays) === 30,
  String(result.data?.trialDays)
);

// A free row with a longer stored expiry is cut back to one month.
await env.DB.prepare(
  "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, expires_at, session_epoch, note, created_at, last_login, telegram_chat_id, notify_telegram) VALUES ('stretched', 'Stretched', 'x', 'starter', 'active', 0, 1, ?, 0, '', ?, 0, '803', 1)"
)
  .bind(now + 20 * 86400_000, now - 40 * 86400_000)
  .run();
await post(message(3, 803, "سلام"));
check(
  "حساب رایگان با تاریخ پایان طولانی‌تر هم قفل می‌شود",
  !sentTo(803, "FREE-OK"),
  JSON.stringify(sends().filter((item) => item.body.chat_id === 803).map((item) => item.body.text))
);

result = await json("/api/admin/subscriptions");
const rows = result.data?.customers || [];
const oldRow = rows.find((row) => row.username === "oldfree");
const newRow = rows.find((row) => row.username === "newfree");
check("پنل حساب رایگان قدیمی را قفل نشان می‌دهد", oldRow?.locked === true, JSON.stringify(oldRow));
check("پنل حساب رایگان تازه را باز نشان می‌دهد", newRow?.locked === false, JSON.stringify(newRow));
check(
  "تاریخ پایان حساب رایگان قدیمی ثبت شده",
  Number(oldRow?.expiresAt || 0) > 0,
  String(oldRow?.expiresAt)
);
const stretchedRow = rows.find((row) => row.username === "stretched");
check(
  "تاریخ پایان حساب رایگان حداکثر یک ماه بعد از ساخت است",
  Number(stretchedRow?.expiresAt || 0) <= now - 9 * 86400_000,
  String(stretchedRow?.expiresAt)
);
check("پنل حساب رایگان کشیده‌شده را قفل نشان می‌دهد", stretchedRow?.locked === true, JSON.stringify(stretchedRow));

/* --- a plan priced in the panel is not the free plan ------------------- */
// The owner puts a price on «شروع» in the panel.
result = await json("/api/admin/billing", {
  method: "PUT",
  body: { planPrices: { starter: 250000 } },
});
check("قیمت «شروع» از پنل ذخیره شد", Number(result.data?.plans?.starter?.price) === 250000, JSON.stringify(result.data?.plans?.starter));

// A «شروع» customer who paid carries the amount on the row. Their plan runs
// past the first month and must not be cut back to 30 days.
await env.DB.prepare(
  "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, expires_at, session_epoch, note, created_at, last_login, telegram_chat_id, notify_telegram) VALUES ('paidstarter', 'Paid Starter', 'x', 'starter', 'active', 250000, 1, ?, 0, '', ?, 0, '805', 1)"
)
  .bind(now + 25 * 86400_000, now - 40 * 86400_000)
  .run();
await post(message(4, 805, "سلام"));
check(
  "مشتری «شروع» که پول داده بعد از ۳۰ روز قفل نمی‌شود",
  sentTo(805, "FREE-OK"),
  JSON.stringify(sends().filter((item) => item.body.chat_id === 805).map((item) => item.body.text))
);
result = await json("/api/admin/subscriptions");
const paidRow = (result.data?.customers || []).find((row) => row.username === "paidstarter");
check("پنل تاریخ پایان پرداختی را دست نمی‌زند", paidRow?.locked === false && paidRow?.status === "active", JSON.stringify(paidRow));
check(
  "تاریخ پایان مشتری پرداختی کوتاه نمی‌شود",
  Number(paidRow?.expiresAt || 0) === now + 25 * 86400_000,
  String(paidRow?.expiresAt)
);

// A panel renewal on a priced plan counts as paid too.
const trialStarter = await env.DB.prepare("SELECT id FROM customers WHERE username = 'newfree'").first();
result = await json(`/api/admin/customers/${trialStarter.id}/subscription`, {
  method: "POST",
  body: { action: "renew", months: 2 },
});
check("تمدید پنل انجام شد", result.data?.ok === true, JSON.stringify(result.data).slice(0, 200));
const renewedRow = await env.DB.prepare("SELECT price, expires_at FROM customers WHERE username = 'newfree'").first();
check("تمدید پنل مبلغ پلن را ثبت می‌کند", Number(renewedRow?.price || 0) === 250000, String(renewedRow?.price));
check(
  "تمدید «شروع» بیش از ۳۰ روز اعتبار می‌دهد",
  Number(renewedRow?.expires_at || 0) > now + 31 * 86400_000,
  String(renewedRow?.expires_at)
);
await post(message(5, 802, "سلام"));
check("حساب تمدیدشده بعد از تمدید جواب می‌دهد", sentTo(802, "FREE-OK"));

/* --- a multi-month payment stores the monthly price -------------------- */
// A three-month invoice takes money for three months. The customer row must
// keep the price of one month, because the panel and the portal show it as
// «هزینهٔ ماهانه».
const invoiceOwner = await env.DB.prepare("SELECT id, expires_at FROM customers WHERE username = 'freeone'").first();
await env.DB.prepare(
  "INSERT INTO invoices(customer_id, months, amount, status, created_at, paid_at) VALUES (?, 3, 750000, 'pending', ?, 0)"
)
  .bind(invoiceOwner.id, now)
  .run();
const invoiceRow = await env.DB.prepare(
  "SELECT id FROM invoices WHERE customer_id = ? ORDER BY id DESC LIMIT 1"
)
  .bind(invoiceOwner.id)
  .first();
result = await json(`/api/admin/invoices/${invoiceRow.id}/approve`, {
  method: "POST",
  body: { reference: "TEST-3M" },
});
check("فاکتور سه‌ماهه تأیید شد", result.data?.ok === true, JSON.stringify(result.data || {}).slice(0, 200));
const paidThree = await env.DB.prepare("SELECT price, expires_at FROM customers WHERE username = 'freeone'").first();
check(
  "مبلغ فاکتور سه‌ماهه به قیمت ماهانه تقسیم می‌شود",
  Number(paidThree?.price || 0) === 250000,
  String(paidThree?.price)
);
check(
  "فاکتور سه‌ماهه سه ماه اعتبار می‌دهد",
  Number(paidThree?.expires_at || 0) >= Number(invoiceOwner.expires_at || 0) + 89 * 86400_000,
  String(paidThree?.expires_at)
);
result = await json("/api/portal/login", {
  method: "POST",
  body: { username: "freeone", password: "secret123" },
});
const portalCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مشتری به پنل برقرار است", Boolean(portalCookie), JSON.stringify(result.data || {}));
const adminCookie = cookie;
cookie = portalCookie;
result = await json("/api/portal/billing");
cookie = adminCookie;
check(
  "پنل مشتری قیمت یک ماه را نشان می‌دهد",
  Number(result.data?.monthlyPrice) === 250000,
  JSON.stringify(result.data || {}).slice(0, 300)
);
await json("/api/admin/subscriptions");
const panelRows = (await json("/api/admin/customers")).data?.customers || [];
const panelThree = panelRows.find((row) => row.username === "freeone");
check(
  "پنل مدیر هم قیمت یک ماه را نشان می‌دهد",
  Number(panelThree?.price || 0) === 250000,
  String(panelThree?.price)
);

/* --- the bot sale approval also stores the monthly price --------------- */
// A buyer picks three months in the bot menu. The sale total is three times
// the monthly price, but the customer row must keep one month.
const saleCallback = (chatId, data) => ({
  update_id: Math.floor(Math.random() * 1e9),
  callback_query: {
    id: `cb${Math.random()}`,
    from: { id: chatId, is_bot: false, first_name: "خریدار" },
    data,
    message: { message_id: 7, chat: { id: chatId, type: "private" } },
  },
});
await post(saleCallback(9901, "sale:months:starter:3"));
const botSale = await env.DB.prepare(
  "SELECT * FROM sales WHERE chat_id = 9901 ORDER BY id DESC LIMIT 1"
).first();
check("سفارش سه‌ماههٔ ربات ساخته شد", Number(botSale?.amount) === 750000, JSON.stringify(botSale || {}).slice(0, 200));
result = await json(`/api/admin/sales/${Number(botSale?.id || 0)}/approve`, { method: "POST", body: {} });
check("تأیید سفارش ربات انجام شد", result.data?.ok === true, JSON.stringify(result.data || {}).slice(0, 200));
const saleCustomer = await env.DB.prepare(
  "SELECT price, expires_at FROM customers WHERE telegram_chat_id = '9901'"
).first();
check(
  "تأیید خرید سه‌ماهه از ربات قیمت یک ماه را ذخیره می‌کند",
  Number(saleCustomer?.price || 0) === 250000,
  String(saleCustomer?.price)
);
check(
  "تأیید خرید سه‌ماهه از ربات سه ماه اعتبار می‌دهد",
  Number(saleCustomer?.expires_at || 0) >= now + 89 * 86400_000,
  String(saleCustomer?.expires_at)
);

/* --- the panel edits the "receipt received" bot message ----------------- */
result = await json("/api/admin/billing", {
  method: "PUT",
  body: { receipt: "TEST-RECEIPT {id}" },
});
check(
  "متن پیام تأیید رسید در پنل ذخیره می‌شود",
  String(result.data?.receipt || "").includes("TEST-RECEIPT"),
  String(result.data?.receipt)
);
const savedReceipt = (await json("/api/admin/billing")).data?.receipt;
check("پنل متن ذخیره‌شده را برمی‌گرداند", String(savedReceipt || "").includes("TEST-RECEIPT"), String(savedReceipt));
await json("/api/admin/billing", { method: "PUT", body: { receipt: "" } });
const defaultReceipt = (await json("/api/admin/billing")).data?.receipt;
check(
  "پیام تأیید رسید متن پیش‌فرض کامل دارد",
  String(defaultReceipt || "").includes("رسید شما ثبت شد") &&
    String(defaultReceipt || "").includes("#{id}"),
  String(defaultReceipt)
);
result = await json("/api/admin/billing", {
  method: "PUT",
  body: { receiptFail: "TEST-FAIL {id} {reason}" },
});
check(
  "پیام خطای رسید در پنل ذخیره می‌شود",
  String(result.data?.receiptFail || "").includes("TEST-FAIL"),
  String(result.data?.receiptFail)
);
await json("/api/admin/billing", { method: "PUT", body: { receiptFail: "" } });
const failDefault = (await json("/api/admin/billing")).data?.receiptFail;
check(
  "پیام خطای رسید متن پیش‌فرض دارد",
  String(failDefault || "").includes("{reason}") && String(failDefault || "").includes("#{id}"),
  String(failDefault)
);
result = await json("/api/admin/billing", {
  method: "PUT",
  body: { receipt: "بعد از بررسی، نتیجه را همین‌جا اطلاع می‌دهیم." },
});
check(
  "متن کوتاه قدیمی جای پیام کامل را نمی‌گیرد",
  String(result.data?.receipt || "").includes("رسید شما ثبت شد"),
  String(result.data?.receipt)
);

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های بخش رایگان موفق"}`);
process.exit(failures ? 1 : 0);
