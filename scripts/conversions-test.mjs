import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "convertstest-admin";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: { ADMIN_PASSWORD: adminPassword, PANEL_SECRET: "u", SESSION_SECRET: "s", TELEGRAM_BOT_TOKEN: "111:tok" },
});

let failures = 0;
function check(name, cond, extra = "") { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name}${extra ? " — " + extra : ""}`); } }
async function call(path, opts = {}) {
  const headers = {}; if (opts.cookie) headers.cookie = opts.cookie; if (opts.body !== undefined) headers["content-type"] = "application/json";
  const r = await worker.fetch(new Request(`${base}${path}`, { method: opts.method || "GET", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }), env);
  let d = {}; try { d = await r.json(); } catch {}
  return { response: r, data: d };
}

let result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
const adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("admin login", result.response.status === 200);

await env.DB.prepare("INSERT INTO contacts(chat_id, first_name, first_seen, last_seen) VALUES (?,?,?,?)").bind(777, "Ali", Date.now(), Date.now()).run();
const now = Date.now();
const rows = [
  ["tts", "ok", "777", "main", "صدای ربات", now],
  ["tts", "ok", "777", "main", "صدای کلون‌شده", now - 1000],
  ["tts", "failed", "777", "main", "no audio", now - 2000],
  ["clone", "ok", "777", "main", "fa", now - 3000],
  ["video", "failed", "777", "main", "مربع نیست", now - 4000],
];
for (const r of rows) {
  await env.DB.prepare("INSERT INTO conversions(kind, status, chat_id, bot_id, detail, created_at) VALUES (?,?,?,?,?,?)").bind(...r).run();
}

result = await call("/api/admin/conversions", { cookie: adminCookie });
check("endpoint ok", result.response.status === 200, JSON.stringify(result.data));
const data = result.data;
check("totals count", data.totals?.total === 5, JSON.stringify(data.totals));
check("totals ok/failed", data.totals?.ok === 3 && data.totals?.failed === 2, JSON.stringify(data.totals));
check("tts counts", data.kinds?.tts?.total === 3 && data.kinds.tts.ok === 2 && data.kinds.tts.failed === 1, JSON.stringify(data.kinds));
check("clone counts", data.kinds?.clone?.total === 1 && data.kinds.clone.ok === 1, JSON.stringify(data.kinds));
check("video counts", data.kinds?.video?.total === 1 && data.kinds.video.failed === 1, JSON.stringify(data.kinds));
check("latest list", Array.isArray(data.latest) && data.latest.length === 5, JSON.stringify(data.latest));
check("latest newest first", data.latest?.[0]?.kind === "tts" && data.latest[0].detail === "صدای ربات", JSON.stringify(data.latest?.[0]));
check("latest has name", data.latest?.[0]?.name === "Ali", JSON.stringify(data.latest?.[0]));
check("today counts", data.totals?.todayOk === 3 && data.totals?.todayFailed === 2, JSON.stringify(data.totals));

db.close();
if (failures) { console.error(`\n${failures} failed`); process.exit(1); }
console.log("\nall conversions tests passed");
