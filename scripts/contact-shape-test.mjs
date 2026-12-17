import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";
import { ensureContactShape } from "../bot.js";

const vars = {
  ADMIN_PASSWORD: "contact-shape-password",
  PANEL_SECRET: "contactshape123",
  SESSION_SECRET: "contact-shape-session",
  TELEGRAM_BOT_TOKEN: "123456:MAIN_TOKEN_VALUE",
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
let failures = 0;

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

await worker.fetch(new Request(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), env);

db.prepare("DROP TABLE IF EXISTS contacts").run();
db.prepare(`
  CREATE TABLE contacts (
    chat_id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    last_name TEXT,
    business_connection_id TEXT,
    msg_count INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    last_away_at INTEGER NOT NULL DEFAULT 0,
    last_ack_at INTEGER NOT NULL DEFAULT 0,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    avatar_file_id TEXT NOT NULL DEFAULT '',
    avatar_at INTEGER NOT NULL DEFAULT 0,
    bot_id TEXT NOT NULL DEFAULT 'main',
    tags TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    last_media_at INTEGER NOT NULL DEFAULT 0,
    last_followup_at INTEGER NOT NULL DEFAULT 0
  )
`).run();

const rows = [
  [100, "ali", "Ali", "A", null, 3, 1, 0, 0, 0, 1000, 2000, "", 0, "main", "", "", 0, 0],
  [200, "reza", "Reza", "B", "bc-old", 7, 2, 1, 5, 6, 1100, 2100, "file", 9, "main", "tag", "note", 7, 8],
];
for (const row of rows) {
  const r = await (await db.prepare(`
    INSERT INTO contacts(
      chat_id, username, first_name, last_name, business_connection_id, msg_count, unread,
      blocked, last_away_at, last_ack_at, first_seen, last_seen, avatar_file_id, avatar_at,
      bot_id, tags, note, last_media_at, last_followup_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)).bind(...row).run();
  console.log("inserted", row[0], r);
}

console.log("before count:", (await db.prepare("SELECT COUNT(*) c FROM contacts").all()).results[0].c);
console.log("before pk:", (await db.prepare("PRAGMA table_info(contacts)").all()).results.filter((r) => r.pk > 0).map((r) => r.name));

await ensureContactShape(env);

console.log("after pk:", (await db.prepare("PRAGMA table_info(contacts)").all()).results.filter((r) => r.pk > 0).map((r) => r.name));
const legacyName = "contacts_legacy_" + new Date().toISOString().slice(0, 10).replace(/-/g, "");
console.log("legacy count:", (await db.prepare(`SELECT COUNT(*) c FROM ${legacyName}`).all()).results[0].c);
const count = (await db.prepare("SELECT COUNT(*) c FROM contacts").all()).results[0].c;
check("همهٔ ردیف‌ها ماندند", Number(count) === rows.length, String(count));

const first = (await db.prepare("SELECT * FROM contacts WHERE chat_id = 100").all()).results[0];
check("ردیف عادی حفظ شد", first && first.username === "ali" && first.bot_id === "main" && String(first.business_connection_id || "") === "", JSON.stringify(first));

const second = (await db.prepare("SELECT * FROM contacts WHERE chat_id = 200").all()).results[0];
check("ردیف Business حفظ شد", second && second.username === "reza" && second.business_connection_id === "bc-old" && second.tags === "tag" && second.note === "note", JSON.stringify(second));

await db.prepare("INSERT INTO contacts(chat_id, bot_id, business_connection_id, first_seen, last_seen) VALUES (100, 'bot-2', 'bc-2', 1, 2)").bind().run();
const sameChatCount = (await db.prepare("SELECT COUNT(*) c FROM contacts WHERE chat_id = 100").all()).results[0].c;
check("chat_id تکراری با کلید ترکیبی مجاز است", Number(sameChatCount) === 2, String(sameChatCount));

db.close();
console.log(failures ? `\n${failures} ناموفق` : "\nهمهٔ تست‌های شکل مخاطب موفق");
process.exit(failures ? 1 : 0);
NODE