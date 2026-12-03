/**
 * سلف‌بات — control plane test.
 *
 * Runs the real Worker code on the local SQLite runtime. The Telegram account
 * itself is the Python engine's job; here we prove the panel API, the
 * ENGINE_TOKEN gate and the job queue behave.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "selfbot-test-password",
  PANEL_SECRET: "selfbottest123",
  SESSION_SECRET: "selfbot-test-session",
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

async function login() {
  const { status, response } = await call("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: vars.ADMIN_PASSWORD },
  });
  const setCookie = response.headers.get("set-cookie") || "";
  const match = setCookie.match(/monchi_session=[^;]*/);
  cookie = match ? match[0] : "";
  return status;
}

const run = (async () => {
  console.log("سلف‌بات — API");

  // 1. engine routes need the shared token
  let result = await call("/api/selfbot/engine/heartbeat", {
    method: "POST",
    body: { account: { id: 1 } },
  });
  check("بدون توکن موتور ۴۰۱ می‌گیرد", result.status === 401, `status=${result.status}`);

  result = await call("/api/selfbot/engine/heartbeat", {
    method: "POST",
    token: "wrong-token",
    body: { account: { id: 1 } },
  });
  check("توکن اشتباه رد می‌شود", result.status === 401, `status=${result.status}`);

  // 2. panel needs the owner session
  result = await call("/api/selfbot/overview");
  check("پنل بدون نشست ۴۰۱ می‌گیرد", result.status === 401, `status=${result.status}`);

  result = await call("/api/selfbot/overview", { origin: "https://evil.example" });
  check("درخواست از مبدأ بیگانه بدون نوشتن رد نمی‌شود", result.status === 401);

  const loginStatus = await login();
  check("ورود مالک موفق است", loginStatus === 200, `status=${loginStatus}`);

  result = await call("/api/selfbot/overview");
  check("نمای کلی برای مالک باز است", result.status === 200, `status=${result.status}`);
  check("ENGINE_TOKEN در پنل تنظیم‌شده دیده می‌شود", result.data?.tokenConfigured === true);
  check("موتور هنوز آفلاین است", result.data?.engine?.online === false);

  // 3. heartbeat marks the engine online with its account
  result = await call("/api/selfbot/engine/heartbeat", {
    method: "POST",
    token: vars.ENGINE_TOKEN,
    body: {
      account: { id: 42, username: "owner_account", name: "Owner" },
      version: "1.0.0",
    },
  });
  check("ضربان موتور پذیرفته می‌شود", result.status === 200, `status=${result.status}`);

  result = await call("/api/selfbot/overview");
  check("موتور آنلاین دیده می‌شود", result.data?.engine?.online === true);
  check(
    "حساب موتور در پنل نمایش داده می‌شود",
    result.data?.engine?.account?.username === "owner_account"
  );

  // 4. rules: owner only, validated and served to the engine
  result = await call("/api/selfbot/rules", {
    method: "POST",
    body: { name: "بدون الگو", match_type: "keyword", action: "reply", response: "سلام" },
    origin: "https://evil.example",
  });
  check("نوشتن از مبدأ بیگانه ۴۰۳ می‌گیرد", result.status === 403, `status=${result.status}`);

  result = await call("/api/selfbot/rules", {
    method: "POST",
    body: { name: "خالی", match_type: "keyword", pattern: "", response: "سلام" },
  });
  check("قاعدهٔ بدون الگو رد می‌شود", result.status === 400, `status=${result.status}`);

  result = await call("/api/selfbot/rules", {
    method: "POST",
    body: { name: "regex بد", match_type: "regex", pattern: "([", response: "سلام" },
  });
  check("regex نامعتبر رد می‌شود", result.status === 400, `status=${result.status}`);

  result = await call("/api/selfbot/rules", {
    method: "POST",
    body: {
      name: "پاسخ سلام",
      match_type: "keyword",
      pattern: "سلام",
      chat_scope: "private",
      action: "reply",
      response: "سلام! چطور می‌تونم کمک کنم؟",
      cooldown_seconds: 30,
      max_per_hour: 5,
    },
  });
  check("قاعده ذخیره می‌شود", result.status === 200 && result.data?.id > 0);
  const ruleId = result.data?.id || 0;

  result = await call("/api/selfbot/engine/rules", { token: vars.ENGINE_TOKEN });
  check(
    "موتور قاعدهٔ فعال را می‌گیرد",
    result.status === 200 && result.data?.rules?.some((rule) => rule.id === ruleId)
  );
  check(
    "مقادیر قاعده در پاسخ موتور درست است",
    result.data?.rules?.[0]?.match_type === "keyword" &&
      result.data?.rules?.[0]?.max_per_hour === 5
  );

  // 5. a disabled rule disappears from the engine feed
  result = await call(`/api/selfbot/rules/${ruleId}`, {
    method: "PUT",
    body: {
      name: "پاسخ سلام",
      enabled: false,
      match_type: "keyword",
      pattern: "سلام",
      chat_scope: "private",
      action: "reply",
      response: "سلام",
      cooldown_seconds: 30,
      max_per_hour: 5,
    },
  });
  check("تغییر قاعده ذخیره می‌شود", result.status === 200, `status=${result.status}`);
  result = await call("/api/selfbot/engine/rules", { token: vars.ENGINE_TOKEN });
  check("قاعدهٔ خاموش به موتور نمی‌رسد", (result.data?.rules || []).length === 0);

  // 6. templates
  result = await call("/api/selfbot/templates", {
    method: "POST",
    body: { name: "خوش‌آمد", body: "سلام! خوش آمدید." },
  });
  check("قالب ذخیره می‌شود", result.status === 200 && result.data?.id > 0);
  const templateId = result.data?.id || 0;
  result = await call("/api/selfbot/templates");
  check("قالب در فهرست دیده می‌شود", (result.data?.templates || []).some((item) => item.id === templateId));

  // 7. the job queue: enqueue, claim, report
  result = await call("/api/selfbot/send", {
    method: "POST",
    body: { chat_id: "123456789", text: "سلام از پنل" },
  });
  check("ارسال دستی در صف می‌نشیند", result.status === 200 && result.data?.id > 0);
  const jobId = result.data?.id || 0;

  result = await call("/api/selfbot/engine/jobs/next", { method: "POST", token: vars.ENGINE_TOKEN });
  check(
    "موتور کار در صف را برمی‌دارد",
    result.data?.job?.id === jobId && result.data?.job?.kind === "send_message"
  );
  check(
    "محتوای کار درست منتقل می‌شود",
    result.data?.job?.payload?.chat_id === "123456789" &&
      result.data?.job?.payload?.text === "سلام از پنل"
  );

  result = await call("/api/selfbot/engine/jobs/next", { method: "POST", token: vars.ENGINE_TOKEN });
  check("کار برداشته‌شده دوباره تحویل داده نمی‌شود", result.data?.job === null);

  result = await call(`/api/selfbot/engine/jobs/${jobId}/result`, {
    method: "POST",
    token: vars.ENGINE_TOKEN,
    body: { ok: true, detail: "sent" },
  });
  check("گزارش نتیجه پذیرفته می‌شود", result.status === 200);

  result = await call("/api/selfbot/overview");
  check("کار تمام‌شده دیگر در صف نیست", result.data?.counts?.jobsPending === 0);

  // 8. invalid chat id is rejected
  result = await call("/api/selfbot/send", {
    method: "POST",
    body: { chat_id: "not a chat", text: "سلام" },
  });
  check("شناسهٔ گفتگوی نامعتبر رد می‌شود", result.status === 400, `status=${result.status}`);

  // 9. forward rules need a real destination
  result = await call("/api/selfbot/rules", {
    method: "POST",
    body: { name: "بازفرست", match_type: "keyword", pattern: "فاکتور", action: "forward" },
  });
  check("بازفرست بدون مقصد رد می‌شود", result.status === 400, `status=${result.status}`);

  result = await call("/api/selfbot/rules", {
    method: "POST",
    body: {
      name: "بازفرست فاکتور",
      match_type: "keyword",
      pattern: "فاکتور",
      action: "forward",
      forward_to: "@myarchive",
    },
  });
  check("بازفرست با مقصد ذخیره می‌شود", result.status === 200 && result.data?.id > 0);
  const forwardRuleId = result.data?.id || 0;
  result = await call("/api/selfbot/engine/rules", { token: vars.ENGINE_TOKEN });
  const forwardRule = (result.data?.rules || []).find((item) => item.id === forwardRuleId);
  check("مقصد بازفرست به موتور می‌رسد", forwardRule?.forward_to === "@myarchive");

  // 10. a job left behind by a disconnected engine is recovered
  result = await call("/api/selfbot/send", {
    method: "POST",
    body: { chat_id: "555", text: "پیام بازیابی" },
  });
  const staleJobId = result.data?.id || 0;
  await call("/api/selfbot/engine/jobs/next", { method: "POST", token: vars.ENGINE_TOKEN });
  await env.DB.prepare("UPDATE selfbot_jobs SET updated_at = ? WHERE id = ?")
    .bind(Date.now() - 600_000, staleJobId)
    .run();
  result = await call("/api/selfbot/engine/jobs/next", { method: "POST", token: vars.ENGINE_TOKEN });
  check("کار نیمه‌کارهٔ موتور قطع‌شده دوباره تحویل داده می‌شود", result.data?.job?.id === staleJobId);

  let recovered = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await env.DB.prepare(
      "UPDATE selfbot_jobs SET updated_at = ? WHERE id = ? AND status = 'running'"
    )
      .bind(Date.now() - 600_000, staleJobId)
      .run();
    const next = await call("/api/selfbot/engine/jobs/next", {
      method: "POST",
      token: vars.ENGINE_TOKEN,
    });
    recovered = next.data?.job || null;
    if (!recovered) break;
  }
  check("پس از سه تلاش، کار رهاشده ناموفق اعلام می‌شود", recovered === null);
  result = await call("/api/selfbot/overview");
  check("کار رهاشده در شمار ناموفق‌ها می‌آید", (result.data?.counts?.jobsFailed || 0) >= 1);

  // 11. scheduled sends wait in the same queue until their time
  result = await call("/api/selfbot/send", {
    method: "POST",
    body: { chat_id: "777", text: "پیام زمان‌بندی‌شده", scheduled_at: Date.now() - 60_000 },
  });
  check("زمان گذشته رد می‌شود", result.status === 400, `status=${result.status}`);

  result = await call("/api/selfbot/send", {
    method: "POST",
    body: {
      chat_id: "777",
      text: "پیام زمان‌بندی‌شده",
      scheduled_at: Date.now() + 400 * 24 * 60 * 60 * 1000,
    },
  });
  check("زمان بیش از یک سال آینده رد می‌شود", result.status === 400, `status=${result.status}`);

  const dueAt = Date.now() + 10 * 60_000;
  result = await call("/api/selfbot/send", {
    method: "POST",
    body: {
      chat_id: "777",
      text: "پیام زمان‌بندی‌شده",
      scheduled_at: new Date(dueAt).toISOString(),
    },
  });
  check(
    "ارسال زمان‌بندی‌شده در صف می‌نشیند",
    result.status === 200 && result.data?.scheduled === true,
    `status=${result.status}`
  );
  check(
    "زمان ذخیره‌شده با زمان درخواست یکی است",
    Math.abs((result.data?.run_at || 0) - dueAt) < 2_000,
    `run_at=${result.data?.run_at}`
  );
  const scheduledJobId = result.data?.id || 0;

  result = await call("/api/selfbot/overview");
  check("کار زمان‌بندی‌شده در نمای کلی شمرده می‌شود", result.data?.counts?.jobsScheduled === 1);
  check("نزدیک‌ترین زمان ارسال در نمای کلی می‌آید", (result.data?.nextScheduledAt || 0) > Date.now());

  result = await call("/api/selfbot/engine/jobs/next", { method: "POST", token: vars.ENGINE_TOKEN });
  check("موتور کار زمان‌بندی‌شدهٔ نرسیده را برنمی‌دارد", result.data?.job === null, JSON.stringify(result.data));

  await env.DB.prepare("UPDATE selfbot_jobs SET run_at = ? WHERE id = ?")
    .bind(Date.now() - 1_000, scheduledJobId)
    .run();
  result = await call("/api/selfbot/engine/jobs/next", { method: "POST", token: vars.ENGINE_TOKEN });
  check("موتور کار رسیده را برمی‌دارد", result.data?.job?.id === scheduledJobId, JSON.stringify(result.data));
  check(
    "محتوای کار زمان‌بندی‌شده درست منتقل می‌شود",
    result.data?.job?.payload?.chat_id === "777" && result.data?.job?.payload?.text === "پیام زمان‌بندی‌شده"
  );
  await call(`/api/selfbot/engine/jobs/${scheduledJobId}/result`, {
    method: "POST",
    token: vars.ENGINE_TOKEN,
    body: { ok: true, detail: "sent" },
  });

  // 12. panel routes stay closed on the public paths
  const panel = await worker.fetch(new Request(`${base}/p/${vars.PANEL_SECRET}/selfbot`), env);
  check("مسیر پنل سلف‌بات صفحه را می‌دهد یا ۵۰۳ ساخت است", [200, 503].includes(panel.status), `status=${panel.status}`);
  const guard = await worker.fetch(new Request(`${base}/selfbot.html`), env);
  check("selfbot.html مستقیم بسته است", guard.status === 404, `status=${guard.status}`);

  db.close();
})();

await run;
if (failures) {
  console.error(`\n${failures} تست ناموفق بود.`);
  process.exit(1);
}
console.log("\nهمهٔ تست‌های سلف‌بات موفق بودند.");
