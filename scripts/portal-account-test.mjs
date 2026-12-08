/**
 * Customer account management test:
 * - the admin gets the typed password back once, while D1 keeps only the hash,
 * - the customer edits name/company/phone/email (and bad emails are refused),
 * - the customer renames the login name and keeps working with the new cookie,
 * - the owner manages portal operators inside the plan limit,
 * - an operator cannot touch owner-only routes,
 * - the owner deletes the account with its password.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "account-admin-password";
const customerPassword = "customer-account-123";
const secondPassword = "customer-second-123";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "accountpanel",
    SESSION_SECRET: "account-session",
    TELEGRAM_BOT_TOKEN: "",
  },
});

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = raw.split("/").pop().split("?")[0];
  if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "acc_bot" } });
  if (method === "getWebhookInfo")
    return Response.json({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } });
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

const cookieOf = (result) => String(result.response.headers.get("set-cookie") || "").split(";")[0];

console.log("منشی — customer account management test\n");

let result = await call("/api/auth/login", {
  method: "POST",
  body: { username: "admin", password: adminPassword },
});
const adminCookie = cookieOf(result);
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(adminCookie), String(result.response.status));

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: {
    username: "accshop",
    name: "فروشگاه حساب",
    plan: "pro",
    status: "active",
    price: 490000,
    bot_limit: 2,
    password: customerPassword,
    expires_at: "2030-01-01",
  },
});
const createdId = Number(result.data?.id || 0);
check("مشتری ساخته می‌شود", result.response.status === 200 && result.data.created === true, JSON.stringify(result.data));
check(
  "مشخصات ورود یک‌بار به مدیر برمی‌گردد",
  result.data?.credentials?.username === "accshop" && result.data?.credentials?.password === customerPassword,
  JSON.stringify(result.data?.credentials)
);
const storedRow = await env.DB.prepare("SELECT pass_hash FROM customers WHERE id = ?").bind(createdId).first();
check(
  "رمز فقط به‌صورت هش ذخیره شده است",
  String(storedRow?.pass_hash || "").startsWith("pbkdf2$") && !String(storedRow?.pass_hash || "").includes(customerPassword),
  String(storedRow?.pass_hash || "").slice(0, 12)
);

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: {
    username: "secondshop",
    name: "فروشگاه دوم",
    plan: "starter",
    status: "active",
    password: secondPassword,
    expires_at: "2030-01-01",
  },
});
check("مشتری دوم برای آزمون تکراری‌بودن ساخته می‌شود", result.response.status === 200, JSON.stringify(result.data));
const secondId = Number(result.data?.id || 0);

result = await call("/api/admin/overview", { cookie: adminCookie });
check(
  "نمای کلی مدیر لینک سایت و مسیر پنل را می‌دهد",
  result.data?.status?.siteUrl === base && Boolean(result.data?.status?.portalPath),
  `${result.data?.status?.siteUrl} · ${result.data?.status?.portalPath}`
);

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "accshop", password: customerPassword },
});
let portalCookie = cookieOf(result);
check("ورود مشتری برقرار است", result.response.status === 200 && Boolean(portalCookie), JSON.stringify(result.data));

result = await call("/api/portal/account", {
  method: "PUT",
  cookie: portalCookie,
  body: {
    name: "فروشگاه تازه",
    company: "شرکت نمونه",
    phone: "09120000000",
    email: "owner@example.com",
    telegram_chat_id: "123456789",
    notify_telegram: true,
  },
});
check("پروفایل مشتری ذخیره می‌شود", result.response.status === 200, JSON.stringify(result.data));
check(
  "نام، شرکت، تلفن و ایمیل برمی‌گردند",
  result.data?.customer?.name === "فروشگاه تازه" &&
    result.data?.customer?.company === "شرکت نمونه" &&
    result.data?.customer?.phone === "09120000000" &&
    result.data?.customer?.email === "owner@example.com",
  JSON.stringify(result.data?.customer || {})
);

result = await call("/api/portal/account", {
  method: "PUT",
  cookie: portalCookie,
  body: { email: "not-an-email" },
});
check("ایمیل نامعتبر رد می‌شود", result.response.status === 400, String(result.response.status));
const afterBadEmail = await env.DB.prepare("SELECT email FROM customers WHERE id = ?").bind(createdId).first();
check("ایمیل نامعتبر مقدار قبلی را پاک نمی‌کند", afterBadEmail?.email === "owner@example.com", String(afterBadEmail?.email));

result = await call("/api/portal/account/username", {
  method: "PUT",
  cookie: portalCookie,
  body: { username: "accshop-new" },
});
check(
  "نام کاربری عوض می‌شود",
  result.response.status === 200 && result.data?.customer?.username === "accshop-new",
  JSON.stringify(result.data)
);
const renamedCookie = cookieOf(result);
check("پس از تغییر نام کاربری کوکی تازه داده می‌شود", Boolean(renamedCookie));
if (renamedCookie) portalCookie = renamedCookie;

result = await call("/api/portal/session", { cookie: portalCookie });
check("نشست بعد از تغییر نام کاربری معتبر است", result.data.authenticated === true, JSON.stringify(result.data));

result = await call("/api/portal/account/username", {
  method: "PUT",
  cookie: portalCookie,
  body: { username: "secondshop" },
});
check("نام کاربری تکراری رد می‌شود", result.response.status === 409, String(result.response.status));

result = await call("/api/portal/account/username", {
  method: "PUT",
  cookie: portalCookie,
  body: { username: "بدون فاصله" },
});
check("نام کاربری نامعتبر رد می‌شود", result.response.status === 400, String(result.response.status));

result = await call("/api/portal/operators", { cookie: portalCookie });
check(
  "فهرست کاربران پنل با سقف پلن برمی‌گردد",
  result.response.status === 200 && Array.isArray(result.data.operators) && Number(result.data.limit) === 2,
  JSON.stringify(result.data)
);

result = await call("/api/portal/operators", {
  method: "POST",
  cookie: portalCookie,
  body: { username: "agent1", name: "همکار", role: "agent", password: "agent-pass-123" },
});
check(
  "کاربر جدید پنل ساخته می‌شود",
  result.response.status === 200 && result.data.operators?.length === 1,
  JSON.stringify(result.data)
);
check("نقش کاربر ذخیره می‌شود", result.data?.operators?.[0]?.role === "agent", JSON.stringify(result.data?.operators));

result = await call("/api/portal/operators", {
  method: "POST",
  cookie: portalCookie,
  body: { username: "agent2", name: "دوم", role: "viewer", password: "agent-pass-123" },
});
check("سقف کاربران پلن رعایت می‌شود", result.response.status === 409, String(result.response.status));

result = await call("/api/portal/operators", {
  method: "POST",
  cookie: portalCookie,
  body: { username: "agent1", name: "تکراری", role: "agent", password: "agent-pass-123" },
});
check("نام کاربری تکراری کاربر پنل رد می‌شود", result.response.status === 409, String(result.response.status));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "agent1", password: "agent-pass-123" },
});
const agentCookie = cookieOf(result);
check(
  "کاربر پنل وارد می‌شود",
  result.response.status === 200 && result.data?.operator?.role === "agent",
  JSON.stringify(result.data)
);

result = await call("/api/portal/operators", { cookie: agentCookie });
check("کاربر پنل به فهرست کاربران دسترسی ندارد", result.response.status === 403, String(result.response.status));

result = await call("/api/portal/account/username", {
  method: "PUT",
  cookie: agentCookie,
  body: { username: "agent-renamed" },
});
check("کاربر پنل نمی‌تواند نام کاربری حساب را عوض کند", result.response.status === 403, String(result.response.status));

result = await call("/api/portal/operators", { cookie: portalCookie });
const operatorId = Number(result.data?.operators?.[0]?.id || 0);
result = await call(`/api/portal/operators/${operatorId}`, { method: "DELETE", cookie: portalCookie });
check(
  "کاربر پنل حذف می‌شود",
  result.response.status === 200 && result.data.operators?.length === 0,
  JSON.stringify(result.data)
);

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "agent1", password: "agent-pass-123" },
});
check("کاربر حذف‌شده دیگر وارد نمی‌شود", result.response.status === 401, String(result.response.status));

result = await call("/api/portal/account/delete", {
  method: "POST",
  cookie: portalCookie,
  body: { password: "wrong-password" },
});
check("حذف حساب با رمز اشتباه رد می‌شود", result.response.status === 401, String(result.response.status));

result = await call("/api/portal/account/delete", {
  method: "POST",
  cookie: portalCookie,
  body: { password: customerPassword },
});
check("حذف حساب با رمز درست انجام می‌شود", result.response.status === 200, JSON.stringify(result.data));
const leftCustomers = await env.DB.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = ?").bind(createdId).first();
check("حساب از دیتابیس پاک شده است", Number(leftCustomers?.n || 0) === 0, String(leftCustomers?.n));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "accshop-new", password: customerPassword },
});
check("ورود با حساب حذف‌شده ممکن نیست", result.response.status === 401, String(result.response.status));

// مسدودکردن مشتری باید نشست فعال او را بلافاصله باطل کند.
result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "secondshop", password: secondPassword },
});
const secondCookie = cookieOf(result);
check("ورود مشتری دوم برقرار است", result.response.status === 200 && Boolean(secondCookie), JSON.stringify(result.data));

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: { id: secondId, status: "suspended", username: "secondshop", name: "فروشگاه دوم", plan: "starter", price: 0, bot_limit: 1, expires_at: "2030-01-01" },
});
check("امنیت: مسدودسازی مشتری ذخیره می‌شود", result.response.status === 200, JSON.stringify(result.data));

result = await call("/api/portal/session", { cookie: secondCookie });
check("نشست مشتری مسدودشده باطل می‌شود", result.data?.authenticated !== true, JSON.stringify(result.data));

// بازگرداندن وضعیت برای تمیزی (اختیاری)
await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: { id: secondId, status: "active", username: "secondshop", name: "فروشگاه دوم", plan: "starter", price: 0, bot_limit: 1, expires_at: "2030-01-01" },
});

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — customer account management");
process.exit(failures ? 1 : 0);
