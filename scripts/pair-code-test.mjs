/**
 * یکی‌بارمصرف اتصال موتور به سایت — تست کامل روی Worker واقعی و SQLite محلی.
 *
 * Checks the two-minute one-time pairing code: owner-only creation, hashed
 * storage, expiry deletion, single use, issued engine token auth and revoke.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "pair-test-password",
  PANEL_SECRET: "pairtest123",
  SESSION_SECRET: "pair-test-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
  ENGINE_TOKEN: "engine-test-token-value",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
let cookie = "";
let failures = 0;

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function call(path, { method = "GET", body, token, origin } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (token) headers["x-engine-token"] = token;
  if (origin) headers.origin = origin;
  const init = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await worker.fetch(new Request(`${base}${path}`, init), env);
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data, response };
}

const run = (async () => {
  console.log("رمز یک‌بارمصرف اتصال — API");

  // 1. owner login
  const login = await call("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: vars.ADMIN_PASSWORD },
  });
  const setCookie = login.response.headers.get("set-cookie") || "";
  const match = setCookie.match(/monchi_session=[^;]*/);
  cookie = match ? match[0] : "";
  check("ورود مدیر", login.status === 200 && Boolean(cookie), `status=${login.status}`);

  // 2. creating a code needs the owner session
  cookie = "";
  let result = await call("/api/selfbot/pair-code", { method: "POST" });
  check("ساخت رمز بدون نشست ۴۰۱ می‌گیرد", result.status === 401, `status=${result.status}`);
  cookie = match ? match[0] : "";

  result = await call("/api/selfbot/pair-code", {
    method: "POST",
    origin: "https://evil.example",
  });
  check("ساخت رمز از مبدأ بیگانه ۴۰۳ می‌گیرد", result.status === 403, `status=${result.status}`);

  // 3. the code is valid for exactly two minutes and stored only as a hash
  const before = Date.now();
  result = await call("/api/selfbot/pair-code", { method: "POST" });
  const code = result.data?.code || "";
  const expiresAt = Number(result.data?.expiresAt || 0);
  check("رمز یک‌بارمصرف ساخته می‌شود", result.status === 200 && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code), JSON.stringify(result.data));
  check("اعتبار رمز ۲ دقیقه است", expiresAt - before >= 115_000 && expiresAt - before <= 125_000, `${expiresAt - before}`);
  check("ttlSeconds برابر ۱۲۰ است", result.data?.ttlSeconds === 120, String(result.data?.ttlSeconds));

  const stored = await env.DB.prepare("SELECT code_hash, expires_at, created_at FROM selfbot_pair_codes").all();
  const rows = stored.results || [];
  check("فقط یک رمز فعال در پایگاه‌داده است", rows.length === 1, `count=${rows.length}`);
  check("رمز به‌صورت هش ذخیره می‌شود", rows[0]?.code_hash !== code.replace("-", "") && rows[0]?.code_hash?.length === 64, rows[0]?.code_hash);
  check(
    "انقضای ذخیره‌شده ۱۲۰ ثانیه بعد از ساخت است",
    Number(rows[0]?.expires_at) - Number(rows[0]?.created_at) === 120_000,
    `${rows[0]?.expires_at} - ${rows[0]?.created_at}`
  );

  // 4. wrong code is rejected and does not consume the real code
  result = await call("/api/selfbot/engine/pair", { method: "POST", body: { code: "ZZZZ-ZZZZ" } });
  check("رمز اشتباه رد می‌شود", result.status === 400, `status=${result.status}`);
  check("پیام خطای رمز نامعتبر برمی‌گردد", /نامعتبر|منقضی/.test(result.data?.message || ""), result.data?.message || "");

  // 5. the engine exchanges the code (dashes and case ignored) for a token
  result = await call("/api/selfbot/engine/pair", {
    method: "POST",
    body: { code: code.toLowerCase().replace("-", "") },
  });
  const token = result.data?.token || "";
  check("موتور با رمز یک‌بارمصرف وصل می‌شود", result.status === 200 && token.length === 64, `status=${result.status} token=${token.length}`);

  const afterPair = await env.DB.prepare("SELECT COUNT(*) AS c FROM selfbot_pair_codes").first();
  check("رمز بلافاصله بعد از استفاده پاک می‌شود", Number(afterPair?.c || 0) === 0, `count=${afterPair?.c}`);

  const storedToken = await env.DB.prepare("SELECT token_hash FROM selfbot_engine_tokens").first();
  check("توکن موتور به‌صورت هش ذخیره می‌شود", storedToken?.token_hash === (await sha256(token)), storedToken?.token_hash);

  result = await call("/api/selfbot/engine/heartbeat", {
    method: "POST",
    token,
    body: { account: { id: 9, username: "paired_engine", name: "Paired" }, version: "1.0.0" },
  });
  check("توکن صادرشده برای ضربان موتور کار می‌کند", result.status === 200, `status=${result.status}`);

  result = await call("/api/selfbot/engine/heartbeat", {
    method: "POST",
    token: "not-a-real-token",
    body: { account: { id: 9 }, version: "1.0.0" },
  });
  check("توکن نامعتبر رد می‌شود", result.status === 401, `status=${result.status}`);

  // 6. the code is one-time: a second use fails
  result = await call("/api/selfbot/engine/pair", { method: "POST", body: { code } });
  check("استفادهٔ دوباره از رمز رد می‌شود", result.status === 400, `status=${result.status}`);

  // 7. a new code cancels the previous one
  const second = await call("/api/selfbot/pair-code", { method: "POST" });
  const secondCode = second.data?.code || "";
  const third = await call("/api/selfbot/pair-code", { method: "POST" });
  const thirdCode = third.data?.code || "";
  const activeRows = await env.DB.prepare("SELECT COUNT(*) AS c FROM selfbot_pair_codes").first();
  check("ساخت رمز تازه رمز قبلی را جایگزین می‌کند", Number(activeRows?.c || 0) === 1, `count=${activeRows?.c}`);

  result = await call("/api/selfbot/engine/pair", { method: "POST", body: { code: secondCode } });
  check("رمز قبلی دیگر کار نمی‌کند", result.status === 400, `status=${result.status}`);

  // 8. after two minutes the code is deleted from the database
  await env.DB.prepare("UPDATE selfbot_pair_codes SET expires_at = ?").bind(Date.now() - 1_000).run();
  result = await call("/api/selfbot/overview");
  check("نمای کلی پنل برای مالک باز است", result.status === 200, `status=${result.status}`);
  const expiredRows = await env.DB.prepare("SELECT COUNT(*) AS c FROM selfbot_pair_codes").first();
  check("رمز منقضی از پایگاه‌داده پاک می‌شود", Number(expiredRows?.c || 0) === 0, `count=${expiredRows?.c}`);

  // 9. an expired code is rejected even before any cleanup request
  const fourth = await call("/api/selfbot/pair-code", { method: "POST" });
  const fourthCode = fourth.data?.code || "";
  await env.DB.prepare("UPDATE selfbot_pair_codes SET expires_at = ?").bind(Date.now() - 1_000).run();
  result = await call("/api/selfbot/engine/pair", { method: "POST", body: { code: fourthCode } });
  check("رمز منقضی‌شده برای اتصال پذیرفته نمی‌شود", result.status === 400, `status=${result.status}`);

  // 10. the panel lists paired engines and can revoke their token
  const paired = await call("/api/selfbot/engine-tokens");
  const tokens = paired.data?.tokens || [];
  check("فهرست موتورهای متصل برای مالک می‌آید", paired.status === 200 && tokens.length === 1 && tokens[0]?.id > 0, JSON.stringify(paired.data));

  result = await call(`/api/selfbot/engine-tokens/${tokens[0]?.id}`, { method: "DELETE" });
  check("قطع اتصال موتور انجام می‌شود", result.status === 200, `status=${result.status}`);

  result = await call("/api/selfbot/engine/heartbeat", {
    method: "POST",
    token,
    body: { account: { id: 9 }, version: "1.0.0" },
  });
  check("توکن باطل‌شده دیگر کار نمی‌کند", result.status === 401, `status=${result.status}`);

  result = await call("/api/selfbot/engine-tokens");
  check("موتور باطل‌شده از فهرست حذف می‌شود", (result.data?.tokens || []).length === 0, JSON.stringify(result.data));

  db.close();
})();

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((item) => item.toString(16).padStart(2, "0")).join("");
}

await run;
if (failures) {
  console.error(`\n${failures} تست ناموفق بود.`);
  process.exit(1);
}
console.log("\nهمهٔ تست‌های رمز یک‌بارمصرف اتصال موفق بودند.");
