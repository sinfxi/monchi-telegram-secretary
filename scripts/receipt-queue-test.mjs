/**
 * Receipt notices through the outbound queue:
 * - when Telegram fails with a 5xx, approving a receipt still succeeds,
 * - the customer notice lands in outbound_retry instead of being lost,
 * - the queued row keeps the chat id and the bot id of the receipt.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "receipt-queue-admin";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "queuepanel",
    SESSION_SECRET: "queue-session",
    TELEGRAM_BOT_TOKEN: "999999:queue-test-token",
  },
});

let telegramDown = true;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = raw.split("/").pop().split("?")[0];
  if (method === "sendMessage" && telegramDown) {
    return Response.json({ ok: false, error_code: 500, description: "Internal Server Error" }, { status: 500 });
  }
  if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "queue_bot" } });
  return Response.json({ ok: true, result: true });
};

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function call(path, { method = "GET", body, cookie = "" } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await worker.fetch(
    new Request(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env
  );
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  return { response, data, cookie: String(response.headers.get("set-cookie") || "").split(";")[0] };
}

console.log("منشی — receipt queue test\n");

let result = await call("/api/auth/login", {
  method: "POST",
  body: { username: "admin", password: adminPassword },
});
const adminCookie = result.cookie;
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(adminCookie), String(result.response.status));

const now = Date.now();
await env.DB.prepare(
  `INSERT INTO receipts(id, bot_id, chat_id, telegram_user_id, name, username, file_id, file_type, caption, source, status, created_at)
   VALUES (501, 'main', 777001, 777001, 'مشتری آزمایشی', 'queue_user', 'file-1', 'photo', 'رسید', 'chat', 'pending', ?)`
)
  .bind(now)
  .run();

result = await call("/api/admin/receipts/501/approve", { method: "POST", cookie: adminCookie });
check("تأیید رسید با وجود خطای تلگرام انجام می‌شود", result.response.status === 200, JSON.stringify(result.data).slice(0, 200));

const receiptRow = await env.DB.prepare("SELECT status FROM receipts WHERE id = 501").first();
check("وضعیت رسید تأییدشده ذخیره می‌شود", receiptRow?.status === "approved", String(receiptRow?.status));

const queued = await env.DB.prepare(
  "SELECT id, bot_id, method, chat_id, state, attempts, payload FROM outbound_retry ORDER BY id DESC LIMIT 1"
).first();
check("پیام تأیید رسید در صف بازپخش ذخیره می‌شود", Boolean(queued), JSON.stringify(queued || {}));
check("صف به ربات درست وصل است", String(queued?.bot_id || "") === "main", String(queued?.bot_id));
check("صف به گفتگوی مشتری وصل است", Number(queued?.chat_id || 0) === 777001, String(queued?.chat_id));
check("ردیف صف در وضعیت انتظار است", String(queued?.state || "") === "pending", String(queued?.state));
check(
  "متن پیام تأیید در صف ذخیره شده است",
  String(queued?.payload || "").includes("تأیید شد"),
  String(queued?.payload || "").slice(0, 120)
);

/* پس از بازگشت تلگرام، کرون همان ردیف را می‌فرستد و از صف خارج می‌کند. */
telegramDown = false;
// زمان انتظار صف را می‌گذرانیم تا کرون همین حالا آن را بردارد.
await env.DB.prepare("UPDATE outbound_retry SET next_attempt_at = ? WHERE id = ?")
  .bind(Date.now() - 1000, queued?.id || 0)
  .run();
await worker.scheduled({ cron: "*/1 * * * *" }, env, { waitUntil() {} });
const afterReplay = await env.DB.prepare("SELECT state FROM outbound_retry WHERE id = ?")
  .bind(queued?.id || 0)
  .first();
check("کرون پیام را دوباره می‌فرستد", String(afterReplay?.state || "") === "sent", String(afterReplay?.state));

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — receipt queue");
process.exit(failures ? 1 : 0);
