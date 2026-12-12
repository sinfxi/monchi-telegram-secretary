/**
 * Editable plan prices and discounts: the owner changes a price or a discount
 * once in the panel, and the bot sale menu, the sale amount and the customer
 * portal all use the new number.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "price-test-password",
  PANEL_SECRET: "pricetest123",
  SESSION_SECRET: "price-test-session",
  TELEGRAM_BOT_TOKEN: "123456:PRICE_TOKEN",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const calls = [];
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
  if (method === "getMe") result = { id: 9, is_bot: true, username: "price_bot" };
  if (method === "getWebhookInfo") {
    result = { url: "https://example.test/api/tg/secret", pending_update_count: 0 };
  }
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function call(path, { method = "GET", body, cookie = "" } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (path.startsWith("/api/tg/")) {
    headers["x-telegram-bot-api-secret-token"] = path.split("/").pop();
  }
  if (body !== undefined) headers["content-type"] = "application/json";
  return worker.fetch(
    new Request(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env
  );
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

const sendMessageText = (chatId) =>
  String(
    calls.filter((item) => item.method === "sendMessage" && Number(item.body.chat_id) === Number(chatId)).pop()?.body
      ?.text || ""
  );

console.log("منشی — editable plan prices test\n");

let result = await json("/api/auth/login", { method: "POST", body: { password: vars.ADMIN_PASSWORD } });
const cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(cookie));

const billingPath = "/api/admin/billing";
result = await json(billingPath, { cookie });
check(
  "قیمت پیش‌فرض پلن حرفه‌ای ۴۹۰٬۰۰۰ است",
  Number(result.data?.plans?.pro?.price) === 490000 && Number(result.data?.plans?.pro?.discount) === 0,
  JSON.stringify(result.data?.plans?.pro || {})
);

result = await json(billingPath, {
  method: "PUT",
  cookie,
  body: { planPrices: { pro: 600000 }, planDiscounts: { pro: 25 } },
});
check(
  "قیمت و درصد تخفیف ذخیره می‌شوند",
  Number(result.data?.plans?.pro?.basePrice) === 600000 &&
    Number(result.data?.plans?.pro?.discount) === 25 &&
    Number(result.data?.plans?.pro?.price) === 450000,
  JSON.stringify(result.data?.plans?.pro || {})
);

result = await json(billingPath, { cookie });
check(
  "قیمت نهایی با تخفیف برمی‌گردد",
  Number(result.data?.plans?.pro?.price) === 450000,
  JSON.stringify(result.data?.plans?.pro || {})
);

result = await json(billingPath, {
  method: "PUT",
  cookie,
  body: { planDiscounts: { pro: 150 } },
});
check(
  "تخفیف بیشتر از ۱۰۰ به ۱۰۰ محدود می‌شود",
  Number(result.data?.plans?.pro?.discount) === 100 && Number(result.data?.plans?.pro?.price) === 0,
  JSON.stringify(result.data?.plans?.pro || {})
);
await json(billingPath, {
  method: "PUT",
  cookie,
  body: { planPrices: { pro: 600000 }, planDiscounts: { pro: 25 } },
});

// A discount is not allowed to break the bot sale flow.
result = await json("/api/admin/bot/connect", { method: "POST", cookie });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) => call(webhookPath, { method: "POST", body: update });
const callback = (chatId, fromId, data) => ({
  update_id: Math.floor(Math.random() * 1e9),
  callback_query: {
    id: `cb${Math.random()}`,
    from: { id: fromId, is_bot: false, first_name: "خریدار" },
    data,
    message: { message_id: 5, chat: { id: chatId, type: "private" } },
  },
});

await post(callback(880, 880, "sale:months:pro:3"));
const sale = await db.prepare("SELECT * FROM sales WHERE chat_id = 880 ORDER BY id DESC LIMIT 1").first();
check(
  "مبلغ سفارش ربات از قیمت تازه و تخفیف ساخته می‌شود",
  Number(sale?.amount) === 1350000,
  JSON.stringify(sale || {})
);

calls.length = 0;
await post(callback(880, 880, "sale:plans"));
check(
  "منوی تعرفه‌ها تخفیف را نشان می‌دهد",
  sendMessageText(880).includes("تخفیف"),
  sendMessageText(880)
);

// The customer portal shows the same monthly price.
result = await json("/api/admin/customers", {
  method: "POST",
  cookie,
  body: { username: "pricecheck", password: "secret123", plan: "pro", price: 0, status: "active" },
});
check("مشتری نمونه ساخته شد", result.response.ok, JSON.stringify(result.data));

result = await json("/api/portal/login", {
  method: "POST",
  body: { username: "pricecheck", password: "secret123" },
});
const portalCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مشتری به پنل برقرار است", Boolean(portalCookie), JSON.stringify(result.data));

result = await json("/api/portal/billing", { cookie: portalCookie });
check(
  "صفحهٔ تمدید مشتری قیمت تازه با تخفیف را نشان می‌دهد",
  Number(result.data?.monthlyPrice) === 450000,
  JSON.stringify(result.data?.monthlyPrice)
);

// Back to the factory numbers.
await json(billingPath, {
  method: "PUT",
  cookie,
  body: { planPrices: { pro: 490000 }, planDiscounts: { pro: 0 } },
});

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های قیمت و تخفیف موفق"}`);
process.exit(failures ? 1 : 0);
