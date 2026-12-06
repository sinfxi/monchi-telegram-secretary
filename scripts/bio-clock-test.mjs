/**
 * Bio clock (auto bio update) regression test.
 * Verifies the Telegram API call, the 1-minute throttle, and the disabled case.
 */
import worker, { maybeUpdateBioClock } from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "bio-clock-test-password",
  PANEL_SECRET: "bioclocktest123",
  SESSION_SECRET: "bio-clock-test-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
};
const { env } = createEnv({ dbPath: ":memory:", vars });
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
  if (method === "getMe") result = { id: 9, is_bot: true, username: "bio_bot" };
  if (method === "setMyDescription" || method === "setMyShortDescription") result = true;
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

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

console.log("منشی — bio clock test\n");

// login
let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود ادمین", result.response.status === 200);

// enable feature + set description
result = await json("/api/admin/settings", {
  method: "PUT",
  body: { settings: { feature_bio_clock: "1", bot_description: "سلام", bot_about: "منشی", timezone: "Asia/Tehran" } },
});
check("فعال‌سازی بیو کلاک", result.response.status === 200);

// reset last_run to 0 so throttle allows
await env.DB.prepare("INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES ('bio_clock_last_run', '0', 0)").run();

const before = calls.filter((c) => c.method === "setMyDescription" || c.method === "setMyShortDescription").length;

// Telegram API call via admin endpoint
result = await json("/api/admin/bio-clock", { method: "POST" });
check("endpoint بیو کلاک 200", result.response.status === 200, String(result.data?.message || ""));
const after = calls.filter((c) => c.method === "setMyDescription" || c.method === "setMyShortDescription").length;
check("فراخوانی API تلگرام (setMyDescription/Short)", after > before, `before=${before} after=${after}`);

// last_run updated
const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'bio_clock_last_run'").first("value");
check("bio_clock_last_run به‌روز شد", Number(row) > 0);

// throttling: immediate second call should not trigger (maybeUpdateBioClock)
const before2 = calls.filter((c) => c.method === "setMyDescription" || c.method === "setMyShortDescription").length;
await maybeUpdateBioClock(env);
// allow microtask
await new Promise((r) => setTimeout(r, 50));
const after2 = calls.filter((c) => c.method === "setMyDescription" || c.method === "setMyShortDescription").length;
check("throttle 1 دقیقه: فراخوانی دوم انجام نشد", after2 === before2, `before=${before2} after=${after2}`);

// disabled case
await json("/api/admin/settings", { method: "PUT", body: { settings: { feature_bio_clock: "0" } } });
await env.DB.prepare("INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES ('bio_clock_last_run', '0', 0)").run();
const before3 = calls.filter((c) => c.method === "setMyDescription" || c.method === "setMyShortDescription").length;
await maybeUpdateBioClock(env);
await new Promise((r) => setTimeout(r, 50));
const after3 = calls.filter((c) => c.method === "setMyDescription" || c.method === "setMyShortDescription").length;
check("غیرفعال: فراخوانی انجام نشد", after3 === before3, `before=${before3} after=${after3}`);

console.log(`\n${failures === 0 ? "PASS" : "FAIL"} — ${failures} failure(s)`);
process.exitCode = failures ? 1 : 0;
originalFetch && (globalThis.fetch = originalFetch);
