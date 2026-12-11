/**
 * Inline buttons under automatic answers, and the edited-message notice:
 * - "label | link" lines become inline buttons, bad lines are dropped,
 * - the panel saves and reads the two new fields,
 * - a real automatic answer carries reply_markup,
 * - an edited message reaches the owner with the saved title.
 */
import worker, { replyButtonsFrom, editedNoticePlan } from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "buttons-admin-password",
  PANEL_SECRET: "buttonspanel",
  SESSION_SECRET: "buttons-session",
  TELEGRAM_BOT_TOKEN: "123456:BUTTONS_TOKEN",
};
const BASE = "http://localhost";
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
  if (method === "getMe") result = { id: 999, is_bot: true, username: "buttons_test_bot" };
  if (method === "getWebhookInfo") result = { url: "https://example.test/api/tg/x", pending_update_count: 0 };
  if (method === "setWebhook") result = true;
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function call(path, { method = "GET", body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (path.startsWith("/api/tg/")) init.headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return worker.fetch(new Request(`${BASE}${path}`, init), env);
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

console.log("منشی — دکمه‌های شیشه‌ای و پیام ویرایش‌شده\n");

/* ---- the parsing rules, without a network round-trip ---- */
const parsed = replyButtonsFrom({
  reply_buttons: ["قیمت‌ها | https://example.com/prices", "پشتیبانی | https://t.me/support"].join(String.fromCharCode(10)),
});
check("دو خط سالم دو دکمه می‌شود", parsed?.inline_keyboard?.length === 2, JSON.stringify(parsed));
check("متن و لینک دکمه درست جدا می‌شوند", parsed?.inline_keyboard?.[0]?.[0]?.text === "قیمت‌ها" && parsed?.inline_keyboard?.[0]?.[0]?.url === "https://example.com/prices");
check("بدون تنظیم، دکمه‌ای ساخته نمی‌شود", replyButtonsFrom({}) === null);
check("لینک بی‌پروتکل رد می‌شود", replyButtonsFrom({ reply_buttons: "قیمت | example.com/prices" }) === null);
check("خط بدون جداکننده رد می‌شود", replyButtonsFrom({ reply_buttons: "قیمت‌ها در سایت" }) === null);
check("دکمهٔ tg:// پذیرفته می‌شود", replyButtonsFrom({ reply_buttons: "پشتیبانی | tg://resolve?domain=support" })?.inline_keyboard?.length === 1);
check(
  "بیشتر از شش دکمه ساخته نمی‌شود",
  replyButtonsFrom({ reply_buttons: Array.from({ length: 9 }, (_, i) => `دکمه ${i} | https://e.com/${i}`).join(String.fromCharCode(10)) })
    ?.inline_keyboard?.length === 6
);

/* ---- the edited-message notice ---- */
const edited = { chat: { id: 5, first_name: "Ali" }, text: "قیمت جدید ۲۰۰" };
const plan = editedNoticePlan({ admin_chat_id: "777", edited_notice_text: "پیام عوض شد", feature_edited_notify: "1" }, edited);
check("اطلاع ویرایش متن دلخواه و نام مخاطب را دارد", plan?.text.includes("پیام عوض شد") && plan?.text.includes("Ali") && plan?.text.includes("قیمت جدید ۲۰۰"), plan?.text);
check("اطلاع ویرایش به مدیر می‌رود", plan?.adminId === 777);
check("پیش‌فرض خاموش است", editedNoticePlan({ admin_chat_id: "777" }, edited) === null);
check("با کلید خاموش چیزی فرستاده نمی‌شود", editedNoticePlan({ admin_chat_id: "777", feature_edited_notify: "0" }, edited) === null);
check("کلید حذف پیام جای کلید ویرایش را نمی‌گیرد", editedNoticePlan({ admin_chat_id: "777", feature_deleted_notify: "1" }, edited) === null);
check("بدون شناسهٔ مدیر چیزی فرستاده نمی‌شود", editedNoticePlan({ admin_chat_id: "0", feature_edited_notify: "1" }, edited) === null);
check(
  "عنوان خالی به عنوان پیش‌فرض برمی‌گردد",
  String(editedNoticePlan({ admin_chat_id: "777", edited_notice_text: "  ", feature_edited_notify: "1" }, edited)?.text || "").startsWith("✏️")
);

/* ---- the panel saves the fields ---- */
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const login = await json("/api/auth/login", { method: "POST", body: { password: vars.ADMIN_PASSWORD } });
cookie = String(login.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر برقرار است", login.response.status === 200);

const connect = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(connect.data?.webhookUrl || "").replace(BASE, "");
check("وبهوک ساخته شد", /^\/api\/tg\//.test(webhookPath), webhookPath);

const buttons = ["قیمت‌ها | https://example.com/prices", "پشتیبانی | https://t.me/support"].join(String.fromCharCode(10));
const saved = await json("/api/admin/settings", {
  method: "PUT",
  body: {
    feature_auto_reply: "1",
    feature_cooldown: "0",
    admin_chat_id: "777",
    reply_buttons: buttons,
    edited_notice_text: "پیام شما ویرایش شد",
    feature_edited_notify: "1",
  },
});
check("ذخیرهٔ تنظیم‌ها کار می‌کند", saved.response.status === 200, String(saved.response.status));

const after = await json("/api/admin/settings");
check("دکمه‌ها در تنظیمات برگشتند", after.data?.settings?.reply_buttons === buttons);
check("عنوان ویرایش برگشت", after.data?.settings?.edited_notice_text === "پیام شما ویرایش شد");
check("کلید اعلان ویرایش برگشت", after.data?.settings?.feature_edited_notify === "1");

const rule = await json("/api/admin/rules", {
  method: "POST",
  body: { name: "قیمت", keywords: ["قیمت"], match_type: "any", reply: "قیمت‌ها را در سایت ببینید." },
});
check("قاعدهٔ پاسخ ساخته شد", rule.response.status === 200, String(rule.response.status));

/* ---- a real automatic answer carries the buttons ---- */
const before = calls.filter((item) => item.method === "sendMessage").length;
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 1,
    message: {
      message_id: 11,
      from: { id: 555, is_bot: false, first_name: "Ali" },
      chat: { id: 555, type: "private", first_name: "Ali" },
      date: Math.floor(Date.now() / 1000),
      text: "قیمت",
    },
  },
});
const replies = calls.filter((item) => item.method === "sendMessage").slice(before);
const answer = replies.find((item) => String(item.body.text || "").includes("قیمت‌ها را در سایت ببینید"));
check("پاسخ خودکار فرستاده شد", !!answer, JSON.stringify(replies.map((r) => r.body.text)));
check("پاسخ خودکار دکمه‌ها را دارد", answer?.body?.reply_markup?.inline_keyboard?.length === 2, JSON.stringify(answer?.body?.reply_markup));

/* ---- an edited message reaches the owner ---- */
const beforeEdit = calls.filter((item) => item.method === "sendMessage").length;
await call(webhookPath, {
  method: "POST",
  body: {
    update_id: 2,
    edited_business_message: {
      message_id: 12,
      chat: { id: 555, type: "private", first_name: "Ali" },
      date: Math.floor(Date.now() / 1000),
      edit_date: Math.floor(Date.now() / 1000),
      text: "قیمت عوض شد",
      business_connection_id: "bc-1",
    },
  },
});
const notices = calls.filter((item) => item.method === "sendMessage").slice(beforeEdit);
const notice = notices.find((item) => Number(item.body.chat_id) === 777);
check("اطلاع ویرایش به مدیر رسید", !!notice, JSON.stringify(notices.map((n) => n.body)));
check("اطلاع ویرایش عنوان دلخواه و متن تازه را دارد", String(notice?.body?.text || "").includes("پیام شما ویرایش شد") && String(notice?.body?.text || "").includes("قیمت عوض شد"), String(notice?.body?.text || ""));

db.close();
globalThis.fetch = originalFetch;
console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — inline buttons and edited notice");
process.exit(failures ? 1 : 0);
