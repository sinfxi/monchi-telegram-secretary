/**
 * Profiles (multi-connection), canned replies and contact deletion test.
 * Real Worker code, in-memory D1, no Telegram network calls.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "profiles-test-password",
  PANEL_SECRET: "profilestest123",
  SESSION_SECRET: "profiles-test-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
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

async function call(path, { method = "GET", body, withCookie = true } = {}) {
  const headers = {};
  if (withCookie && cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  return worker.fetch(new Request(`${base}${path}`, { method, headers, body: payload }), env);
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

console.log("منشی — profiles / templates / contact delete test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
  withCookie: false,
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200 && cookie.includes("monchi_session"));

/* profiles endpoint requires auth */
result = await json("/api/admin/profiles", { withCookie: false });
check("پروفایل‌ها بدون نشست ۴۰۱ است", result.response.status === 401);

/* seed one business connection + one contact with messages */
const now = Date.now();
await env.DB.prepare(
  `INSERT INTO business_connections
     (id, bot_id, user_id, user_chat_id, user_name, username, is_enabled, can_reply, rights_json, connected_at, updated_at, last_checked_at, check_error)
   VALUES ('conn-test-1', 'main', 500, 500, 'Profiles Test', 'profiles_test', 1, 1, '{}', ?, ?, 0, '')`
)
  .bind(now, now)
  .run();
await env.DB.prepare(
  `INSERT INTO contacts
     (chat_id, username, first_name, last_name, business_connection_id, msg_count, unread, blocked, last_away_at, last_ack_at, first_seen, last_seen, bot_id, tags, note)
   VALUES (9001, 'delete_me', 'حذف', 'شدنی', 'conn-test-1', 2, 1, 0, 0, 0, ?, ?, 'main', 'تست,حذف', 'یادداشت')`
)
  .bind(now, now)
  .run();
await env.DB.prepare(
  "INSERT INTO messages (chat_id, direction, text, status, bot_id, media_type, created_at) VALUES (9001, 'in', 'سلام', 'sent', 'main', 'text', ?)"
)
  .bind(now)
  .run();
await env.DB.prepare(
  "INSERT INTO messages (chat_id, direction, text, status, bot_id, media_type, created_at) VALUES (9001, 'out', 'پاسخ', 'sent', 'main', 'text', ?)"
)
  .bind(now)
  .run();

result = await json("/api/admin/profiles");
check("فهرست پروفایل‌ها برمی‌گردد", result.response.status === 200 && Array.isArray(result.data?.connections));
const connection = (result.data?.connections || []).find((item) => item.id === "conn-test-1");
check("اتصال Business در پروفایل‌ها دیده می‌شود", Boolean(connection));
check("نام و یوزرنیم اتصال درست است", connection?.user_name === "Profiles Test" && connection?.username === "profiles_test");

result = await json("/api/admin/profiles/conn-test-1/state", {
  method: "POST",
  body: { enabled: false },
});
check("خاموش‌کردن پاسخ پروفایل انجام می‌شود", result.response.status === 200 && result.data?.enabled === false);
result = await json("/api/admin/profiles");
check(
  "وضعیت خاموش پروفایل ذخیره می‌شود",
  (result.data?.connections || []).some((item) => item.id === "conn-test-1" && Number(item.is_enabled) === 0)
);
await json("/api/admin/profiles/conn-test-1/state", { method: "POST", body: { enabled: true } });
result = await json("/api/admin/profiles");
check(
  "روشن‌کردن دوبارهٔ پروفایل ذخیره می‌شود",
  (result.data?.connections || []).some((item) => item.id === "conn-test-1" && Number(item.is_enabled) === 1)
);

/* canned replies: create, update, use counter, delete */
result = await json("/api/admin/templates", {
  method: "POST",
  body: { title: "قالب تست", body: "سلام {name}" },
});
const templateId = result.data?.id;
check("ساخت قالب پاسخ انجام می‌شود", result.response.status === 200 && Number(templateId) > 0);

result = await json(`/api/admin/templates/${templateId}`, {
  method: "PUT",
  body: { title: "قالب ویرایش‌شده", body: "سلام {name} از {date}" },
});
check("ویرایش قالب پاسخ انجام می‌شود", result.response.status === 200);

result = await json(`/api/admin/templates/${templateId}/use`, { method: "POST" });
check("استفاده از قالب شمارش می‌شود", result.response.status === 200 && result.data?.uses === 1);
check("متن شخصی‌سازی‌شدهٔ قالب برمی‌گردد", String(result.data?.template?.body || "").includes("{date}"));
result = await json("/api/admin/templates");
const template = (result.data?.templates || []).find((item) => Number(item.id) === Number(templateId));
check("قالب ویرایش‌شده در فهرست است", template?.title === "قالب ویرایش‌شده" && Number(template?.uses) === 1);

result = await json(`/api/admin/templates/${templateId}`, { method: "DELETE" });
check("حذف قالب پاسخ انجام می‌شود", result.response.status === 200);
result = await json("/api/admin/templates");
check(
  "قالب حذف‌شده دیگر در فهرست نیست",
  !(result.data?.templates || []).some((item) => Number(item.id) === Number(templateId))
);

/* contact deletion removes messages too */
result = await json("/api/admin/contacts/9001", { method: "DELETE" });
check("حذف مخاطب انجام می‌شود", result.response.status === 200);
result = await json("/api/admin/contacts");
check(
  "مخاطب حذف‌شده در فهرست نیست",
  !(result.data?.contacts || []).some((item) => Number(item.chatId) === 9001)
);
const messagesLeft = await env.DB.prepare("SELECT COUNT(*) AS c FROM messages WHERE chat_id = 9001").first();
check("پیام‌های مخاطب حذف‌شده هم پاک می‌شوند", Number(messagesLeft?.c || 0) === 0);
result = await json("/api/admin/contacts/999999", { method: "DELETE" });
check("حذف مخاطب ناموجود ۴۰۴ می‌دهد", result.response.status === 404);

result = await json("/api/admin/profiles/unknown-connection/state", {
  method: "POST",
  body: { enabled: false },
});
check("وضعیت پروفایل ناموجود ۴۰۴ می‌دهد", result.response.status === 404);

result = await json("/api/admin/audit");
const actions = (result.data?.events || []).map((event) => event.action);
check("تغییر پروفایل در رویدادها ثبت می‌شود", actions.includes("business.profile"));
check("حذف مخاطب در رویدادها ثبت می‌شود", actions.includes("contact.delete"));
check("استفاده و حذف قالب در رویدادها ثبت می‌شود", actions.includes("template.use") && actions.includes("template.delete"));

db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همهٔ تست‌های پروفایل، قالب و حذف مخاطب موفق بودند."}`);
process.exit(failures ? 1 : 0);
