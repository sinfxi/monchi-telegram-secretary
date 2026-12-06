/**
 * Who the secretary answers: everyone, only approved contacts, never a blocked
 * one — set from the panel API and from /scope, /approve, /block in the chat.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "reply-scope-password",
  PANEL_SECRET: "replyscopetest1",
  SESSION_SECRET: "reply-scope-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
};
const { env } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
let cookie = "";
let failures = 0;
const sends = [];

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
  if (method === "sendMessage") sends.push(body);
  let result = true;
  if (method === "getMe") result = { id: 9, is_bot: true, username: "scope_bot" };
  if (method === "getWebhookInfo") result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  if (method === "sendMessage") result = { message_id: sends.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}${extra ? ` — ${extra}` : ""}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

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

const saveSettings = (settings) => json("/api/admin/settings", { method: "PUT", body: { settings } });
const privateMessage = (updateId, chatId, text, fromId = chatId, from = {}) => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    from: { id: fromId, is_bot: false, first_name: "Guest", ...from },
    chat: { id: chatId, type: "private" },
    date: Math.floor(Date.now() / 1000),
    text,
  },
});
const sentTo = (chatId) => sends.filter((item) => Number(item.chat_id) === Number(chatId));
const contactRow = (chatId) =>
  env.DB.prepare("SELECT blocked, approved FROM contacts WHERE chat_id = ?").bind(chatId).first();

console.log("منشی — چه کسی پاسخ بگیرد\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
  withCookie: false,
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200);

// A keyword rule answers on every matching message, so the only question is
// whether any answer goes out at all (the away message is rate-limited to once
// per six hours and would hide later messages).
result = await saveSettings({
  admin_chat_id: "900",
  subscription_enforcement: "0",
  secretary_enabled: "1",
  feature_auto_reply: "1",
  feature_cooldown: "0",
  work_hours: Array.from({ length: 7 }, () => ({ on: true, from: "00:00", to: "23:59" })),
});
check("تنظیمات ذخیره شد", result.response.status === 200, String(result.data?.message || ""));
check("حالت پیش‌فرض «همه» است", result.data?.settings?.reply_scope === "all", String(result.data?.settings?.reply_scope));

result = await json("/api/admin/rules", {
  method: "POST",
  body: { name: "سلام", keywords: ["سلام"], match_type: "any", reply: "پاسخ خودکار تست", enabled: true },
});
check("قاعدهٔ آزمایش ساخته شد", result.response.status === 200, String(result.data?.message || ""));

result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) => call(webhookPath, { method: "POST", body: update });

/* 1. default mode answers a stranger */
await post(privateMessage(101, 7001, "سلام"));
check("در حالت «همه» غریبه پاسخ می‌گیرد", sentTo(7001).length === 1, `${sentTo(7001).length} پیام`);

/* 2. approved-only mode stays silent for a contact nobody approved */
await saveSettings({ reply_scope: "approved" });
await post(privateMessage(102, 7001, "سلام دوباره"));
check("در حالت «تأییدشده‌ها» پاسخ نمی‌دهد", sentTo(7001).length === 1, `${sentTo(7001).length} پیام`);
result = await json("/api/admin/contacts");
const pending = (result.data?.contacts || []).find((item) => Number(item.chatId) === 7001);
check("مخاطب در لیست با وضعیت تأییدنشده است", pending && pending.approved === false);

/* 3. approving from the panel opens the door */
result = await json("/api/admin/contacts/7001/approve", { method: "POST", body: { approved: true } });
check("تأیید از پنل ذخیره می‌شود", result.response.status === 200 && result.data?.approved === true);
await post(privateMessage(103, 7001, "سلام سوم"));
check("مخاطب تأییدشده پاسخ می‌گیرد", sentTo(7001).length === 2, `${sentTo(7001).length} پیام`);

/* 4. a blocked contact never gets an answer, even when approved */
result = await json("/api/admin/contacts/7001/block", { method: "POST", body: { blocked: true } });
check("مسدودسازی ذخیره می‌شود", result.response.status === 200);
await post(privateMessage(104, 7001, "سلام چهارم"));
check("مخاطب مسدود پاسخ نمی‌گیرد", sentTo(7001).length === 2, `${sentTo(7001).length} پیام`);

/* 5. the owner can do the same from the chat */
await post(privateMessage(105, 900, "/unblock 7001", 900));
let row = await contactRow(7001);
check("دستور /unblock واقعاً رفع مسدودی می‌کند", row && Number(row.blocked) === 0, JSON.stringify(row));
await post(privateMessage(106, 7001, "سلام پنجم"));
check("پس از /unblock پاسخ می‌گیرد", sentTo(7001).length === 3, `${sentTo(7001).length} پیام`);

await post(privateMessage(107, 900, "/unapprove 7001", 900));
row = await contactRow(7001);
check("دستور /unapprove تأیید را برمی‌دارد", row && Number(row.approved) === 0, JSON.stringify(row));
await post(privateMessage(108, 7001, "سلام ششم"));
check("بدون تأیید دوباره ساکت است", sentTo(7001).length === 3, `${sentTo(7001).length} پیام`);

await post(privateMessage(109, 900, "/approve 7001", 900));
row = await contactRow(7001);
check("دستور /approve تأیید می‌کند", row && Number(row.approved) === 1, JSON.stringify(row));

await post(privateMessage(110, 900, "/block 7001", 900));
row = await contactRow(7001);
check("دستور /block واقعاً مسدود می‌کند", row && Number(row.blocked) === 1, JSON.stringify(row));

/* 6. blocking a stranger works without an existing contact row */
await post(privateMessage(111, 900, "/block 7002", 900));
row = await contactRow(7002);
check("مسدودکردن یک شناسهٔ ناشناس هم ثبت می‌شود", row && Number(row.blocked) === 1, JSON.stringify(row));

/* 7. one switch turns the whole policy off again */
await post(privateMessage(112, 900, "/scope all", 900));
result = await json("/api/admin/settings");
check("دستور /scope همه را برمی‌گرداند", result.data?.settings?.reply_scope === "all", String(result.data?.settings?.reply_scope));
await post(privateMessage(113, 7003, "سلام هفتم"));
check("در حالت «همه» مخاطب تأییدنشده هم پاسخ می‌گیرد", sentTo(7003).length === 1, `${sentTo(7003).length} پیام`);

/* 8. a nonsense value is rejected instead of silently stored */
result = await saveSettings({ reply_scope: "sometimes" });
check("مقدار نامعتبر رد می‌شود", result.response.status === 400, `status=${result.response.status}`);

console.log(failures === 0 ? "\nهمهٔ تست‌های «چه کسی پاسخ بگیرد» موفق بودند." : `\n${failures} تست ناموفق.`);
globalThis.fetch = originalFetch;
process.exit(failures === 0 ? 0 : 1);
