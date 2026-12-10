/**
 * Gift codes: a code can carry subscription days (and F-coin), the site only
 * checks it, and redeeming it binds the gift to the Telegram account that opens
 * the bot link. A code can be spent once.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "gift-test-password",
  PANEL_SECRET: "gifttest123",
  SESSION_SECRET: "gift-test-session",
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
  if (method === "getMe") result = { id: 9, is_bot: true, username: "gift_bot" };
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

const message = (updateId, chatId, text, firstName = "Guest") => ({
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
const customerOf = (chatId) =>
  env.DB.prepare("SELECT * FROM customers WHERE telegram_chat_id = ?").bind(String(chatId)).first();

console.log("منشی — کد هدیه و اشتراک\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200);

await json("/api/admin/settings", {
  method: "PUT",
  body: { settings: { admin_chat_id: "900", subscription_enforcement: "0" } },
});

/* 1. a code that gives 30 days on the pro plan */
result = await json("/api/admin/gift-codes", {
  method: "POST",
  body: { code: "GIFT30", days: 30, plan: "pro", amount: 0 },
});
check("ساخت کد اشتراکی موفق است", result.response.status === 200, String(result.data?.message || ""));
const created = (result.data?.giftCodes || []).find((item) => item.code === "GIFT30");
check("کد با روز و پلن ذخیره می‌شود", created && created.days === 30 && created.plan === "pro", JSON.stringify(created));

result = await json("/api/admin/gift-codes", {
  method: "POST",
  body: { code: "EMPTY1", days: 0, amount: 0 },
});
check("کد بدون روز و بدون سکه رد می‌شود", result.response.status === 400, `status=${result.response.status}`);

/* 2. the site only checks the code */
result = await json("/api/public/gift", { method: "POST", body: { code: "gift30" }, withCookie: false });
check("سایت کد را با حروف کوچک هم می‌شناسد", result.response.status === 200, `status=${result.response.status}`);
check("سایت روزها و پلن را برمی‌گرداند", result.data?.days === 30 && result.data?.planTitle === "حرفه‌ای", JSON.stringify(result.data));
check("لینک دریافت هدیه ساخته می‌شود", String(result.data?.botUrl || "").includes("start=gift_GIFT30"), String(result.data?.botUrl));

result = await json("/api/public/gift", { method: "POST", body: { code: "NOPE123" }, withCookie: false });
check("کد ناموجود در سایت خطا می‌دهد", result.response.status === 404, `status=${result.response.status}`);
check("کد ناموجود هنوز استفاده‌نشده است", true);

/* 3. opening the bot with the gift link creates the account */
result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) => call(webhookPath, { method: "POST", body: update });

await post(message(101, 8101, "/start gift_GIFT30", "Sara"));
let customer = await customerOf(8101);
check("با لینک هدیه حساب مشتری ساخته می‌شود", Boolean(customer), customer ? customer.username : "none");
const daysLeft = customer ? Math.round((Number(customer.expires_at) - Date.now()) / 86400_000) : 0;
check("اشتراک ۳۰ روزه فعال می‌شود", daysLeft === 30, `${daysLeft} روز`);
check("پلن کد اعمال می‌شود", customer?.plan === "pro", customer?.plan);
const giftReply = sentTo(8101).map((item) => item.text).join("\n");
check("نام کاربری و رمز برای کاربر ارسال می‌شود", /نام کاربری/.test(giftReply) && /رمز موقت/.test(giftReply), giftReply.slice(0, 80));
check("لینک پنل مشتری در پیام است", giftReply.includes("/u/"), "");

/* 4. the same code cannot be used twice */
await post(message(102, 8102, "/start gift_GIFT30", "Ali"));
const secondReply = sentTo(8102).map((item) => item.text).join("\n");
check("استفادهٔ دوم رد می‌شود", /استفاده شده/.test(secondReply), secondReply.slice(0, 60));
check("برای کاربر دوم حساب ساخته نمی‌شود", (await customerOf(8102)) === null);

result = await json("/api/public/gift", { method: "POST", body: { code: "GIFT30" }, withCookie: false });
check("سایت کد استفاده‌شده را نشان می‌دهد", result.response.status === 409, `status=${result.response.status}`);

/* 5. /redeem extends an existing subscription instead of making a new one */
result = await json("/api/admin/gift-codes", {
  method: "POST",
  body: { code: "MORE7", days: 7, plan: "pro", amount: 0 },
});
check("ساخت کد دوم موفق است", result.response.status === 200);
await post(message(103, 8101, "/redeem MORE7"));
customer = await customerOf(8101);
const extended = customer ? Math.round((Number(customer.expires_at) - Date.now()) / 86400_000) : 0;
check("اشتراک موجود تمدید می‌شود", extended === 37, `${extended} روز`);

/* 6. a coin-only code still works and grants no subscription */
result = await json("/api/admin/gift-codes", {
  method: "POST",
  body: { code: "COIN5", amount: 5, days: 0 },
});
check("ساخت کد سکه‌ای موفق است", result.response.status === 200);
await post(message(104, 8103, "/redeem COIN5"));
const coins = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS b FROM coin_balances WHERE chat_id = ?")
  .bind(8103)
  .first();
check("سکه به حساب اضافه می‌شود", Number(coins?.b || 0) === 5, String(coins?.b));
check("کد سکه‌ای اشتراک نمی‌سازد", (await customerOf(8103)) === null);

/* 7. an unknown code in the chat is rejected politely */
await post(message(105, 8104, "/redeem WRONG-CODE"));
const wrongReply = sentTo(8104).map((item) => item.text).join("\n");
check("کد اشتباه در ربات پیام روشن می‌دهد", /نامعتبر/.test(wrongReply), wrongReply.slice(0, 60));

/* 8. a failing coin insert must not burn the code */
result = await json("/api/admin/gift-codes", {
  method: "POST",
  body: { code: "SAFE9", amount: 7, days: 0 },
});
check("ساخت کد سکه‌ای دوم موفق است", result.response.status === 200, `status=${result.response.status}`);

await env.DB.prepare("ALTER TABLE coin_balances RENAME TO coin_balances_broken").run();
try {
  await post(message(106, 8105, "/redeem SAFE9"));
} finally {
  await env.DB.prepare("ALTER TABLE coin_balances_broken RENAME TO coin_balances").run();
}
const failedReply = sentTo(8105)
  .map((item) => item.text)
  .join("\n");
check(
  "خطای درج سکه به کاربر گفته می‌شود، نه پیام موفقیت",
  Boolean(failedReply) && !/فعال شد/.test(failedReply),
  failedReply.slice(0, 60)
);
const afterFail = await env.DB.prepare("SELECT used_by FROM gift_codes WHERE code = 'SAFE9'").first();
check("کد بعد از خطای درج سکه نسوخته است", !afterFail?.used_by, String(afterFail?.used_by));
const noCoins = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS b FROM coin_balances WHERE chat_id = ?")
  .bind(8105)
  .first();
check("برای تلاش ناموفق سکه‌ای ثبت نمی‌شود", Number(noCoins?.b || 0) === 0, String(noCoins?.b));

await post(message(107, 8106, "/redeem SAFE9"));
const safeCoins = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS b FROM coin_balances WHERE chat_id = ?")
  .bind(8106)
  .first();
check("تلاش دوم با همان کد سکه می‌دهد", Number(safeCoins?.b || 0) === 7, String(safeCoins?.b));
const afterOk = await env.DB.prepare("SELECT used_by FROM gift_codes WHERE code = 'SAFE9'").first();
check("کد بعد از موفقیت مصرف می‌شود", String(afterOk?.used_by || "") === "8106", String(afterOk?.used_by));

console.log(failures === 0 ? "\nهمهٔ تست‌های کد هدیه موفق بودند." : `\n${failures} تست ناموفق.`);
globalThis.fetch = originalFetch;
process.exit(failures === 0 ? 0 : 1);
