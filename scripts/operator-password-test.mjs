/**
 * Operator password change regression test: changing an operator's password must
 * invalidate every other session of that same operator, while the device that
 * performed the change stays signed in.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "op-pw-admin";
const customerPassword = "customer-op-123";
const operatorPassword = "operator-pass-123";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "op-pw-panel",
    SESSION_SECRET: "op-pw-session",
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
    return Response.json({ ok: true, result: { id: 11, is_bot: true, username: "op_test_bot" } });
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

console.log("منشی — تست تغییر رمز اپراتور\n");

let result = await call("/api/auth/login", { method: "POST", body: { password: adminPassword } });
const adminCookie = result.cookie;
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(adminCookie));

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: {
    username: "opcart",
    name: "مشتری اپراتور",
    plan: "pro",
    status: "active",
    price: 0,
    bot_limit: 2,
    password: customerPassword,
    expires_at: "2030-01-01",
  },
});
check("مشتری ساخته می‌شود", result.response.status === 200 && result.data.created === true, JSON.stringify(result.data));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "opcart", password: customerPassword },
});
const ownerCookie = result.cookie;
check("ورود مالک برقرار است", result.response.status === 200 && Boolean(ownerCookie));

result = await call("/api/portal/operators", {
  method: "POST",
  cookie: ownerCookie,
  body: { username: "opone", name: "اپراتور یک", role: "agent", password: operatorPassword },
});
check("اپراتور ساخته می‌شود", result.response.status === 200, JSON.stringify(result.data).slice(0, 200));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "opone", password: operatorPassword },
});
const opCookie1 = result.cookie;
check("ورود اپراتور برقرار است", result.response.status === 200 && Boolean(opCookie1), JSON.stringify(result.data));

/* A second device signs in with the same operator before the password change. */
result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "opone", password: operatorPassword },
});
const stolenCookie = result.cookie;
check("دستگاه دوم اپراتور وارد می‌شود", Boolean(stolenCookie));

result = await call("/api/portal/account/password", {
  method: "PUT",
  cookie: opCookie1,
  body: { current: operatorPassword, next: "new-operator-pass" },
});
check("رمز اپراتور عوض می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data));
check("تغییر رمز کوکی تازه برای همین نشست می‌دهد", Boolean(result.cookie));
check("تغییر رمز نشست‌های دیگر را باطل می‌کند", result.data.otherSessionsSignedOut === true, JSON.stringify(result.data));
const freshCookie = result.cookie || opCookie1;

result = await call("/api/portal/session", { cookie: stolenCookie });
check("نشست دستگاه دوم اپراتور بعد از تغییر رمز باطل می‌شود", result.data.authenticated === false, JSON.stringify(result.data));

result = await call("/api/portal/session", { cookie: freshCookie });
check("نشست تازه اپراتور بعد از تغییر رمز معتبر است", result.data.authenticated === true, JSON.stringify(result.data));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "opone", password: operatorPassword },
});
check("ورود اپراتور با رمز قدیمی ممکن نیست", result.response.status === 401, JSON.stringify(result.data));

result = await call("/api/portal/login", {
  method: "POST",
  body: { username: "opone", password: "new-operator-pass" },
});
check("ورود اپراتور با رمز جدید انجام می‌شود", result.response.status === 200 && Boolean(result.cookie), JSON.stringify(result.data));

globalThis.fetch = realFetch;
db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمهٔ تست‌های تغییر رمز اپراتور موفق");
