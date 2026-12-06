/**
 * Regression: the public JSON endpoints must answer even when the host's Cache
 * API rejects match/put (production did exactly that), and a saved setting must
 * be visible immediately even though the answer is memoised.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "cache-test-password",
  PANEL_SECRET: "cachetest",
  SESSION_SECRET: "cache-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
};
const { env } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
let cookie = "";
let failures = 0;

// Exactly what the deployed runtime did: the Cache API exists but refuses.
globalThis.caches = {
  default: {
    match() {
      throw new Error("can't use the Cache API for this request");
    },
    put() {
      throw new Error("can't use the Cache API for this request");
    },
  },
};

const originalFetch = globalThis.fetch;
globalThis.fetch = async () =>
  new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}${extra ? ` — ${extra}` : ""}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function call(path, { method = "GET", body, withCookie = true } = {}) {
  const init = { method, headers: {} };
  if (withCookie && cookie) init.headers.cookie = cookie;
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

console.log("منشی — کش عمومی و پاسخ‌دهی\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200);

result = await json("/api/public/config", { withCookie: false });
check("پیکربندی با کش خطادار هم ۲۰۰ می‌دهد", result.response.status === 200, `status=${result.response.status}`);
check("پاسخ شامل برند است", Boolean(result.data?.brand), String(result.data?.brand));
check(
  "هدر کش عمومی تنظیم است",
  String(result.response.headers.get("cache-control") || "").includes("max-age="),
  String(result.response.headers.get("cache-control"))
);

result = await json("/api/public/config", { withCookie: false });
check("درخواست دوم از حافظهٔ ایزوله می‌آید", result.response.status === 200 && Boolean(result.data?.brand));

result = await json("/api/public/plans", { withCookie: false });
check("فهرست پلن‌ها ۲۰۰ می‌دهد", result.response.status === 200, `status=${result.response.status}`);
check("پلن‌ها برگردانده می‌شوند", Boolean(result.data?.plans || result.data?.starter), Object.keys(result.data || {}).join(","));

result = await json("/api/site/hit", {
  method: "POST",
  body: { path: "/", referrer: "" },
  withCookie: false,
});
check("ثبت بازدید ۲۰۴ می‌دهد", result.response.status === 204, `status=${result.response.status}`);

// A saved setting must be visible on the very next poll, not after the TTL.
await json("/api/admin/settings", {
  method: "PUT",
  body: { settings: { secretary_enabled: "0" } },
});
result = await json("/api/public/config", { withCookie: false });
check("خاموش‌کردن منشی بلافاصله در پیکربندی دیده می‌شود", result.data?.secretary === false, String(result.data?.secretary));

await json("/api/admin/settings", {
  method: "PUT",
  body: { settings: { secretary_enabled: "1" } },
});
result = await json("/api/public/config", { withCookie: false });
check("روشن‌کردن دوباره هم بلافاصله دیده می‌شود", result.data?.secretary === true, String(result.data?.secretary));

console.log(failures === 0 ? "\nهمهٔ تست‌های کش عمومی موفق بودند." : `\n${failures} تست ناموفق.`);
delete globalThis.caches;
globalThis.fetch = originalFetch;
process.exit(failures === 0 ? 0 : 1);
