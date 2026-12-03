/**
 * F-coin subscription test: the portal prices a month in coins, charges the
 * customer's Telegram balance, writes a paid invoice and extends the plan; the
 * bot answers /fcoin and /subscribe the same way.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "coin-test-password",
  PANEL_SECRET: "cointest123",
  SESSION_SECRET: "coin-test-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const calls = [];
let adminCookie = "";
let portalCookie = "";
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
  if (method === "getMe") result = { id: 9, is_bot: true, username: "coin_bot" };
  if (method === "getWebhookInfo") {
    result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  }
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
const sendsTo = (chatId) => calls.filter((item) => item.method === "sendMessage" && item.body.chat_id === chatId);

async function call(path, { method = "GET", body, cookie } = {}) {
  const init = { method, headers: {} };
  if (path.startsWith("/api/tg/")) {
    init.headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
  } else if (cookie !== undefined) {
    init.headers.cookie = cookie;
  } else if (path.startsWith("/api/portal/")) {
    init.headers.cookie = portalCookie;
  } else {
    init.headers.cookie = adminCookie;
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
const cookieOf = (response) => String(response.headers.get("set-cookie") || "").split(";")[0];

console.log("منشی — F-coin test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
  cookie: "",
});
adminCookie = cookieOf(result.response);

result = await json("/api/site/signup", {
  method: "POST",
  body: { name: "Coin Buyer", username: "coinbuyer", password: "secret123", plan: "pro" },
  cookie: "",
});
check("ثبت‌نام پلن پولی ساخته می‌شود", result.response.status === 200, String(result.data?.message || ""));
const customer = await env.DB.prepare("SELECT * FROM customers WHERE username = 'coinbuyer'").first();
await env.DB.prepare("UPDATE customers SET telegram_chat_id = '9001' WHERE id = ?")
  .bind(customer.id)
  .run();

result = await json("/api/portal/login", {
  method: "POST",
  body: { username: "coinbuyer", password: "secret123" },
  cookie: "",
});
portalCookie = cookieOf(result.response);
check("ورود به پنل مشتری موفق است", result.response.status === 200, String(result.data?.message || ""));

await env.DB.prepare("INSERT INTO coin_balances (chat_id, amount, reason, created_at) VALUES (9001, 60, 'test', ?)")
  .bind(Date.now())
  .run();

result = await json("/api/portal/billing");
check("موجودی F-coin در پنل دیده می‌شود", Number(result.data?.coin?.balance) === 60, String(result.data?.coin?.balance));
check("قیمت یک ماه با F-coin محاسبه می‌شود", Number(result.data?.coin?.price) === 49, String(result.data?.coin?.price));

result = await json("/api/portal/billing/coin", { method: "POST", body: { months: 1 } });
check("خرید یک‌ماهه با F-coin انجام می‌شود", result.response.status === 200, String(result.data?.message || ""));
check("هزینهٔ خرید ۴۹ F-coin است", Number(result.data?.cost) === 49, String(result.data?.cost));
check("موجودی پس از خرید ۱۱ می‌شود", Number(result.data?.balance) === 11, String(result.data?.balance));

const renewed = await env.DB.prepare("SELECT expires_at FROM customers WHERE id = ?").bind(customer.id).first();
check(
  "اشتراک یک ماه جلو می‌رود",
  Number(renewed?.expires_at || 0) > Date.now() + 50 * 86400_000,
  String(renewed?.expires_at)
);

const invoice = await env.DB.prepare(
  "SELECT status, method, months FROM invoices WHERE customer_id = ? ORDER BY id DESC LIMIT 1"
)
  .bind(customer.id)
  .first();
check(
  "فاکتور پرداخت‌شده با روش coin ثبت می‌شود",
  invoice?.status === "paid" && invoice?.method === "coin" && Number(invoice?.months) === 1,
  JSON.stringify(invoice)
);

result = await json("/api/portal/billing/coin", { method: "POST", body: { months: 12 } });
check("خرید بدون موجودی کافی رد می‌شود", result.response.status === 409, String(result.data?.message || ""));
const afterFail = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS b FROM coin_balances WHERE chat_id = 9001").first();
check("خرید ناموفق F-coin کم نمی‌کند", Number(afterFail?.b) === 11, String(afterFail?.b));

/* the same purchase from the bot */
result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const say = (updateId, text) =>
  call(webhookPath, {
    method: "POST",
    body: {
      update_id: updateId,
      message: {
        message_id: updateId,
        from: { id: 9001, is_bot: false, first_name: "Buyer" },
        chat: { id: 9001, type: "private", first_name: "Buyer" },
        date: Math.floor(Date.now() / 1000),
        text,
      },
    },
  });

await say(1, "/fcoin");
check(
  "/fcoin موجودی و قیمت را در ربات نشان می‌دهد",
  sendsTo(9001).some((item) =>
    String(item.body.text).includes("موجودی F-coin") && String(item.body.text).includes("تمدید یک‌ماهه: 49")
  ),
  JSON.stringify(sendsTo(9001).map((item) => item.body.text))
);

await say(2, "/subscribe 1");
check(
  "/subscribe با موجودی کم پیام کافی‌نبودن می‌دهد",
  sendsTo(9001).some((item) => String(item.body.text).includes("موجودی کافی نیست")),
  JSON.stringify(sendsTo(9001).map((item) => item.body.text))
);

await env.DB.prepare("INSERT INTO coin_balances (chat_id, amount, reason, created_at) VALUES (9001, 100, 'test', ?)")
  .bind(Date.now())
  .run();
await say(3, "/subscribe 1");
check(
  "/subscribe اشتراک را با F-coin تمدید می‌کند",
  sendsTo(9001).some((item) => String(item.body.text).includes("با F-coin فعال شد")),
  JSON.stringify(sendsTo(9001).map((item) => item.body.text))
);
const finalBalance = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS b FROM coin_balances WHERE chat_id = 9001").first();
check("موجودی ربات ۴۹ F-coin کم می‌شود", Number(finalBalance?.b) === 62, String(finalBalance?.b));

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های F-coin موفق"}`);
process.exit(failures ? 1 : 0);
