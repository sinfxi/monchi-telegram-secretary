/**
 * Customer portal save regression tests: account, password, auto-reply rules
 * and work hours.
 *
 * Every save goes through the same route the panel calls and is read back from
 * D1, and a rejected value must leave the previous value untouched. The
 * password test also checks that a changed password signs out the other
 * sessions (a stolen cookie stops working) while the caller stays signed in.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "portal-save-admin";
const customerPassword = "customer-save-123";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "saveportal",
    SESSION_SECRET: "save-portal-session",
    TELEGRAM_BOT_TOKEN: "",
  },
});

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = raw.split("/").pop();
  if (method === "getMe") {
    return Response.json({ ok: true, result: { id: 11, is_bot: true, username: "save_test_bot" } });
  }
  return Response.json({ ok: true, result: true });
};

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

console.log("منشی — تست ذخیرهٔ پنل مشتری\n");

let result = await call("/api/auth/login", { method: "POST", body: { password: adminPassword } });
const adminCookie = result.cookie;
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(adminCookie));

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: {
    username: "savecart",
    name: "فروشگاه ذخیره",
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
  body: { username: "savecart", password: customerPassword },
});
let portalCookie = result.cookie;
check("ورود مشتری برقرار است", result.response.status === 200 && Boolean(portalCookie), JSON.stringify(result.data));

result = await call("/api/portal/bots", {
  method: "POST",
  cookie: portalCookie,
  body: { token: "111111:save-test-token-aaaaaaaaaaaa", label: "ربات ذخیره" },
});
const bot = (result.data.bots || [])[0];
check("ربات مشتری ساخته می‌شود", result.response.status === 200 && Boolean(bot?.id), JSON.stringify(result.data).slice(0, 200));

/* ------------------------------------------------------------------ */
/* account                                                             */
/* ------------------------------------------------------------------ */

result = await call("/api/portal/account", {
  method: "PUT",
  cookie: portalCookie,
  body: { telegram_chat_id: "777888999", notify_telegram: true },
});
check("حساب ذخیره می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data).slice(0, 200));
check(
  "پاسخ ذخیرهٔ حساب مقدار تازه را برمی‌گرداند",
  result.data.customer?.telegramChatId === "777888999" && result.data.customer?.notifyTelegram === true,
  JSON.stringify(result.data.customer || {})
);
const accountRow = await env.DB.prepare(
  "SELECT telegram_chat_id, notify_telegram FROM customers WHERE username = 'savecart'"
).first();
check(
  "شناسه و اعلان در D1 ذخیره می‌شوند",
  accountRow.telegram_chat_id === "777888999" && Number(accountRow.notify_telegram) === 1,
  JSON.stringify(accountRow)
);

result = await call("/api/portal/account", {
  method: "PUT",
  cookie: portalCookie,
  body: { telegram_chat_id: "not-a-number", notify_telegram: true },
});
check("شناسهٔ غیرعددی رد می‌شود", result.response.status === 400, JSON.stringify(result.data));
check(
  "شناسهٔ قبلی بعد از رد شدن حفظ می‌شود",
  (
    await env.DB.prepare("SELECT telegram_chat_id FROM customers WHERE username = 'savecart'").first()
  ).telegram_chat_id === "777888999"
);

result = await call("/api/portal/account", {
  method: "PUT",
  cookie: portalCookie,
  body: { name: "فروشگاه نو" },
});
check("ذخیرهٔ بخشی از حساب موفق است", result.response.status === 200, JSON.stringify(result.data).slice(0, 160));
const partialRow = await env.DB.prepare(
  "SELECT name, telegram_chat_id, notify_telegram FROM customers WHERE username = 'savecart'"
).first();
check("نام تازه ذخیره می‌شود", partialRow.name === "فروشگاه نو", String(partialRow.name));
check(
  "ذخیرهٔ بخشی، شناسه و اعلان را پاک نمی‌کند",
  partialRow.telegram_chat_id === "777888999" && Number(partialRow.notify_telegram) === 1,
  JSON.stringify(partialRow)
);

/* ------------------------------------------------------------------ */
/* rules                                                               */
/* ------------------------------------------------------------------ */

result = await call("/api/portal/rules", {
  method: "POST",
  cookie: portalCookie,
  body: {
    botId: bot.id,
    name: "قیمت",
    keywords: "قیمت, تعرفه",
    match_type: "contains",
    reply: "تعرفه از ۲۵۰ هزار تومان شروع می‌شود",
    priority: 10,
    enabled: true,
  },
});
check("قاعدهٔ جدید ذخیره می‌شود", result.response.status === 200 && (result.data.rules || []).length === 1, JSON.stringify(result.data).slice(0, 200));
const rule = (result.data.rules || [])[0];
let ruleKeywords = [];
try {
  ruleKeywords = JSON.parse(rule?.keywords || "[]");
} catch {
  ruleKeywords = [];
}
check(
  "کلیدواژه‌های قاعده به آرایه تبدیل می‌شوند",
  ruleKeywords.length === 2 && ruleKeywords[0] === "قیمت" && ruleKeywords[1] === "تعرفه",
  JSON.stringify(ruleKeywords)
);
check("قاعده با وضعیت فعال ذخیره می‌شود", Number(rule?.enabled) === 1 && Number(rule?.priority) === 10, JSON.stringify(rule));

result = await call(`/api/portal/rules/${rule.id}`, {
  method: "PUT",
  cookie: portalCookie,
  body: { botId: bot.id, enabled: false, priority: 5 },
});
check("خاموش‌کردن سریع قاعده ذخیره می‌شود", result.response.status === 200, JSON.stringify(result.data).slice(0, 160));
const toggled = (result.data.rules || [])[0];
check(
  "خاموش‌کردن سریع، نام و متن پاسخ را پاک نمی‌کند",
  Number(toggled?.enabled) === 0 &&
    Number(toggled?.priority) === 5 &&
    toggled?.name === "قیمت" &&
    String(toggled?.reply).includes("۲۵۰"),
  JSON.stringify(toggled)
);

result = await call(`/api/portal/rules/${rule.id}`, {
  method: "PUT",
  cookie: portalCookie,
  body: { botId: bot.id, name: "قیمت تازه", reply: "متن تازه", enabled: true },
});
check("ویرایش کامل قاعده ذخیره می‌شود", result.response.status === 200);
const edited = (result.data.rules || [])[0];
check(
  "ویرایش نام و متن پاسخ اعمال می‌شود",
  edited?.name === "قیمت تازه" && edited?.reply === "متن تازه" && Number(edited?.enabled) === 1,
  JSON.stringify(edited)
);

result = await call(`/api/portal/rules/${rule.id}`, {
  method: "PUT",
  cookie: portalCookie,
  body: { botId: bot.id, match_type: "regex", keywords: "([نامعتبر" },
});
check("الگوی regex نامعتبر رد می‌شود", result.response.status === 400, JSON.stringify(result.data));
const afterBadRegex = await env.DB.prepare("SELECT match_type, keywords FROM rules WHERE id = ?").bind(rule.id).first();
check(
  "قاعدهٔ ردشده در D1 دست‌نخورده می‌ماند",
  afterBadRegex.match_type === "contains" && String(afterBadRegex.keywords).includes("قیمت"),
  JSON.stringify(afterBadRegex)
);

result = await call(`/api/portal/rules/${rule.id}`, {
  method: "PUT",
  cookie: portalCookie,
  body: { botId: bot.id, name: "", reply: "متن" },
});
check("قاعدهٔ بدون نام رد می‌شود", result.response.status === 400, JSON.stringify(result.data));

result = await call(`/api/portal/rules/${rule.id}`, {
  method: "PUT",
  cookie: portalCookie,
  body: { botId: bot.id, window_from: "09:00" },
});
check("پنجرهٔ زمانی ناقص رد می‌شود", result.response.status === 400, JSON.stringify(result.data));

/* A rule that belongs to someone else's bot must stay invisible. */
await env.DB.prepare(
  `INSERT INTO bots(id, label, token_enc, username, status, last_error, hook_secret, customer_id, created_at, updated_at)
   VALUES ('b-rival', 'رقیب', 'sealed', 'rival_bot', 'online', '', 'rivalhook', 99, ?, ?)`
).bind(Date.now(), Date.now()).run();
await env.DB.prepare(
  `INSERT INTO rules(name, keywords, match_type, reply, enabled, priority, window_from, window_to, hits, bot_id, created_at)
   VALUES ('رقیب', '["x"]', 'contains', 'متن رقیب', 1, 10, '', '', 0, 'b-rival', ?)`
).bind(Date.now()).run();
const rivalRule = await env.DB.prepare("SELECT id FROM rules WHERE bot_id = 'b-rival'").first();
result = await call(`/api/portal/rules/${rivalRule.id}`, {
  method: "PUT",
  cookie: portalCookie,
  body: { botId: bot.id, name: "دستکاری", reply: "دستکاری" },
});
check("قاعدهٔ ربات دیگر قابل ویرایش نیست", result.response.status === 404, JSON.stringify(result.data));
const rivalAfter = await env.DB.prepare("SELECT name FROM rules WHERE id = ?").bind(rivalRule.id).first();
check("قاعدهٔ ربات دیگر تغییر نمی‌کند", rivalAfter.name === "رقیب", String(rivalAfter.name));

result = await call(`/api/portal/rules/${rule.id}`, {
  method: "DELETE",
  cookie: portalCookie,
  body: { botId: bot.id },
});
check("حذف قاعده انجام می‌شود", result.response.status === 200 && (result.data.rules || []).length === 0, JSON.stringify(result.data).slice(0, 160));
check(
  "قاعدهٔ حذف‌شده از D1 پاک می‌شود",
  Number((await env.DB.prepare("SELECT COUNT(*) AS c FROM rules WHERE id = ?").bind(rule.id).first()).c) === 0
);

/* ------------------------------------------------------------------ */
/* work hours + settings                                               */
/* ------------------------------------------------------------------ */

result = await call("/api/portal/settings", {
  method: "PUT",
  cookie: portalCookie,
  body: {
    botId: bot.id,
    settings: {
      greeting_message: "سلام از تست",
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
check("ساعات کاری و پیام خوش‌آمد ذخیره می‌شوند", result.response.status === 200, JSON.stringify(result.data).slice(0, 200));
let hours = [];
try {
  hours = JSON.parse(result.data.settings?.work_hours || "[]");
} catch {
  hours = [];
}
check(
  "روزهای ساعات کاری جابه‌جا نمی‌شوند",
  hours[6]?.from === "10:00" && hours[0]?.from === "08:00" && hours[1]?.on === false,
  JSON.stringify(hours)
);

result = await call("/api/portal/settings", {
  method: "PUT",
  cookie: portalCookie,
  body: { botId: bot.id, settings: { work_hours: [{ d: 0, on: true, from: "08:00", to: "09:00" }] } },
});
check("ساعات کاری ناقص رد می‌شود", result.response.status === 400, JSON.stringify(result.data));
result = await call(`/api/portal/settings?botId=${encodeURIComponent(bot.id)}`, { cookie: portalCookie });
let kept = [];
try {
  kept = JSON.parse(result.data.settings?.work_hours || "[]");
} catch {
  kept = [];
}
check(
  "ساعات کاری ردشده مقدار قبلی را خراب نمی‌کند",
  kept[6]?.from === "10:00" && kept[0]?.from === "08:00",
  JSON.stringify(kept)
);
check("پیام خوش‌آمد بعد از ذخیرهٔ ساعات کاری می‌ماند", result.data.settings?.greeting_message === "سلام از تست", String(result.data.settings?.greeting_message));

/* ------------------------------------------------------------------ */
/* password                                                            */
/* ------------------------------------------------------------------ */

result = await call("/api/portal/account/password", {
  method: "PUT",
  cookie: portalCookie,
  body: { current: "wrong-password", next: "new-customer-pass" },
});
check("رمز فعلی اشتباه رد می‌شود", result.response.status === 401, JSON.stringify(result.data));

result = await call("/api/portal/account/password", {
  method: "PUT",
  cookie: portalCookie,
  body: { current: customerPassword, next: "123" },
});
check("رمز کوتاه رد می‌شود", result.response.status === 400, JSON.stringify(result.data));

result = await call("/api/portal/account/password", {
  method: "PUT",
  cookie: portalCookie,
  body: { current: customerPassword, next: customerPassword },
});
check("رمز تکراری رد می‌شود", result.response.status === 400, JSON.stringify(result.data));

/* A second device signs in with the same account before the password change. */
result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "savecart", password: customerPassword },
});
const stolenCookie = result.cookie;
check("دستگاه دوم وارد می‌شود", Boolean(stolenCookie));

result = await call("/api/portal/account/password", {
  method: "PUT",
  cookie: portalCookie,
  body: { current: customerPassword, next: "new-customer-pass" },
});
check("رمز عوض می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data));
check("تغییر رمز کوکی تازه برای همین نشست می‌دهد", Boolean(result.cookie));
portalCookie = result.cookie || portalCookie;

result = await call("/api/portal/session", { cookie: stolenCookie });
check("نشست دستگاه دوم بعد از تغییر رمز باطل می‌شود", result.data.authenticated === false, JSON.stringify(result.data));

result = await call("/api/portal/session", { cookie: portalCookie });
check("نشست تازه بعد از تغییر رمز معتبر است", result.data.authenticated === true, JSON.stringify(result.data));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "savecart", password: customerPassword },
});
check("ورود با رمز قدیمی ممکن نیست", result.response.status === 401, JSON.stringify(result.data));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "savecart", password: "new-customer-pass" },
});
check("ورود با رمز جدید انجام می‌شود", result.response.status === 200 && Boolean(result.cookie), JSON.stringify(result.data));

globalThis.fetch = realFetch;
db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمهٔ تست‌های ذخیرهٔ پنل مشتری موفق");
