/**
 * Regression test for Telegram rejecting a bot token.
 *
 * Telegram answers getWebhookInfo with 401 (revoked token) or 404 (bot no
 * longer exists). Both must surface as invalid_token/Unauthorized, never as a
 * merely unconfigured webhook, and other transient failures must stay distinct.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const fakeToken = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: "regression-password",
    PANEL_SECRET: "regressionpanel",
    SESSION_SECRET: "regression-session",
    TELEGRAM_BOT_TOKEN: fakeToken,
  },
});

let reply = { status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://api.telegram.org/")) {
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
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
  return worker.fetch(
    new Request(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env
  );
}

async function login() {
  const response = await call("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: "regression-password" },
  });
  return String(response.headers.get("set-cookie") || "").split(";")[0];
}

async function overview(cookie) {
  const response = await call("/api/admin/overview", { cookie });
  return { status: response.status, data: await response.json() };
}

async function bots(cookie) {
  const response = await call("/api/admin/bots", { cookie });
  return { status: response.status, data: await response.json() };
}

console.log("منشی — invalid Telegram token regression\n");
const cookie = await login();
check("ورود برقرار است", Boolean(cookie));

// Keep overview from doing a live Business sweep; this test is about getWebhookInfo.
await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'business_checked_at'")
  .bind(String(Date.now()))
  .run();

reply = { status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } };
let result = await overview(cookie);
check(
  "۴۰۱ توکن را نامعتبر می‌کند",
  result.data.status.tokenInvalid === true &&
    result.data.status.webhookConfigured === false &&
    result.data.status.webhookIssue === "invalid_token" &&
    /unauthorized/i.test(result.data.status.webhookError),
  JSON.stringify(result.data.status)
);
check(
  "وبهوک در ۴۰۱ «ثبت‌شده» گزارش نمی‌شود",
  result.data.status.webhookChecked === false && result.data.status.webhookStale === false
);

let botResult = await bots(cookie);
check(
  "فهرست ربات‌ها هم ۴۰۱ را نامعتبر می‌بیند",
  botResult.data.main?.tokenInvalid === true &&
    botResult.data.main?.webhookConfigured === false &&
    /unauthorized/i.test(botResult.data.main?.webhookError || "")
);

reply = { status: 404, body: { ok: false, error_code: 404, description: "Not Found" } };
result = await overview(cookie);
check(
  "۴۰۴ هم توکن را نامعتبر می‌کند",
  result.data.status.tokenInvalid === true &&
    result.data.status.webhookConfigured === false &&
    result.data.status.webhookIssue === "invalid_token" &&
    /not found/i.test(result.data.status.webhookError),
  JSON.stringify(result.data.status)
);

botResult = await bots(cookie);
check(
  "فهرست ربات‌ها هم ۴۰۴ را نامعتبر می‌بیند",
  botResult.data.main?.tokenInvalid === true && /not found/i.test(botResult.data.main?.webhookError || "")
);

reply = { status: 500, body: { ok: false, error_code: 500, description: "Internal Server Error" } };
result = await overview(cookie);
check(
  "خطای موقت به‌اشتباه نامعتبر علامت نمی‌خورد",
  result.data.status.tokenInvalid === false &&
    result.data.status.webhookConfigured === false &&
    result.data.status.webhookIssue === "check_failed",
  JSON.stringify(result.data.status)
);

globalThis.fetch = realFetch;
db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمه تست‌های رگرسیون توکن موفق");
