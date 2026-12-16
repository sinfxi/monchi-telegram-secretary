import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "gw-admin-password";
const customerPassword = "gw-customer-pass";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "gwpanel",
    SESSION_SECRET: "gw-session",
    TELEGRAM_BOT_TOKEN: "",
    ZARINPAL_SANDBOX: "true",
  },
});

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (raw.startsWith("https://sandbox.zarinpal.com/")) {
    if (raw.includes("/payment/request.json")) {
      return Response.json({ data: { authority: "S00000000000000000000000000000xtest", code: 100 }, errors: [] });
    }
    if (raw.includes("/payment/verify.json")) {
      return Response.json({ data: { code: 101, ref_id: 987654321 }, errors: [] });
    }
    return Response.json({ ok: true });
  }
  if (raw.startsWith("https://api.telegram.org/")) {
    return Response.json({ ok: true, result: { message_id: 1 } });
  }
  return realFetch(url, init);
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

console.log("منشی — sandbox payment flow test\n");

let result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
let adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر", result.response.status === 200 && Boolean(adminCookie));

result = await call("/api/admin/customers", {
  method: "POST",
  cookie: adminCookie,
  body: { username: "paycust", name: "مشتری پرداخت", plan: "pro", status: "active", price: 490000, password: "paypass123", expires_at: "2025-01-01" },
});
check("مشتری ساخته شد", result.response.status === 200, JSON.stringify(result.data));

result = await call("/api/portal/login", { method: "POST", body: { username: "paycust", password: "paypass123" } });
let portalCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مشتری", result.response.status === 200 && Boolean(portalCookie));

result = await call("/api/portal/billing/invoice", { method: "POST", cookie: portalCookie, body: { months: 1 } });
check("فاکتور ساخته شد", result.response.status === 200, JSON.stringify(result.data));
const invoiceId = result.data?.invoice?.id;
check("شناسهٔ فاکتور موجود است", Boolean(invoiceId));

result = await call("/api/portal/billing/checkout", { method: "POST", cookie: portalCookie, body: { id: invoiceId } });
check("checkout موفق", result.response.status === 200 && /StartPay/.test(result.data.payUrl || ""), JSON.stringify(result.data));
const payUrl = result.data.payUrl;
const authority = payUrl.split("/").pop();
check("authority با S شروع می‌شود (sandbox)", authority.startsWith("S"));

const cbRes = await worker.fetch(new Request(`${base}/api/billing/callback?invoice=${invoiceId}&Authority=${authority}&Status=OK`), env);
check("callback وضعیت 302", cbRes.status === 302, String(cbRes.status));
const loc = cbRes.headers.get("location") || "";
check("redirect به pay=ok", loc.includes("pay=ok"), loc);

const inv = await env.DB.prepare("SELECT status, method, reference FROM invoices WHERE id = ?").bind(invoiceId).first();
check("فاکتور paid شد", inv?.status === "paid", JSON.stringify(inv));
check("method=gateway", inv?.method === "gateway");

const cust = await env.DB.prepare("SELECT expires_at FROM customers WHERE username = 'paycust'").first();
const expiresBefore = Number(cust?.expires_at);

const cbRes2 = await worker.fetch(new Request(`${base}/api/billing/callback?invoice=${invoiceId}&Authority=${authority}&Status=OK`), env);
check("replay redirect ok", (cbRes2.headers.get("location") || "").includes("pay=ok"), cbRes2.headers.get("location"));
const cust2 = await env.DB.prepare("SELECT expires_at FROM customers WHERE username = 'paycust'").first();
check("replay تمدید دوباره نکرد", Number(cust2?.expires_at) === expiresBefore, `${cust2?.expires_at} vs ${expiresBefore}`);

const inv2Row = await env.DB.prepare("INSERT INTO invoices(customer_id, months, amount, status, method, reference, created_at) VALUES ((SELECT id FROM customers WHERE username='paycust'), 1, 490000, 'pending', 'card', 'WRONGAUTH', ?)").bind(Date.now()).run();
const inv2Id = inv2Row.meta?.last_row_id;
const cb2 = await worker.fetch(new Request(`${base}/api/billing/callback?invoice=${inv2Id}&Authority=${authority}&Status=OK`), env);
check("authority نامعتبر → failed", (cb2.headers.get("location") || "").includes("pay=failed"));

const inv3Row = await env.DB.prepare("INSERT INTO invoices(customer_id, months, amount, status, method, reference, created_at) VALUES ((SELECT id FROM customers WHERE username='paycust'), 1, 490000, 'pending', 'card', ?, ?)").bind(authority, Date.now()).run();
const inv3Id = inv3Row.meta?.last_row_id;
const cb3 = await worker.fetch(new Request(`${base}/api/billing/callback?invoice=${inv3Id}&Authority=${authority}&Status=FAILED`), env);
check("Status غیر OK → canceled", (cb3.headers.get("location") || "").includes("pay=canceled"));
const inv3 = await env.DB.prepare("SELECT status FROM invoices WHERE id = ?").bind(inv3Id).first();
check("فاکتور canceled شد", inv3?.status === "canceled");

globalThis.fetch = realFetch;
db.close();
if (failures) { console.error(`\n${failures} تست ناموفق`); process.exit(1); }
console.log("\nهمه تست‌های درگاه sandbox موفق");
