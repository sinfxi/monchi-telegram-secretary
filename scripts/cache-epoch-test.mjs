/**
 * Clearing the cache writes a new epoch to D1. Every isolate checks that epoch
 * before serving a memo, so a clear in one isolate must reach another one
 * within the epoch-check window.
 */
import workerA, { clearRuntimeCaches } from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const password = "sinafxi";
const { env } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: password,
    PANEL_SECRET: "epochpanel",
    SESSION_SECRET: "epoch-session",
    TELEGRAM_BOT_TOKEN: "999999:epoch-test-token",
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

async function call(worker, path, { method = "GET", body, cookie = "" } = {}) {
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

console.log("منشی — cache epoch regression test\n");

await call(workerA, "/api/public/config");
const login = await call(workerA, "/api/auth/login", {
  method: "POST",
  body: { username: "1111", password },
});
const cookie = String(login.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر", login.response.status === 200 && Boolean(cookie));

const saved = await call(workerA, "/api/admin/site", {
  method: "PUT",
  body: { site: { site_title: "نسخهٔ اول" } },
  cookie,
});
check("ذخیرهٔ عنوان سایت", saved.response.status === 200, JSON.stringify(saved.data));

// A second module instance behaves like another isolate: its own memo maps.
const workerB = (await import(`../bot.js?isolate=${Date.now()}`)).default;
const first = await call(workerB, "/api/public/config");
check("ایزولهٔ دوم نسخهٔ اول را می‌بیند", first.data.site?.title === "نسخهٔ اول", first.data.site?.title);

// Bypass saveSettings on purpose: only the epoch bump can invalidate this copy.
await env.DB.prepare("UPDATE settings SET value = 'نسخهٔ تازه' WHERE key = 'site_title'").run();
const stale = await call(workerB, "/api/public/config");
check("کش ایزوله هنوز مقدار قبلی را می‌دهد", stale.data.site?.title === "نسخهٔ اول", stale.data.site?.title);

const epochBefore = await env.DB.prepare("SELECT value FROM settings WHERE key = 'cache_epoch'").first();
const epoch = await clearRuntimeCaches(env);
const epochAfter = await env.DB.prepare("SELECT value FROM settings WHERE key = 'cache_epoch'").first();
check("پاک‌سازی epoch را در D1 ذخیره می‌کند", Boolean(epoch) && epochAfter?.value === epoch);
check("epoch با مقدار قبلی فرق دارد", epochAfter?.value !== epochBefore?.value);

// Give the other isolate one epoch-check window to observe the new value.
await new Promise((resolve) => setTimeout(resolve, 3400));
const fresh = await call(workerB, "/api/public/config");
check("ایزولهٔ دوم بعد از epoch مقدار تازه را می‌خواند", fresh.data.site?.title === "نسخهٔ تازه", fresh.data.site?.title);

const secondEpoch = await clearRuntimeCaches(env);
check("پاک‌سازی دوم epoch تازه می‌سازد", secondEpoch && secondEpoch !== epoch);

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — cache epoch");
process.exit(failures ? 1 : 0);
