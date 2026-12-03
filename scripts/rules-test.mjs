/**
 * Rule matching test: Persian digits, «همهٔ کلیدواژه‌ها», the priority
 * tie-break and the webhook duplicate guard. Real Worker code with only the
 * Telegram network boundary mocked.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "rules-test-password",
  PANEL_SECRET: "rulestest123",
  SESSION_SECRET: "rules-test-session",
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
  if (method === "getMe") result = { id: 9, is_bot: true, username: "rules_bot" };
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
const sentTo = (chatId, text) => sends().some((item) => item.body.chat_id === chatId && item.body.text === text);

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

console.log("منشی — rules test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];

result = await json("/api/admin/settings", {
  method: "PUT",
  body: {
    settings: {
      admin_chat_id: "900",
      subscription_enforcement: "0",
      secretary_enabled: "1",
      feature_auto_reply: "1",
      feature_cooldown: "0",
      work_hours: Array.from({ length: 7 }, () => ({ on: true, from: "00:00", to: "23:59" })),
    },
  },
});
check("تنظیمات آزمایش ذخیره می‌شود", result.response.status === 200, String(result.data?.message || ""));

result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) => call(webhookPath, { method: "POST", body: update });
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
const createRule = (body) => json("/api/admin/rules", { method: "POST", body });

await createRule({
  name: "قیمت حرفه‌ای",
  keywords: ["قیمت", "حرفه‌ای"],
  match_type: "all",
  reply: "REPLY-ALL",
  enabled: true,
  priority: 5,
});
await createRule({
  name: "کد پلن",
  keywords: ["کد 12"],
  match_type: "contains",
  reply: "REPLY-DIGITS",
  enabled: true,
  priority: 10,
});
await createRule({
  name: "پشتیبانی کلی",
  keywords: ["پشتیبانی"],
  match_type: "contains",
  reply: "REPLY-BROAD",
  enabled: true,
  priority: 20,
});
await createRule({
  name: "پشتیبانی ساعت",
  keywords: ["پشتیبانی", "ساعت"],
  match_type: "contains",
  reply: "REPLY-SPECIFIC",
  enabled: true,
  priority: 20,
});

await post(message(1, 800, "قیمت پلن حرفه‌ای چنده؟"));
check("«همهٔ کلیدواژه‌ها» وقتی همه باشند پاسخ می‌دهد", sentTo(800, "REPLY-ALL"));

const beforePartial = sends().length;
await post(message(2, 801, "قیمت پلن شروع چنده؟"));
check(
  "«همهٔ کلیدواژه‌ها» با یک کلیدواژه اجرا نمی‌شود",
  sends().slice(beforePartial).every((item) => item.body.text !== "REPLY-ALL")
);

await post(message(3, 802, "کد ۱۲ رو بفرست"));
check("رقم فارسی با رقم لاتین یکی حساب می‌شود", sentTo(802, "REPLY-DIGITS"));

await post(message(4, 803, "پشتیبانی ساعت چنده؟"));
check("در اولویت مساوی، قاعدهٔ خاص‌تر جواب می‌دهد", sentTo(803, "REPLY-SPECIFIC"));

const beforeDuplicate = sends().length;
await post(message(5, 804, "پشتیبانی ساعت چنده؟"));
await post(message(5, 804, "پشتیبانی ساعت چنده؟"));
const duplicateReplies = sends()
  .slice(beforeDuplicate)
  .filter((item) => item.body.chat_id === 804);
check(
  "آپدیت تکراری فقط یک پاسخ می‌گیرد",
  duplicateReplies.length === 1,
  `پاسخ‌ها: ${duplicateReplies.length}`
);

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های قواعد موفق"}`);
process.exit(failures ? 1 : 0);
