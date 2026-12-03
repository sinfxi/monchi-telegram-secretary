/**
 * Subscription gate, chat cleanup and engagement feature test.
 * Real Worker code with only the Telegram network boundary mocked.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "features-test-password",
  PANEL_SECRET: "featurestest123",
  SESSION_SECRET: "features-test-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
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
  if (method === "getMe") result = { id: 9, is_bot: true, username: "features_bot" };
  if (method === "getWebhookInfo") {
    result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  }
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
const sends = () => calls.filter((item) => item.method === "sendMessage");
const leaves = () => calls.filter((item) => item.method === "leaveChat");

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

console.log("منشی — features test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];

/* settings round-trip for the new keys */
result = await json("/api/admin/settings", {
  method: "PUT",
  body: {
    settings: {
      admin_chat_id: "900",
      subscription_enforcement: "1",
      reply_cooldown_sec: "45",
      feature_auto_tag: "1",
      auto_tag_rules: "ساعت|پشتیبانی\nقیمت|خرید",
      feature_lead_capture: "1",
      feature_followup: "1",
      followup_hours: "12",
      feature_holidays: "1",
      holiday_dates: "2026-03-21",
      notify_quiet_hours: "1",
      quiet_from: "23:30",
      quiet_to: "07:30",
      feature_digest: "1",
      digest_hour: "20",
      cleanup_days: "30",
      cleanup_scope: "both",
      cleanup_mode: "preview",
      work_hours: Array.from({ length: 7 }, () => ({ on: true, from: "00:00", to: "23:59" })),
    },
  },
});
check("تنظیمات جدید ذخیره می‌شود", result.response.status === 200, String(result.data?.message || ""));
check(
  "کلیدواژه‌های برچسب خودکار برمی‌گردد",
  String(result.data?.settings?.auto_tag_rules || "").includes("ساعت|پشتیبانی")
);
check("بازهٔ ضد تکرار ذخیره می‌شود", result.data?.settings?.reply_cooldown_sec === "45");
check("ساعت خلاصهٔ روزانه ذخیره می‌شود", result.data?.settings?.digest_hour === "20");

/* seeded customer + bot webhook */
const now = Date.now();
await env.DB.prepare(
  "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, expires_at, session_epoch, note, created_at, last_login, telegram_chat_id, notify_telegram) VALUES ('feat', 'Feature', 'x', 'pro', 'active', 0, 5, ?, 0, '', ?, 0, '700', 1)"
)
  .bind(now + 30 * 86400_000, now)
  .run();
result = await json("/api/admin/subscriptions");
check("فهرست اشتراک‌ها برمی‌گردد", result.data?.customers?.length === 1);
check("مشتری با اعتبار فعال قفل نیست", result.data?.customers?.[0]?.locked === false);

result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) =>
  call(webhookPath, { method: "POST", body: update });

await json("/api/admin/rules", {
  method: "POST",
  body: { name: "ساعت", keywords: ["ساعت"], match_type: "contains", reply: "۹ تا ۱۷", enabled: true, priority: 1 },
});

const message = (updateId, chatId, text) => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    from: { id: chatId, is_bot: false, first_name: "User" },
    chat: { id: chatId, type: "private", first_name: "User" },
    date: Math.floor(Date.now() / 1000),
    text,
  },
});

/* an active plan answers */
await post(message(1, 700, "ساعت کاری چنده؟"));
check("اشتراک فعال پاسخ خودکار می‌گیرد", sends().some((item) => item.body.chat_id === 700 && item.body.text === "۹ تا ۱۷"));

result = await json("/api/admin/contacts");
check(
  "برچسب خودکار روی مخاطب نشسته",
  JSON.stringify(result.data).includes("پشتیبانی")
);

await post(message(2, 700, "شماره من 09121234567 هست"));
result = await json("/api/admin/leads");
check("شمارهٔ تماس به سرنخ‌ها اضافه شد", JSON.stringify(result.data).includes("09121234567"));

/* expired plan stops everything */
result = await json("/api/admin/customers/1/subscription", { method: "POST", body: { action: "stop" } });
check("توقف دستی اشتراک کار می‌کند", result.data?.customers?.[0]?.locked === true);
const beforeStop = sends().length;
await post(message(3, 700, "ساعت کاری چنده؟"));
const stopSends = sends().slice(beforeStop);
check(
  "اشتراک متوقف، پاسخ قاعده را قطع می‌کند",
  stopSends.length > 0 && stopSends.every((item) => item.body.text !== "۹ تا ۱۷"),
  JSON.stringify(stopSends.map((item) => item.body.text))
);
check("ترمز با پیام اطلاع‌رسانی همراه است", stopSends.some((item) => item.body.text.includes("اشتراک")));

/* renewal restores it */
result = await json("/api/admin/customers/1/subscription", { method: "POST", body: { action: "renew", months: 1 } });
check("تمدید یک‌ماهه کار می‌کند", result.data?.customers?.[0]?.locked === false);
const beforeRenew = sends().length;
await post(message(4, 700, "ساعت کاری چنده؟"));
check(
  "پس از تمدید ربات دوباره جواب می‌دهد",
  sends().slice(beforeRenew).some((item) => item.body.text === "۹ تا ۱۷")
);

/* urgent escalation goes to the admin chat */
const beforeUrgent = sends().length;
await post(message(5, 701, "می‌خوام شکایت کنم"));
check(
  "کلیدواژهٔ فوری به مدیر هشدار می‌دهد",
  sends().slice(beforeUrgent).some((item) => item.body.chat_id === 900 && item.body.text.includes("🚨"))
);

/* bot_chats tracking + cleanup */
await post({
  update_id: 10,
  my_chat_member: {
    chat: { id: -1001234567890, title: "Old Group", type: "supergroup" },
    new_chat_member: { status: "member", user: { id: 9, is_bot: true } },
    from: { id: 700, is_bot: false, first_name: "User" },
    date: Math.floor(Date.now() / 1000),
  },
});
result = await json("/api/admin/chats");
check("گروهی که ربات در آن است ثبت می‌شود", result.data?.chats?.length === 1);
check("چت تازه فعالیت‌دار است", result.data?.chats?.[0]?.status === "active");

await env.DB.prepare("UPDATE bot_chats SET last_activity_at = ? WHERE chat_id = ?")
  .bind(Date.now() - 45 * 86400_000, "-1001234567890")
  .run();
result = await json("/api/admin/chats/cleanup", {
  method: "POST",
  body: { mode: "preview", days: 30, scope: "both" },
});
check("پیش‌نمایش چت بی‌استفاده را پیدا می‌کند", result.data?.candidates?.length === 1);
check("پیش‌نمایش هیچ چتی را حذف نمی‌کند", leaves().length === 0);

result = await json("/api/admin/chats/cleanup", {
  method: "POST",
  body: { mode: "run", days: 30, ids: ["-1001234567890"] },
});
check("خروج از چت انتخابی انجام می‌شود", result.data?.left?.length === 1 && leaves().length === 1);
result = await json("/api/admin/chats");
check("وضعیت چت پس از خروج ثبت می‌شود", result.data?.chats?.[0]?.status === "left");

result = await json("/api/admin/audit");
check(
  "قفل اشتراک و پاک‌سازی در رویدادها ثبت شده",
  (result.data?.events || []).some((event) => event.action === "subscription.blocked") &&
    (result.data?.events || []).some((event) => event.action === "chats.cleanup")
);

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های قابلیت‌ها موفق"}`);
process.exit(failures ? 1 : 0);
