/**
 * AI replies: every conversation without a matching rule is answered by the
 * chat model, a keyword rule still wins, and any provider failure falls back to
 * the secretary's own message instead of silence.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "ai-test-password",
  PANEL_SECRET: "aitest123",
  SESSION_SECRET: "ai-test-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
  AI_API_KEY: "sk-test-key",
  AI_BASE_URL: "https://ai.test/v1",
};
const { env } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
let cookie = "";
let failures = 0;
const sends = [];
const aiCalls = [];
let aiMode = "ok";
let aiText = "ساعت کاری ما ۹ تا ۱۸ است.";

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.startsWith("https://ai.test/")) {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const key = String((init.headers || {}).authorization || "").replace(/^Bearer\s+/i, "");
    aiCalls.push({ url, headers: init.headers || {}, body, key });
    if (aiMode === "fail" || key === "sk-broken-key") {
      return new Response(JSON.stringify({ error: { message: "boom" } }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    if (key === "sk-unauthorized-key") {
      return new Response(JSON.stringify({ error: { message: "unauthorized" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: aiText } }] }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  const method = url.split("/").pop();
  let body = {};
  try {
    body = init.body ? JSON.parse(init.body) : {};
  } catch {
    body = {};
  }
  if (method === "sendMessage") sends.push(body);
  let result = true;
  if (method === "getMe") result = { id: 9, is_bot: true, username: "ai_bot" };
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

async function call(path, { method = "GET", body, withCookie = true } = {}) {
  const init = { method, headers: {} };
  if (withCookie && cookie) init.headers.cookie = cookie;
  if (path.startsWith("/api/tg/")) {
    init.headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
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

const message = (updateId, chatId, text, firstName = "مهمان") => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    from: { id: chatId, is_bot: false, first_name: firstName },
    chat: { id: chatId, type: "private" },
    date: Math.floor(Date.now() / 1000),
    text,
  },
});
const sentTo = (chatId) => sends.filter((item) => Number(item.chat_id) === Number(chatId));
const saveSettings = (settings) => json("/api/admin/settings", { method: "PUT", body: { settings } });

console.log("منشی — پاسخ هوش مصنوعی\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200);

result = await json("/api/admin/settings");
check("پنل می‌گوید کلید هوش مصنوعی تنظیم است", result.data?.settings?.aiConfigured === true, String(result.data?.settings?.aiConfigured));
check("مقدار پیش‌فرض خاموش است", result.data?.settings?.ai_enabled === "0", String(result.data?.settings?.ai_enabled));

await saveSettings({
  admin_chat_id: "900",
  subscription_enforcement: "0",
  secretary_enabled: "1",
  feature_auto_reply: "1",
  feature_cooldown: "0",
  ai_enabled: "0",
});

result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) => call(webhookPath, { method: "POST", body: update });

/* 1. while off, the conversation keeps the secretary's own wording */
await post(message(201, 7101, "سلام وقت بخیر"));
const offReply = sentTo(7101).map((item) => item.text).join("\n");
check("با خاموش بودن، پاسخ منشی فرستاده می‌شود", /دریافت شد|در دسترس نیستم/.test(offReply), offReply.slice(0, 50));
check("با خاموش بودن، مدل صدا زده نمی‌شود", aiCalls.length === 0, `${aiCalls.length} فراخوانی`);

/* 2. switching it on answers every conversation without a rule */
result = await saveSettings({
  ai_enabled: "1",
  ai_model: "test-model",
  ai_system_prompt: "شخصیت آزمون: کوتاه و محترمانه.",
  ai_max_chars: "120",
  ai_history: "4",
});
check("تنظیمات هوش مصنوعی ذخیره می‌شود", result.response.status === 200, String(result.data?.message || ""));

await post(message(202, 7102, "ساعت کاریتون چنده؟", "سارا"));
const aiReply = sentTo(7102).map((item) => item.text).join("\n");
check("پاسخ مدل در گفتگو ارسال می‌شود", aiReply.includes(aiText), aiReply.slice(0, 60));
check("مدل انتخاب‌شده استفاده می‌شود", aiCalls.at(-1)?.body?.model === "test-model", String(aiCalls.at(-1)?.body?.model));
check("دستور سیستم از پنل می‌آید", String(aiCalls.at(-1)?.body?.messages?.[0]?.content || "").includes("شخصیت آزمون"), "");
check("نام مخاطب در دستور سیستم است", String(aiCalls.at(-1)?.body?.messages?.[0]?.content || "").includes("سارا"), "");
check("کلید API در هدر می‌رود", String(aiCalls.at(-1)?.headers?.authorization || "") === "Bearer sk-test-key", "");
check("آدرس سازگار با OpenAI است", String(aiCalls.at(-1)?.url || "").endsWith("/chat/completions"), String(aiCalls.at(-1)?.url));

const stored = await env.DB.prepare(
  "SELECT direction, text FROM messages WHERE chat_id = ? ORDER BY rowid DESC LIMIT 1"
)
  .bind(7102)
  .first();
check("پاسخ مدل در تاریخچه ذخیره می‌شود", stored?.direction === "auto" && String(stored?.text).includes(aiText), JSON.stringify(stored));

/* 3. the next message carries the conversation with it */
await post(message(203, 7102, "فردا باز هستید؟", "سارا"));
const turns = aiCalls.at(-1)?.body?.messages || [];
check("حافظهٔ گفتگو فرستاده می‌شود", turns.length >= 3, `${turns.length} پیام`);
check("پیام قبلی کاربر در حافظه است", turns.some((item) => item.role === "user" && item.content.includes("ساعت کاریتون")), "");
check("پاسخ قبلی مدل در حافظه است", turns.some((item) => item.role === "assistant" && item.content.includes("۹ تا ۱۸")), "");
check("پیام تازه آخرین نوبت کاربر است", turns.at(-1)?.role === "user" && turns.at(-1)?.content.includes("فردا"), String(turns.at(-1)?.content));

/* 4. a keyword rule still wins over the model */
result = await json("/api/admin/rules", {
  method: "POST",
  body: { name: "قیمت", keywords: "قیمت", match_type: "contains", reply: "تعرفه را برایتان می‌فرستم.", enabled: 1, priority: 1 },
});
check("ساخت قاعده موفق است", result.response.status === 200, String(result.data?.message || ""));
const callsBefore = aiCalls.length;
await post(message(204, 7103, "قیمت اشتراک چنده؟", "رضا"));
const ruleReply = sentTo(7103).map((item) => item.text).join("\n");
check("قاعده بر مدل اولویت دارد", ruleReply.includes("تعرفه"), ruleReply.slice(0, 50));
check("برای پیام قاعده‌دار مدل صدا زده نمی‌شود", aiCalls.length === callsBefore, `${aiCalls.length - callsBefore} فراخوانی`);

/* 5. a provider failure falls back instead of going silent */
aiMode = "fail";
await post(message(205, 7104, "سوالی دارم درباره پنل", "مینا"));
const failReply = sentTo(7104).map((item) => item.text).join("\n");
check("خطای سرویس مدل، پاسخ منشی را می‌آورد", /دریافت شد|در دسترس نیستم/.test(failReply), failReply.slice(0, 50));
aiMode = "ok";

/* 6. the answer is trimmed to the configured length */
aiText = "پاسخ بسیار طولانی ".repeat(40).trim();
await post(message(206, 7105, "توضیح بده", "کاوه"));
const longReply = sentTo(7105).map((item) => item.text).join("");
check("طول پاسخ به سقف تنظیم‌شده محدود می‌شود", longReply.length === 120, `${longReply.length} کاراکتر`);
aiText = "ساعت کاری ما ۹ تا ۱۸ است.";

/* 7. without a key the model is skipped entirely */
const savedKey = env.AI_API_KEY;
delete env.AI_API_KEY;
const callsWithKey = aiCalls.length;
await post(message(207, 7106, "کسی هست؟", "نیما"));
check("بدون کلید، مدل صدا زده نمی‌شود", aiCalls.length === callsWithKey, `${aiCalls.length - callsWithKey} فراخوانی`);
check("بدون کلید، پاسخ منشی می‌آید", /دریافت شد|در دسترس نیستم/.test(sentTo(7106).map((item) => item.text).join("\n")), "");
env.AI_API_KEY = savedKey;

/* 8. bad values are rejected */
result = await saveSettings({ ai_max_chars: "5" });
check("سقف طول نامعتبر رد می‌شود", result.response.status === 400, `status=${result.response.status}`);
result = await saveSettings({ ai_history: "99" });
check("حافظهٔ نامعتبر رد می‌شود", result.response.status === 400, `status=${result.response.status}`);

/* 9. panel-managed keys: masking, priority, fallback, toggle and test */
result = await json("/api/admin/ai-tokens");
check("فهرست توکن‌های AI برای مدیر باز است", result.response.status === 200, `status=${result.response.status}`);
check("کلید محیطی جدا گزارش می‌شود", result.data?.envConfigured === true, "");

result = await json("/api/admin/ai-tokens", {
  method: "POST",
  body: { label: "کلید خراب", token: "sk-broken-key", base_url: "https://ai.test/v1", model: "broken-model", priority: 1 },
});
check("افزودن توکن AI موفق است", result.response.status === 200, String(result.data?.message || ""));
const brokenId = result.data?.tokens?.find((item) => item.label === "کلید خراب")?.id;
result = await json("/api/admin/ai-tokens", {
  method: "POST",
  body: { label: "کلید اصلی", token: "sk-primary-key", base_url: "https://ai.test/v1", model: "primary-model", priority: 2 },
});
const primaryId = result.data?.tokens?.find((item) => item.label === "کلید اصلی")?.id;
check("کلید کامل هرگز به مرورگر برنمی‌گردد", !JSON.stringify(result.data || {}).includes("sk-primary-key"), "");
check(
  "کلید ذخیره‌شده فقط ماسک‌شده برمی‌گردد",
  String(result.data?.tokens?.find((item) => item.id === primaryId)?.masked || "").includes("…"),
  ""
);

const beforeFallback = aiCalls.length;
await post(message(208, 7107, "یه سوال داشتم", "آرش"));
const fallbackCalls = aiCalls.slice(beforeFallback);
check(
  "توکن با اولویت کمتر اول امتحان می‌شود",
  fallbackCalls[0]?.key === "sk-broken-key",
  fallbackCalls.map((item) => item.key).join(",")
);
check(
  "بعد از خطای توکن اول، توکن دوم خودکار جواب می‌دهد",
  fallbackCalls[1]?.key === "sk-primary-key" &&
    sentTo(7107).map((item) => item.text).join("\n").includes(aiText),
  fallbackCalls.map((item) => item.key).join(",")
);

result = await json("/api/admin/ai-tokens");
check("وضعیت خطای توکن ثبت می‌شود", result.data?.tokens?.find((item) => item.id === brokenId)?.status === "fail", "");
check("وضعیت موفق توکن ثبت می‌شود", result.data?.tokens?.find((item) => item.id === primaryId)?.status === "ok", "");

result = await json(`/api/admin/ai-tokens/${primaryId}`, { method: "PUT", body: { enabled: false } });
check(
  "غیرفعال‌کردن توکن ذخیره می‌شود",
  result.data?.tokens?.find((item) => item.id === primaryId)?.enabled === false,
  ""
);
const beforeDisabled = aiCalls.length;
await post(message(209, 7108, "سلام دوباره", "آرش"));
const disabledCalls = aiCalls.slice(beforeDisabled);
check("توکن غیرفعال استفاده نمی‌شود", disabledCalls.every((item) => item.key !== "sk-primary-key"), "");

result = await json("/api/admin/ai-tokens/test", {
  method: "POST",
  body: { token: "sk-test-key", base_url: "https://ai.test/v1", model: "test-model" },
});
check("تست اتصال توکن سالم موفق است", result.data?.ok === true, JSON.stringify(result.data));
result = await json("/api/admin/ai-tokens/test", {
  method: "POST",
  body: { token: "sk-unauthorized-key", base_url: "https://ai.test/v1", model: "test-model" },
});
check("تست اتصال کلید نامعتبر خطا می‌دهد", result.data?.ok === false, JSON.stringify(result.data));

result = await json(`/api/admin/ai-tokens/${brokenId}`, { method: "DELETE" });
check(
  "حذف توکن AI کار می‌کند",
  result.response.status === 200 && !(result.data?.tokens || []).some((item) => item.id === brokenId),
  ""
);

console.log(failures === 0 ? "\nهمهٔ تست‌های هوش مصنوعی موفق بودند." : `\n${failures} تست ناموفق.`);
globalThis.fetch = originalFetch;
process.exit(failures === 0 ? 0 : 1);
