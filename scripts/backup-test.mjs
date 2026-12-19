/**
 * Daily database backup test:
 * - with no bucket and no admin chat the job records a failure and keeps going,
 * - without R2 the file goes to the owner's Telegram chat as a document,
 * - with the BACKUPS bucket the file is stored there and old files are removed,
 * - a second run on the same day writes nothing,
 * - replaying the file puts deleted rows back with the exact text.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "backup-admin-password",
  PANEL_SECRET: "backuppanel",
  SESSION_SECRET: "backup-session",
  TELEGRAM_BOT_TOKEN: "",
};

function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, body) {
      objects.set(key, String(body));
    },
    async list({ prefix = "" } = {}) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) };
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

const realFetch = globalThis.fetch;
const telegramFiles = [];
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = raw.split("/").pop().split("?")[0];
  if (method === "sendDocument") {
    const form = init.body;
    const file = form.get("document");
    telegramFiles.push({
      chatId: String(form.get("chat_id")),
      name: String(file?.name || ""),
      text: typeof file?.text === "function" ? await file.text() : String(file),
    });
    return Response.json({ ok: true, result: { message_id: 5 } });
  }
  if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "backup_bot" } });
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

// Each call simulates a tick where the heavy five-minute jobs are due.
const runCron = async (env) => {
  await env.DB.prepare("UPDATE settings SET value = '0' WHERE key = 'server_heavy_at'")
    .run()
    .catch(() => {});
  await worker.scheduled({ scheduledTime: Date.now(), cron: "* * * * *" }, env, {});
};
const latestAudit = async (env, action) =>
  env.DB.prepare("SELECT detail FROM audit WHERE action = ? ORDER BY id DESC LIMIT 1").bind(action).first();
const clearDay = (env) => env.DB.prepare("DELETE FROM settings WHERE key = 'backup_last_day'").run();

console.log("منشی — daily database backup test\n");

const { env, db } = createEnv({ dbPath: ":memory:", vars });

/* 1. Nothing configured yet: the cron must not break, and the reason is logged. */
await runCron(env);
const failed = await latestAudit(env, "backup.failed");
check("بدون مقصد، کرون خطا نمی‌دهد و دلیل را ثبت می‌کند", Boolean(failed?.detail), String(failed?.detail || ""));

/* 2. Rows to export. */
const now = Date.now();
await env.DB.prepare(
  "INSERT INTO customers(username, name, pass_hash, plan, status, price, bot_limit, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
)
  .bind("backupshop", "فروشگاه پشتیبان", "pbkdf2$probe", "pro", "active", 490000, 2, "", now, now + 86400000)
  .run();
await env.DB.prepare("INSERT INTO messages(chat_id, direction, text, bot_id, created_at) VALUES (?, ?, ?, ?, ?)")
  .bind(4242, "in", "سلام، کوتیشن ' و خط جدید\nهمراه است", "main", now)
  .run();
await env.DB.prepare("INSERT INTO contacts(chat_id, bot_id, first_seen, last_seen) VALUES (?, ?, ?, ?)")
  .bind(4242, "main", now, now)
  .run();

/* 3. No bucket: the owner gets the file in Telegram instead. */
await env.DB.prepare("INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES ('admin_chat_id', '900', ?)")
  .bind(now)
  .run();
env.TELEGRAM_BOT_TOKEN = "123456:backup-token";
await clearDay(env);
// These rows are written behind the worker's back, so wait out its short
// settings memo (100ms) before the next cron run reads them.
await new Promise((resolve) => setTimeout(resolve, 150));
await runCron(env);
check("بدون باکت، پشتیبان به تلگرام مدیر می‌رود", telegramFiles.length === 1, String(telegramFiles.length));
const sentFile = telegramFiles[0] || {};
check("فایل تلگرام به مدیر فرستاده می‌شود", sentFile.chatId === "900", sentFile.chatId);
check("نام فایل تاریخ روز را دارد", /^sina_fxi-\d{4}-\d{2}-\d{2}\.sql$/.test(sentFile.name || ""), sentFile.name);
check("فایل تلگرام ردیف‌های دیتابیس را دارد", String(sentFile.text || "").includes('INSERT OR REPLACE INTO "messages"'));
const telegramDay = await env.DB.prepare("SELECT value FROM settings WHERE key = 'backup_last_key'").first();
check("مقصد تلگرام در تنظیمات ثبت می‌شود", String(telegramDay?.value || "").startsWith("telegram:900"), String(telegramDay?.value));

/* 4. With the bucket, the file goes to R2 and old files are removed. */
const bucket = fakeBucket();
env.BACKUPS = bucket;
const OLD_KEY = "d1/sina_fxi/2020-01-01.sql";
await bucket.put(OLD_KEY, "-- old\n");
const today = new Date().toISOString().slice(0, 10);
const key = `d1/sina_fxi/${today}.sql`;

const sentBefore = telegramFiles.length;
await clearDay(env);
await new Promise((resolve) => setTimeout(resolve, 150));
await runCron(env);
check("با باکت، فایل در R2 ذخیره می‌شود", bucket.objects.has(key), [...bucket.objects.keys()].join(", "));
check("فایل قدیمی‌تر از دورهٔ نگه‌داری پاک می‌شود", !bucket.objects.has(OLD_KEY));
check("با باکت، فایل دوباره به تلگرام نمی‌رود", telegramFiles.length === sentBefore, `${sentBefore} → ${telegramFiles.length}`);
const doneAudit = await latestAudit(env, "backup.done");
check("رویداد پشتیبان در audit ثبت می‌شود", String(doneAudit?.detail || "").startsWith(key), String(doneAudit?.detail || ""));

const sql = bucket.objects.get(key) || "";
check("پشتیبان در ابتدا توضیح روز را دارد", sql.startsWith(`-- monchi-bot backup ${today}`), sql.slice(0, 60));
check("پشتیبان ردیف‌های settings را دارد", sql.includes('INSERT OR REPLACE INTO "settings"'));
check("پشتیبان ردیف‌های customers را دارد", sql.includes('INSERT OR REPLACE INTO "customers"'));
check("پشتیبان ردیف‌های messages را دارد", sql.includes('INSERT OR REPLACE INTO "messages"'));
check("کوتیشن تک در متن درست فرار داده شده است", sql.includes("''"));
check("جدول‌های داخلی D1 در پشتیبان نیستند", !/INSERT OR REPLACE INTO "(sqlite_|d1_)/.test(sql));
check("هر ردیف در یک خط است", sql.split("\n").every((line) => !line.startsWith("INSERT") || line.endsWith(";")));

const sizeBefore = bucket.objects.size;
await runCron(env);
check("کرون دوم در همان روز فایل تازه نمی‌سازد", bucket.objects.size === sizeBefore, `${sizeBefore} → ${bucket.objects.size}`);

/* 5. Restore: delete the rows, replay the file, and read them back. */
await env.DB.prepare("DELETE FROM messages WHERE chat_id = 4242 AND direction = 'in'").run();
await env.DB.prepare("DELETE FROM customers WHERE username = 'backupshop'").run();
const gone = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id = 4242 AND direction = 'in'").first();
check("ردیف‌ها قبل از بازگردانی پاک شده‌اند", Number(gone?.n || 0) === 0, String(gone?.n));

for (const statement of sql.split("\n").filter((line) => line.startsWith("INSERT OR REPLACE INTO "))) {
  await env.DB.prepare(statement).run();
}

const back = await env.DB.prepare("SELECT text FROM messages WHERE chat_id = 4242 AND direction = 'in'").first();
check(
  "متن پیام با کوتیشن و خط جدید سالم برمی‌گردد",
  String(back?.text || "") === "سلام، کوتیشن ' و خط جدید\nهمراه است",
  JSON.stringify(back?.text || "")
);
const customer = await env.DB.prepare("SELECT plan, price FROM customers WHERE username = 'backupshop'").first();
check(
  "ردیف مشتری با مقدارهای عددی برمی‌گردد",
  Number(customer?.price || 0) === 490000 && customer?.plan === "pro",
  JSON.stringify(customer || {})
);

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — daily database backup");
process.exit(failures ? 1 : 0);
