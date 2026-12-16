import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "pwreset-admin";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: { ADMIN_PASSWORD: adminPassword, PANEL_SECRET: "p", SESSION_SECRET: "s", TELEGRAM_BOT_TOKEN: "111:tok" },
});

const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (raw.startsWith("https://api.telegram.org/")) {
    const payload = init?.body ? JSON.parse(init.body) : {};
    sent.push(payload);
    return Response.json({ ok: true, result: { message_id: 1 } });
  }
  return realFetch(url, init);
};

let failures = 0;
function check(name, cond, extra = "") { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name}${extra ? " — " + extra : ""}`); } }
async function call(path, opts = {}) {
  const headers = {}; if (opts.cookie) headers.cookie = opts.cookie; if (opts.body !== undefined) headers["content-type"] = "application/json";
  const r = await worker.fetch(new Request(`${base}${path}`, { method: opts.method || "GET", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }), env);
  let d = {}; try { d = await r.json(); } catch {}
  return { response: r, data: d };
}

let result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
let adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر", result.response.status === 200);

result = await call("/api/admin/customers", {
  method: "POST", cookie: adminCookie,
  body: { username: "resetuser", name: "Reset User", plan: "pro", status: "active", price: 490000, password: "oldpass123" },
});
check("مشتری ساخته شد", result.response.status === 200, JSON.stringify(result.data));

// set telegram chat id directly
await env.DB.prepare("UPDATE customers SET telegram_chat_id = '999', notify_telegram = 1 WHERE username = 'resetuser'").run();

result = await call("/api/portal/auth/forgot", { method: "POST", body: { username: "resetuser" } });
check("forgot ok", result.response.status === 200, JSON.stringify(result.data));
check("کد به تلگرام فرستاده شد", sent.length > 0);
const msg = sent[sent.length - 1]?.text || "";
const m = msg.match(/کد بازنشانی رمز شما: (\d+)/);
const code = m ? m[1] : "";
check("کد استخراج شد", Boolean(code), msg);

result = await call("/api/portal/auth/reset", { method: "POST", body: { username: "resetuser", code, password: "newpass456" } });
check("reset ok", result.response.status === 200, JSON.stringify(result.data));

result = await call("/api/portal/login", { method: "POST", body: { username: "resetuser", password: "newpass456" } });
check("ورود با رمز جدید", result.response.status === 200, JSON.stringify(result.data));

result = await call("/api/portal/login", { method: "POST", body: { username: "resetuser", password: "oldpass123" } });
check("رمز قدیمی کار نمی‌کند", result.response.status !== 200);

result = await call("/api/portal/auth/reset", { method: "POST", body: { username: "resetuser", code: "000000", password: "another" } });
check("کد نامعتبر رد می‌شود", result.response.status !== 200);

// non-existent user returns ok (no enumeration)
result = await call("/api/portal/auth/forgot", { method: "POST", body: { username: "nobody" } });
check("کاربر ناموجود → ok (بدون افشای وجود)", result.response.status === 200);

globalThis.fetch = realFetch;
db.close();
if (failures) { console.error(`\n${failures} تست ناموفق`); process.exit(1); }
console.log("\nهمه تست‌های بازنشانی رمز موفق");
