/**
 * Regression test for outbound replay:
 * - a transient send failure (5xx / 429 / network) is stored and replayed,
 * - a permanent one (400 chat not found) is never queued,
 * - the backoff grows between attempts and stops at a dead letter,
 * - a row left in 'sending' by a dead Worker is picked up again,
 * - old history is pruned so the queue cannot grow without bound.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "outbound-password",
  PANEL_SECRET: "outboundretry1",
  SESSION_SECRET: "outbound-session",
  TELEGRAM_BOT_TOKEN: "123456:OUTBOUND_TOKEN",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
let cookie = "";
let failures = 0;

// How each chat answers right now: "ok" | "500" | "400" | "429".
const chatMode = new Map();
const delivered = [];

const realFetch = globalThis.fetch;
const telegramResponse = (status, payload) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (!url.startsWith("https://api.telegram.org/")) return realFetch(input, init);
  const method = url.split("/").pop().split("?")[0];
  let body = {};
  try {
    body = init.body ? JSON.parse(init.body) : {};
  } catch {
    body = {};
  }
  if (method === "getMe")
    return telegramResponse(200, { ok: true, result: { id: 9, is_bot: true, username: "outbound_bot" } });
  if (method === "getWebhookInfo")
    return telegramResponse(200, {
      ok: true,
      result: { url: "", pending_update_count: 0, last_error_message: "" },
    });
  if (method === "sendMessage") {
    const mode = chatMode.get(Number(body.chat_id)) || "ok";
    if (mode === "ok") {
      delivered.push(body);
      return telegramResponse(200, { ok: true, result: { message_id: delivered.length } });
    }
    if (mode === "500")
      return telegramResponse(500, {
        ok: false,
        error_code: 500,
        description: "Internal Server Error",
      });
    if (mode === "429")
      return telegramResponse(429, {
        ok: false,
        error_code: 429,
        description: "Too Many Requests: retry after 120",
        parameters: { retry_after: 120 },
      });
    return telegramResponse(400, {
      ok: false,
      error_code: 400,
      description: "Bad Request: chat not found",
    });
  }
  return telegramResponse(200, { ok: true, result: true });
};

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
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
const privateMessage = (updateId, chatId, text) => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    from: { id: chatId, is_bot: false, first_name: "Guest" },
    chat: { id: chatId, type: "private" },
    date: Math.floor(Date.now() / 1000),
    text,
  },
});

const runCron = () => worker.scheduled({ scheduledTime: Date.now(), cron: "* * * * *" }, env, {});
const queueRows = async () =>
  (await env.DB.prepare("SELECT * FROM outbound_retry ORDER BY id").all()).results || [];
const rowFor = async (chatId) =>
  (await queueRows()).find((row) => Number(row.chat_id) === Number(chatId)) || null;
const makeDue = (chatId) =>
  env.DB.prepare("UPDATE outbound_retry SET next_attempt_at = 0 WHERE chat_id = ?").bind(chatId).run();

console.log("منشی — بازپخش خودکار پیام‌های خروجی\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200);

result = await saveSettings({
  admin_chat_id: "900",
  subscription_enforcement: "0",
  secretary_enabled: "1",
  feature_auto_reply: "1",
  feature_cooldown: "0",
  work_hours: Array.from({ length: 7 }, () => ({ on: true, from: "00:00", to: "23:59" })),
});
check("تنظیمات ذخیره شد", result.response.status === 200, String(result.data?.message || ""));

result = await json("/api/admin/rules", {
  method: "POST",
  body: { name: "سلام", keywords: ["سلام"], match_type: "any", reply: "پاسخ تست بازپخش", enabled: true },
});
check("قاعدهٔ آزمایش ساخته شد", result.response.status === 200, String(result.data?.message || ""));

result = await json("/api/admin/bot/connect", { method: "POST" });
const webhookPath = String(result.data?.webhookUrl || "").replace(base, "");
const post = (update) => call(webhookPath, { method: "POST", body: update });

/* 1. A 5xx from Telegram is stored instead of being dropped. */
chatMode.set(7101, "500");
await post(privateMessage(201, 7101, "سلام"));
let row = await rowFor(7101);
check("خطای ۵۰۰ در صف بازپخش ذخیره می‌شود", row?.state === "pending", JSON.stringify(row));
check("پیام ناموفق هنوز هیچ تلاشی مصرف نکرده است", Number(row?.attempts) === 0, String(row?.attempts));
check("متد ذخیره‌شده sendMessage است", row?.method === "sendMessage", String(row?.method));
check("متن خطای تلگرام روی ردیف ثبت شده است", /500|internal server error/i.test(String(row?.last_error)), String(row?.last_error));
check("زمان بازپخش در آینده است", Number(row?.next_attempt_at) > Date.now(), String(row?.next_attempt_at));

/* 2. A permanent rejection is not queued at all. */
chatMode.set(7102, "400");
await post(privateMessage(202, 7102, "سلام"));
check("خطای دائمی (چت پیدا نشد) در صف نمی‌نشیند", (await rowFor(7102)) === null);

/* 3. A 429 keeps Telegram's own retry_after instead of a guessed delay. */
chatMode.set(7103, "429");
await post(privateMessage(203, 7103, "سلام"));
row = await rowFor(7103);
let wait = Number(row?.next_attempt_at || 0) - Date.now();
check("خطای ۴۲۹ ذخیره می‌شود", Boolean(row), JSON.stringify(row));
check("مهلت ۴۲۹ از retry_after تلگرام می‌آید", wait > 110_000 && wait <= 125_000, String(wait));

/* 4. The cron replay delivers the stored message and closes the row. */
chatMode.set(7101, "ok");
const beforeReplay = delivered.filter((item) => Number(item.chat_id) === 7101).length;
await makeDue(7101);
await runCron();
row = await rowFor(7101);
check("بازپخش موفق ردیف را «ارسال‌شده» می‌کند", row?.state === "sent", JSON.stringify(row));
check(
  "پیام بازپخش‌شده واقعاً به تلگرام رفت",
  delivered.filter((item) => Number(item.chat_id) === 7101).length === beforeReplay + 1
);

/* 5. A replay that fails again waits longer the next time. */
chatMode.set(7105, "500");
await post(privateMessage(205, 7105, "سلام"));
await makeDue(7105);
await runCron();
row = await rowFor(7105);
let delay = Number(row?.next_attempt_at || 0) - Date.now();
check(
  "تلاش دوم با تاخیر کوتاه زمان‌بندی می‌شود",
  Number(row?.attempts) === 1 && delay > 20_000 && delay <= 40_000,
  `attempts=${row?.attempts} delay=${delay}`
);
await makeDue(7105);
await runCron();
row = await rowFor(7105);
delay = Number(row?.next_attempt_at || 0) - Date.now();
check(
  "تلاش سوم تاخیر طولانی‌تری دارد",
  Number(row?.attempts) === 2 && delay > 100_000,
  `attempts=${row?.attempts} delay=${delay}`
);

/* 6. After the last attempt the row becomes a dead letter. */
for (let attempt = 0; attempt < 4; attempt += 1) {
  await makeDue(7105);
  await runCron();
}
row = await rowFor(7105);
check("پس از پایان تلاش‌ها به dead-letter می‌رسد", row?.state === "dead", JSON.stringify(row));
check("تعداد تلاش از سقف پنج عبور نمی‌کند", Number(row?.attempts) === 5, String(row?.attempts));
const deadAudit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'outbound.dead'").first();
check("رویداد outbound.dead در audit ثبت شده است", Number(deadAudit?.n || 0) >= 1, String(deadAudit?.n));

/* 6b. The owner is warned on Telegram when a message becomes a dead letter. */
const deadAlerts = delivered.filter(
  (item) => Number(item.chat_id) === 900 && /dead-letter/.test(String(item.text))
);
check("هشدار dead-letter برای ادمین فرستاده می‌شود", deadAlerts.length === 1, String(deadAlerts.length));
check(
  "هشدار شامل مقصد و خطای تلگرام است",
  /7105/.test(String(deadAlerts.at(-1)?.text || "")) &&
    /Internal Server Error/i.test(String(deadAlerts.at(-1)?.text || "")),
  String(deadAlerts.at(-1)?.text || "")
);

/* 6c. Without an admin chat id there is nobody to warn. */
await saveSettings({ admin_chat_id: "" });
chatMode.set(7108, "500");
await post(privateMessage(208, 7108, "سلام"));
await env.DB.prepare("UPDATE outbound_retry SET attempts = 4 WHERE chat_id = 7108").run();
await makeDue(7108);
const alertsBefore = deadAlerts.length;
await runCron();
row = await rowFor(7108);
const alertsAfter = delivered.filter(
  (item) => Number(item.chat_id) === 900 && /dead-letter/.test(String(item.text))
).length;
check(
  "بدون شناسهٔ ادمین هشداری نمی‌رود",
  row?.state === "dead" && alertsAfter === alertsBefore,
  `state=${row?.state} alerts=${alertsBefore}->${alertsAfter}`
);

/* 7. A row claimed by a Worker that died mid-send is replayed on a later tick. */
await env.DB.prepare(
  `INSERT INTO outbound_retry(
     bot_id, method, payload, chat_id, attempts, next_attempt_at, last_error, state, created_at, updated_at
   ) VALUES ('main', 'sendMessage', ?, 7106, 2, 0, '', 'sending', ?, ?)`
)
  .bind(
    JSON.stringify({ chat_id: 7106, text: "پیام بازیابی‌شده" }),
    Date.now() - 20 * 60_000,
    Date.now() - 20 * 60_000
  )
  .run();
await runCron();
row = await rowFor(7106);
check("ردیف گیرکرده در sending دوباره پردازش می‌شود", row?.state === "sent", JSON.stringify(row));

/* 8. Old delivered history is pruned. */
await env.DB.prepare(
  `INSERT INTO outbound_retry(
     bot_id, method, payload, chat_id, attempts, next_attempt_at, last_error, state, created_at, updated_at
   ) VALUES ('main', 'sendMessage', '{}', 7107, 1, 0, '', 'sent', ?, ?)`
)
  .bind(Date.now() - 8 * 24 * 60 * 60_000, Date.now() - 8 * 24 * 60 * 60_000)
  .run();
await runCron();
check("ردیف‌های تاریخی قدیمی پاک می‌شوند", (await rowFor(7107)) === null);

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — outbound replay");
process.exit(failures ? 1 : 0);
