import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";
import { totpCode } from "../src/totp.js";

const base = "http://localhost";
const adminPassword = "twofa-admin";
const { env, db } = createEnv({ dbPath: ":memory:", vars: { ADMIN_PASSWORD: adminPassword, PANEL_SECRET: "tf", SESSION_SECRET: "tf-s", TELEGRAM_BOT_TOKEN: "111:tok" } });

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (raw.startsWith("https://api.telegram.org/")) return Response.json({ ok: true, result: { message_id: 1 } });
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
const cookieOf = (r) => String(r.response.headers.get("set-cookie") || "").split(";")[0];

// 1. plain login still works while 2FA is off
let result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
check("password-only login works (2FA off)", result.response.status === 200, JSON.stringify(result.data));
let adminCookie = cookieOf(result);

// 2. setup
result = await call("/api/admin/2fa/setup", { method: "POST", cookie: adminCookie });
check("setup returns secret", result.response.status === 200 && Boolean(result.data.secret), JSON.stringify(result.data));
const secret = result.data.secret;

// 3. enable with valid code
let code = await totpCode(secret);
result = await call("/api/admin/2fa/enable", { method: "POST", cookie: adminCookie, body: { code } });
check("enable ok", result.response.status === 200, JSON.stringify(result.data));

// 4. password-only login now requires totp
result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
check("password-only login blocked with totp_required", result.response.status === 401 && result.data.error === "totp_required", JSON.stringify(result.data));

// 5. wrong code rejected
result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword, totp: "000000" } });
check("wrong code rejected", result.response.status === 401, JSON.stringify(result.data));

// 6. correct code logs in
code = await totpCode(secret);
result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword, totp: code } });
check("password + valid totp logs in", result.response.status === 200, JSON.stringify(result.data));
const cookie2 = cookieOf(result);
check("session cookie issued", Boolean(cookie2.includes("monchi_session")));
// use the new session to disable (old cookie may still be valid; use adminCookie for simplicity)
code = await totpCode(secret);
result = await call("/api/admin/2fa/disable", { method: "POST", cookie: cookie2 || adminCookie, body: { code } });
check("disable ok", result.response.status === 200, JSON.stringify(result.data));

// 7. password-only works again
result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
check("password-only login works after disable", result.response.status === 200, JSON.stringify(result.data));

globalThis.fetch = realFetch;
db.close();
if (failures) { console.error(`\n${failures} failed`); process.exit(1); }
console.log("\nall 2FA tests passed");
