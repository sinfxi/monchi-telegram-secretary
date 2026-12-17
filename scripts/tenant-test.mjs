/**
 * Multi-bot isolation test: a panel can hold several bots with their own tokens,
 * so each bot must answer with its own token and its webhook secret must not be
 * reusable for another bot. Only the Telegram network boundary is mocked.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "tenant-test-password",
  PANEL_SECRET: "tenanttest123",
  SESSION_SECRET: "tenant-test-session",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const TOKEN_A = `111111:${"A".repeat(30)}`;
const TOKEN_B = `222222:${"B".repeat(30)}`;
const calls = [];
let cookie = "";
let failures = 0;
let updateId = 1000;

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
  const match = url.match(/\/bot([^/]+)\/([A-Za-z]+)$/);
  const token = match?.[1] || "";
  const method = match?.[2] || "";
  let body = {};
  try {
    body = init.body ? JSON.parse(init.body) : {};
  } catch {
    body = {};
  }
  calls.push({ token, method, body });
  let result = true;
  if (method === "getMe") {
    result = {
      id: token === TOKEN_A ? 111111 : 222222,
      is_bot: true,
      username: token === TOKEN_A ? "tenant_bot_a" : "tenant_bot_b",
    };
  }
  if (method === "sendMessage") result = { message_id: calls.length };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function call(path, { method = "GET", body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (path.startsWith("/api/tg/") && !init.headers["x-telegram-bot-api-secret-token"]) {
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

const messageUpdate = (chatId, text, name = "مشتری") => {
  updateId += 1;
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      from: { id: chatId, is_bot: false, first_name: name },
      chat: { id: chatId, type: "private" },
      date: Math.floor(Date.now() / 1000),
      text,
    },
  };
};

const lastSend = () => calls.filter((item) => item.method === "sendMessage").at(-1);

console.log("منشی — multi-bot isolation test\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200 && cookie.includes("monchi_session"));

/* two bots, one panel */
result = await json("/api/admin/bots", { method: "POST", body: { token: TOKEN_A, label: "A" } });
const botA = {
  id: String(result.data?.id || ""),
  webhook: String(result.data?.webhookUrl || "").replace(base, ""),
  username: String(result.data?.username || ""),
};
check(
  "ربات اول با توکن خودش ثبت می‌شود",
  result.response.status === 200 && botA.username === "tenant_bot_a" && botA.id.startsWith("b"),
  JSON.stringify(result.data?.error || result.data?.lastError || result.data?.username)
);

result = await json("/api/admin/bots", { method: "POST", body: { token: TOKEN_B, label: "B" } });
const botB = {
  id: String(result.data?.id || ""),
  webhook: String(result.data?.webhookUrl || "").replace(base, ""),
  username: String(result.data?.username || ""),
};
check(
  "ربات دوم با توکن خودش ثبت می‌شود",
  result.response.status === 200 && botB.username === "tenant_bot_b" && botB.id !== botA.id
);

const secretA = botA.webhook.split("/").pop();
const secretB = botB.webhook.split("/").pop();
check("هر ربات کلید وبهوک جداگانه دارد", secretA !== secretB && secretA.length === 48 && secretB.length === 48);

const stored = await env.DB.prepare("SELECT token_enc FROM bots WHERE id = ?").bind(botA.id).first();
check(
  "توکن در دیتابیس رمزشده است",
  Boolean(stored?.token_enc) && !String(stored.token_enc).includes(TOKEN_A)
);

/* each bot replies with its own token */
await json("/api/admin/rules", {
  method: "POST",
  body: {
    name: "قیمت",
    keywords: ["قیمت"],
    match_type: "contains",
    reply: "تعرفه ۲۵۰ هزار تومان",
    enabled: true,
    priority: 1,
  },
});

result = await call(botA.webhook, { method: "POST", body: messageUpdate(1001, "قیمت چنده؟") });
check("وبهوک ربات اول پذیرفته می‌شود", result.status === 200, String(result.status));
const sendA = lastSend();
check(
  "پاسخ ربات اول با توکن ربات اول می‌رود",
  sendA?.token === TOKEN_A && sendA?.body.chat_id === 1001 && sendA?.body.text.includes("۲۵۰"),
  JSON.stringify({ token: sendA?.token?.slice(0, 6), chat: sendA?.body.chat_id })
);

result = await call(botB.webhook, { method: "POST", body: messageUpdate(2002, "قیمت چنده؟") });
check("وبهوک ربات دوم پذیرفته می‌شود", result.status === 200, String(result.status));
const sendB = lastSend();
check(
  "پاسخ ربات دوم با توکن ربات دوم می‌رود",
  sendB?.token === TOKEN_B && sendB?.body.chat_id === 2002 && sendB?.body.text.includes("۲۵۰"),
  JSON.stringify({ token: sendB?.token?.slice(0, 6), chat: sendB?.body.chat_id })
);

const contactA = await env.DB.prepare("SELECT bot_id FROM contacts WHERE chat_id = ?").bind(1001).first();
const contactB = await env.DB.prepare("SELECT bot_id FROM contacts WHERE chat_id = ?").bind(2002).first();
check("مخاطب ربات اول به همان ربات نسبت داده شده", contactA?.bot_id === botA.id, String(contactA?.bot_id));
check("مخاطب ربات دوم به همان ربات نسبت داده شده", contactB?.bot_id === botB.id, String(contactB?.bot_id));

/* Business updates for an extra bot must use that bot's token too */
// Only the Telegram account linked to the bot may connect it to Business.
await env.DB.prepare("UPDATE bots SET owner_telegram_id = 9 WHERE id = ?").bind(botB.id).run();
const now = Math.floor(Date.now() / 1000);
await call(botB.webhook, {
  method: "POST",
  body: {
    update_id: (updateId += 1),
    business_connection: {
      id: "bc-tenant",
      user: { id: 9, is_bot: false, first_name: "Owner" },
      user_chat_id: 909,
      date: now,
      is_enabled: true,
      rights: { can_reply: true },
    },
  },
});
const connectionRow = await env.DB.prepare(
  "SELECT bot_id FROM business_connections WHERE id = 'bc-tenant'"
).first();
check("اتصال Business به ربات درست نسبت داده شده", connectionRow?.bot_id === botB.id, String(connectionRow?.bot_id));

await call(botB.webhook, {
  method: "POST",
  body: {
    update_id: (updateId += 1),
    business_message: {
      message_id: 77,
      business_connection_id: "bc-tenant",
      from: { id: 5005, is_bot: false, first_name: "Customer" },
      chat: { id: 5005, type: "private", first_name: "Customer" },
      date: now,
      text: "قیمت؟",
    },
  },
});
const businessSend = lastSend();
check(
  "پاسخ Business ربات دوم با توکن همان ربات ارسال می‌شود",
  businessSend?.token === TOKEN_B && businessSend?.body.business_connection_id === "bc-tenant",
  JSON.stringify({ token: businessSend?.token?.slice(0, 6), text: businessSend?.body.text?.slice(0, 20) })
);

/* secrets are not interchangeable */
result = await call(botA.webhook, {
  method: "POST",
  body: messageUpdate(1001, "سلام"),
  headers: { "x-telegram-bot-api-secret-token": secretB },
});
check("کلید ربات دوم روی وبهوک ربات اول رد می‌شود", result.status === 401);

result = await worker.fetch(
  new Request(`${base}${botA.webhook}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(messageUpdate(1001, "سلام")),
  }),
  env
);
check("وبهوک بدون هدر secret رد می‌شود", result.status === 401);

result = await call(`/api/tg/${"f".repeat(48)}`, { method: "POST", body: messageUpdate(1001, "سلام") });
check("کلید ناشناخته 404 است", result.status === 404);

/* removing a bot revokes its webhook */
result = await json(`/api/admin/bots/${botA.id}`, { method: "DELETE" });
check("ربات اول حذف می‌شود", result.response.status === 200);
check(
  "وبهوک ربات حذف‌شده بسته است",
  (await call(botA.webhook, { method: "POST", body: messageUpdate(1001, "سلام") })).status === 404
);
check(
  "ربات دوم بعد از حذف ربات اول سالم است",
  (await call(botB.webhook, { method: "POST", body: messageUpdate(2002, "قیمت؟") })).status === 200
);

/* the backup deployment must never claim the webhook */
env.PRIMARY_ORIGIN = "https://primary.example";
result = await json("/api/admin/overview");
check(
  "نسخهٔ پشتیبان وبهوک را از نسخهٔ اصلی اعلام می‌کند",
  result.data.status?.webhookRemote === true &&
    result.data.status?.webhookConfigured === false &&
    result.data.status?.webhookIssue === "remote_primary" &&
    result.data.status?.primaryOrigin === "https://primary.example",
  JSON.stringify(result.data.status)
);
result = await json("/api/admin/bots", { method: "POST", body: { token: TOKEN_A, label: "secondary" } });
check("افزودن ربات روی نسخهٔ پشتیبان مسدود است", result.response.status === 409);

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? `${failures} تست ناموفق` : "همه تست‌های چندرباتی موفق"}`);
process.exit(failures ? 1 : 0);
