/**
 * End-to-end smoke test of the Worker: auth, panel serving, settings,
 * Telegram webhook, auto-replies, working hours, replies and audit.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "test-password",
  PANEL_SECRET: "testpanel123",
  SESSION_SECRET: "test-session-secret",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
let cookie = "";
let failures = 0;

function check(name, condition, extra = "") {
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function call(path, { method = "GET", body, headers = {}, useCookie = true } = {}) {
  const init = { method, headers: { ...headers } };
  // Telegram always echoes setWebhook's secret_token in this header, and the
  // Worker now requires it, so tests send it the way the real API does.
  if (path.startsWith("/api/tg/") && !init.headers["x-telegram-bot-api-secret-token"]) {
    init.headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
  }
  if (useCookie && cookie) init.headers.cookie = cookie;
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

const update = (id, chatId, text, name = "سارا", username = "sara") => ({
  update_id: id,
  message: {
    message_id: id * 10,
    from: { id: chatId, is_bot: false, first_name: name, username },
    chat: { id: chatId, type: "private" },
    date: Math.floor(Date.now() / 1000),
    text,
  },
});

console.log("منشی — smoke test\n");

/* public + secrets */
let response = await call("/", { useCookie: false });
let html = await response.text();
check("صفحه عمومی سرو می‌شود", response.status === 200 && html.includes("منشی"));

response = await call("/admin.html", { useCookie: false });
check("admin.html مستقیم مسدود است", response.status === 404);

response = await call("/p/wrong-secret", { useCookie: false });
check("مسیر اشتباه پنل 404 است", response.status === 404);

response = await call("/p/testpanel123", { useCookie: false });
html = await response.text();
check("پنل روی مسیر مخفی سرو می‌شود", response.status === 200 && html.includes("ورود به پنل خصوصی"));

response = await call("/api/admin/overview", { useCookie: false });
check("درخواست بدون نشست 401 است", response.status === 401);

/* login */
let result = await json("/api/auth/login", { method: "POST", body: { password: "wrong" } });
check("رمز اشتباه رد می‌شود", result.response.status === 401);

result = await json("/api/auth/login", { method: "POST", body: { password: vars.ADMIN_PASSWORD } });
check("ورود با رمز درست", result.response.status === 200);
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("کوکی نشست صادر می‌شود", cookie.startsWith("monchi_session="));

result = await json("/api/admin/overview");
check("داشبورد با نشست باز می‌شود", result.response.status === 200 && result.data.stats.contacts === 0);

/* connect (simulation, no bot token) */
result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookUrl = result.data?.webhookUrl || "";
const webhookPath = webhookUrl.replace(base, "");
check("اتصال در حالت آزمایشی ثبت می‌شود", result.response.status === 200 && result.data.simulated === true);
check("مسیر وبهوک ساخته می‌شود", /^\/api\/tg\/[a-f0-9]{48}$/.test(webhookPath), webhookPath);

result = await json("/api/admin/overview");
check(
  "وبهوک بدون توکن «ثبت‌شده» گزارش نمی‌شود",
  result.data.status.webhookConfigured === false && result.data.status.webhookSimulated === true
);

response = await call("/api/tg/deadbeefdeadbeef", {
  method: "POST",
  body: update(1, 1, "hi"),
  useCookie: false,
});
check("وبهوک با کلید اشتباه 404 است", response.status === 404);

response = await worker.fetch(
  new Request(`${base}${webhookPath}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(update(9, 1, "سلام")),
  }),
  env
);
check("وبهوک بدون هدر secret رد می‌شود", response.status === 401);

/* first contact */
response = await call(webhookPath, { method: "POST", body: update(1, 555, "سلام، قیمت اشتراک چنده؟"), useCookie: false });
check("وبهوک پیام را می‌پذیرد", response.status === 200);

result = await json("/api/admin/conversations");
check("مخاطب ساخته می‌شود", result.data.conversations.length === 1 && result.data.conversations[0].chatId === 555);

/* rule */
result = await json("/api/admin/rules", {
  method: "POST",
  body: {
    name: "قیمت",
    keywords: ["قیمت", "تعرفه"],
    match_type: "contains",
    reply: "تعرفه از ۲۵۰ هزار تومان شروع می‌شود.",
    enabled: true,
    priority: 10,
  },
});
check("قاعده ساخته می‌شود", result.response.status === 200);

response = await call(webhookPath, { method: "POST", body: update(2, 555, "قیمت چنده؟"), useCookie: false });
check("پیام دوم پذیرفته می‌شود", response.status === 200);

result = await json("/api/admin/rules");
const ruleId = result.data.rules[0].id;
check("قاعده یک‌بار اجرا شده", Number(result.data.rules[0].hits) === 1, JSON.stringify(result.data));

await json(`/api/admin/rules/${ruleId}`, { method: "PUT", body: { enabled: false } });
result = await json("/api/admin/rules");
const toggledKeywords = JSON.parse(result.data.rules[0].keywords);
check(
  "تغییر وضعیت قاعده، کلیدواژه‌ها را خراب نمی‌کند",
  Array.isArray(toggledKeywords) && toggledKeywords.includes("قیمت")
);
await json(`/api/admin/rules/${ruleId}`, { method: "PUT", body: { enabled: true } });

result = await json("/api/admin/conversations/555/messages");
const autoReply = result.data.messages.filter((message) => message.direction === "auto").at(-1);
check("پاسخ خودکار ذخیره شده", autoReply?.text === "تعرفه از ۲۵۰ هزار تومان شروع می‌شود.", autoReply?.text);
const beforeDedupe = result.data.messages.length;

/* duplicate telegram update is ignored */
await call(webhookPath, { method: "POST", body: update(2, 555, "قیمت چنده؟"), useCookie: false });
result = await json("/api/admin/conversations/555/messages");
check("آپدیت تکراری نادیده گرفته می‌شود", result.data.messages.length === beforeDedupe);

/* manual reply */
result = await json("/api/admin/conversations/555/reply", { method: "POST", body: { text: "سلام سارا، پاسخ دستی" } });
check("پاسخ دستی ثبت می‌شود", result.response.status === 200 && result.data.simulated === true);
result = await json("/api/admin/conversations/555/messages");
check("پاسخ دستی در گفتگو هست", result.data.messages.at(-1)?.text === "سلام سارا، پاسخ دستی");

/* settings + away */
result = await json("/api/admin/settings", {
  method: "PUT",
  body: {
    settings: {
      secretary_enabled: "1",
      notify_admin: "1",
      away_until: "0",
      away_message: "الان خارج از ساعات کاری‌ام.",
      work_hours: Array.from({ length: 7 }, () => ({ on: false, from: "09:00", to: "17:00" })),
    },
  },
});
check("تنظیمات ساعات کاری ذخیره می‌شود", result.response.status === 200);

await call(webhookPath, { method: "POST", body: update(3, 777, "فردا باز هستید؟", "رضا", "reza"), useCookie: false });
result = await json("/api/admin/conversations/777/messages");
check("خارج از ساعت، پیام سکوت ارسال می‌شود", result.data.messages.at(-1)?.text === "الان خارج از ساعات کاری‌ام.");

/* inside hours */
await json("/api/admin/settings", {
  method: "PUT",
  body: {
    settings: {
      work_hours: Array.from({ length: 7 }, () => ({ on: true, from: "00:00", to: "23:59" })),
    },
  },
});
await call(webhookPath, { method: "POST", body: update(4, 888, "سلام", "مینا", "mina"), useCookie: false });
result = await json("/api/admin/conversations/888/messages");
check("داخل ساعت، تأیید دریافت ارسال می‌شود", result.data.messages.at(-1)?.text.includes("دریافت شد"));

/* overview */
result = await json("/api/admin/overview");
check("آمار مخاطبین درست است", result.data.stats.contacts === 3, JSON.stringify(result.data.stats));
check("وضعیت ساعات کاری باز است", result.data.status.withinHours === true);
check("سری زمانی هفت‌روزه برگشت", result.data.series.length === 7);

/* analytics */
result = await json("/api/admin/analytics");
check(
  "آمار تحلیلی با بازهٔ پیش‌فرض برمی‌گردد",
  result.response.status === 200 &&
    result.data.stats.contacts === 3 &&
    result.data.series.daily.length === 7 &&
    result.data.stats.incoming > 0,
  JSON.stringify(result.data.stats)
);
check(
  "آمار تحلیلی آخرین فعالیت‌ها و بازه را گزارش می‌کند",
  result.data.recent.some((event) => event.action === "auth.login") &&
    result.data.range.days === 7 &&
    result.data.series.daily.every((row) => typeof row.incoming === "number")
);
const today = new Date().toISOString().slice(0, 10);
const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
result = await json(`/api/admin/analytics?from=${tomorrow}&to=${today}`);
check("بازهٔ معکوس آمار رد می‌شود", result.response.status === 400);
response = await call("/api/admin/analytics/export?format=csv");
const analyticsCsv = await response.text();
check(
  "خروجی CSV آمار با سرستون ساخته می‌شود",
  response.status === 200 && analyticsCsv.includes("section") && analyticsCsv.includes("stats")
);
result = await json("/api/admin/analytics/export?format=json");
check(
  "خروجی JSON آمار ساخته می‌شود",
  result.response.status === 200 && result.data.stats.contacts === 3
);

/* origin protection */
result = await json("/api/admin/settings", {
  method: "PUT",
  body: { settings: { secretary_enabled: "0" } },
  headers: { origin: "https://evil.example" },
});
check("درخواست با Origin بیگانه رد می‌شود", result.response.status === 403);

/* export */
response = await call("/api/admin/export?format=csv");
const csvBytes = new Uint8Array(await response.arrayBuffer());
const csv = new TextDecoder().decode(csvBytes);
check(
  "خروجی CSV با BOM و سرستون ساخته می‌شود",
  response.status === 200 &&
    csvBytes[0] === 0xef &&
    csvBytes[1] === 0xbb &&
    csvBytes[2] === 0xbf &&
    csv.includes("chat_id") &&
    csv.includes("555")
);
result = await json("/api/admin/export?format=json");
check("خروجی JSON ساخته می‌شود", result.response.status === 200 && result.data.contacts.length === 3);
result = await json("/api/admin/export?format=xml");
check("فرمت ناشناختهٔ خروجی رد می‌شود", result.response.status === 400);

/* audit + logout */
result = await json("/api/admin/audit");
check("رویدادها ثبت شده‌اند", result.data.events.some((event) => event.action === "auth.login"));

await call("/api/auth/logout", { method: "POST" });
result = await json("/api/admin/overview");
check("پس از خروج، نشست باطل است", result.response.status === 401);

db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌ها موفق"}`);
process.exit(failures ? 1 : 0);
