/**
 * Keyword auto-delete test: a group/channel/Business message that contains one
 * of the configured keywords is deleted as soon as it arrives. Real Worker code
 * with only the Telegram network boundary mocked.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "keyword-test-password",
  PANEL_SECRET: "keywordtest123",
  SESSION_SECRET: "keyword-test-session",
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
  if (method === "getMe") result = { id: 9, is_bot: true, username: "keyword_bot" };
  if (method === "getWebhookInfo") {
    result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  }
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
const deletes = () => calls.filter((item) => item.method === "deleteMessage");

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

const saveSettings = (settings) =>
  json("/api/admin/settings", { method: "PUT", body: { settings } });

const groupMessage = (updateId, chatId, text, type = "supergroup") => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    from: { id: chatId + 5000, is_bot: false, first_name: "Member" },
    chat: { id: chatId, type, title: "Group" },
    date: Math.floor(Date.now() / 1000),
    text,
  },
});

console.log("منشی — keyword delete test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];

result = await saveSettings({
  admin_chat_id: "900",
  subscription_enforcement: "0",
  secretary_enabled: "0",
  feature_keyword_delete: "1",
  delete_keywords: "لینک, تبلیغ",
  work_hours: Array.from({ length: 7 }, () => ({ on: true, from: "00:00", to: "23:59" })),
});
check("کلیدواژه‌های حذف ذخیره می‌شوند", result.response.status === 200, String(result.data?.message || ""));
result = await json("/api/admin/settings");
check(
  "کلیدواژه‌های حذف برمی‌گردند",
  result.data?.settings?.delete_keywords === "لینک, تبلیغ" &&
    result.data?.settings?.feature_keyword_delete === "1",
  JSON.stringify(result.data?.settings?.delete_keywords)
);

result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) => call(webhookPath, { method: "POST", body: update });

await post(groupMessage(101, 500, "این لینک رو ببین"));
check(
  "پیام گروه با کلیدواژه همان لحظه پاک می‌شود",
  deletes().some((item) => item.body.chat_id === 500 && item.body.message_id === 101),
  JSON.stringify(calls.map((item) => item.method))
);

const beforePlain = deletes().length;
await post(groupMessage(102, 501, "سلام، خوبی؟"));
check("پیام بدون کلیدواژه پاک نمی‌شود", deletes().length === beforePlain);

const beforeArabic = deletes().length;
await post(groupMessage(103, 502, "اين لينك را ببين"));
check(
  "شکل عربی حروف (ي/ك) هم تشخیص داده می‌شود",
  deletes().length === beforeArabic + 1 &&
    deletes().some((item) => item.body.chat_id === 502 && item.body.message_id === 103)
);

const beforePartial = deletes().length;
await post(groupMessage(104, 503, "تبلیغاتتون عالیه"));
check(
  "کلمهٔ بخشی از متن هم حساس است",
  deletes().length === beforePartial + 1 &&
    deletes().some((item) => item.body.chat_id === 503 && item.body.message_id === 104)
);

// Whole-word mode: "=لینک" must not hit "لینکدونی", but must hit "لینک".
await saveSettings({ delete_keywords: "=لینک" });
const beforeExact = deletes().length;
await post(groupMessage(111, 510, "لینکدونی ما را ببین"));
check("حالت کل‌واژه، کلمهٔ بخشی را پاک نمی‌کند", deletes().length === beforeExact);
await post(groupMessage(112, 511, "این لینک را ببین"));
check(
  "حالت کل‌واژه، کلمهٔ تنها را پاک می‌کند",
  deletes().some((item) => item.body.chat_id === 511 && item.body.message_id === 112)
);

// A new keyword list (with a line break as separator) must apply at once.
await saveSettings({ delete_keywords: "لینک\nتبلیغ" });
const beforeNewline = deletes().length;
await post(groupMessage(113, 512, "فرصت تبلیغ داریم"));
check(
  "جداکنندهٔ خط‌جدید و کلیدواژهٔ تازه همان لحظه اثر می‌کند",
  deletes().length === beforeNewline + 1 &&
    deletes().some((item) => item.body.chat_id === 512 && item.body.message_id === 113)
);

// A caption on a photo is scanned too.
const beforeCaption = deletes().length;
await post({
  update_id: 114,
  message: {
    message_id: 114,
    from: { id: 5514, is_bot: false, first_name: "Member" },
    chat: { id: 513, type: "supergroup", title: "Group" },
    date: Math.floor(Date.now() / 1000),
    photo: [{ file_id: "photo-1", width: 320, height: 240 }],
    caption: "این لینک داخل کپشن است",
  },
});
check(
  "کپشن عکس هم بررسی می‌شود",
  deletes().length === beforeCaption + 1 &&
    deletes().some((item) => item.body.chat_id === 513 && item.body.message_id === 114)
);

// The name of a sent file is scanned.
const beforeFile = deletes().length;
await post({
  update_id: 115,
  message: {
    message_id: 115,
    from: { id: 5515, is_bot: false, first_name: "Member" },
    chat: { id: 514, type: "supergroup", title: "Group" },
    date: Math.floor(Date.now() / 1000),
    document: { file_id: "doc-1", file_name: "تبلیغ-ما.pdf", mime_type: "application/pdf" },
  },
});
check(
  "نام فایل ارسالی هم بررسی می‌شود",
  deletes().length === beforeFile + 1 &&
    deletes().some((item) => item.body.chat_id === 514 && item.body.message_id === 115)
);

// A link hidden behind plain words is scanned through its entity URL.
const beforeHidden = deletes().length;
await post({
  update_id: 116,
  message: {
    message_id: 116,
    from: { id: 5516, is_bot: false, first_name: "Member" },
    chat: { id: 515, type: "supergroup", title: "Group" },
    date: Math.floor(Date.now() / 1000),
    text: "روی این متن بزن",
    entities: [{ type: "text_link", offset: 0, length: 4, url: "https://spam.example/لینک" }],
  },
});
check(
  "لینکی که پشت متن پنهان شده هم گرفته می‌شود",
  deletes().length === beforeHidden + 1 &&
    deletes().some((item) => item.body.chat_id === 515 && item.body.message_id === 116)
);

// An edit that adds the keyword deletes the message as well.
const beforeEdited = deletes().length;
await post({
  update_id: 117,
  edited_message: {
    message_id: 117,
    from: { id: 5517, is_bot: false, first_name: "Member" },
    chat: { id: 516, type: "supergroup", title: "Group" },
    date: Math.floor(Date.now() / 1000),
    edit_date: Math.floor(Date.now() / 1000),
    text: "سلام، این لینک را ببین",
  },
});
check(
  "پیام ویرایش‌شده با کلیدواژه هم پاک می‌شود",
  deletes().length === beforeEdited + 1 &&
    deletes().some((item) => item.body.chat_id === 516 && item.body.message_id === 117)
);

// An edited Business message with the keyword is deleted on the owner's behalf.
await post({
  update_id: 118,
  edited_business_message: {
    message_id: 118,
    business_connection_id: "bc-keyword",
    from: { id: 518, is_bot: false, first_name: "Client" },
    chat: { id: 518, type: "private", first_name: "Client" },
    date: Math.floor(Date.now() / 1000),
    edit_date: Math.floor(Date.now() / 1000),
    text: "این لینک را ببین",
  },
});
check(
  "پیام Business ویرایش‌شده هم حذف می‌شود",
  calls.some(
    (item) =>
      item.method === "deleteBusinessMessages" &&
      item.body.business_connection_id === "bc-keyword" &&
      Array.isArray(item.body.message_ids) &&
      item.body.message_ids.includes(118)
  )
);

// A deleted Business message gets no auto-reply or receipt card.
const beforeSpamReply = calls.filter((item) => item.method === "sendMessage").length;
await post({
  update_id: 119,
  business_message: {
    message_id: 119,
    business_connection_id: "bc-keyword",
    from: { id: 519, is_bot: false, first_name: "Client" },
    chat: { id: 519, type: "private", first_name: "Client" },
    date: Math.floor(Date.now() / 1000),
    text: "این لینک را ببین",
  },
});
check(
  "پیام Business حذف‌شده پاسخ خودکار نمی‌گیرد",
  calls.filter((item) => item.method === "sendMessage").length === beforeSpamReply &&
    calls.some(
      (item) =>
        item.method === "deleteBusinessMessages" && item.body.message_ids?.includes(119)
    )
);

const beforePrivate = deletes().length;
await post({
  update_id: 105,
  message: {
    message_id: 105,
    from: { id: 504, is_bot: false, first_name: "Client" },
    chat: { id: 504, type: "private", first_name: "Client" },
    date: Math.floor(Date.now() / 1000),
    text: "این لینک رو ببین",
  },
});
check(
  "پیام خصوصی با کلیدواژه هم پاک می‌شود",
  deletes().some((item) => item.body.chat_id === 504 && item.body.message_id === 105)
);

await post({
  update_id: 106,
  channel_post: {
    message_id: 106,
    chat: { id: 505, type: "channel", title: "Channel" },
    date: Math.floor(Date.now() / 1000),
    text: "تخفیف ویژه با این لینک",
  },
});
check(
  "پست کانال هم با کلیدواژه پاک می‌شود",
  deletes().some((item) => item.body.chat_id === 505 && item.body.message_id === 106)
);

await post({
  update_id: 107,
  business_message: {
    message_id: 107,
    business_connection_id: "bc-keyword",
    from: { id: 506, is_bot: false, first_name: "Client" },
    chat: { id: 506, type: "private", first_name: "Client" },
    date: Math.floor(Date.now() / 1000),
    text: "این لینک رو ببین",
  },
});
check(
  "پیام Business از طرف صاحب حساب حذف می‌شود",
  calls.some(
    (item) =>
      item.method === "deleteBusinessMessages" &&
      item.body.business_connection_id === "bc-keyword" &&
      Array.isArray(item.body.message_ids) &&
      item.body.message_ids.includes(107)
  )
);

await saveSettings({ delete_keywords: "لینک, تبلیغ" });
await saveSettings({ feature_keyword_delete: "0" });
const beforeOff = deletes().length;
const beforeOffBusiness = calls.filter((item) => item.method === "deleteBusinessMessages").length;
await post(groupMessage(108, 507, "این لینک رو ببین"));
await post({
  update_id: 109,
  business_message: {
    message_id: 109,
    business_connection_id: "bc-keyword",
    from: { id: 508, is_bot: false, first_name: "Client" },
    chat: { id: 508, type: "private", first_name: "Client" },
    date: Math.floor(Date.now() / 1000),
    text: "این لینک رو ببین",
  },
});
check(
  "با خاموش‌بودن قابلیت هیچ پیامی پاک نمی‌شود",
  deletes().length === beforeOff &&
    calls.filter((item) => item.method === "deleteBusinessMessages").length === beforeOffBusiness
);

await saveSettings({ feature_keyword_delete: "1", delete_keywords: "" });
const beforeEmpty = deletes().length;
await post(groupMessage(110, 509, "این لینک رو ببین"));
check("بدون کلیدواژه هیچ پیامی پاک نمی‌شود", deletes().length === beforeEmpty);

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های حذف با کلیدواژه موفق"}`);
process.exit(failures ? 1 : 0);
