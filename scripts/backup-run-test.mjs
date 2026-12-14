import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "backuptest-admin";
const { env, db } = createEnv({ dbPath: ":memory:", vars: { ADMIN_PASSWORD: adminPassword, PANEL_SECRET: "b", SESSION_SECRET: "s", TELEGRAM_BOT_TOKEN: "111:tok" } });

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (raw.startsWith("https://api.telegram.org/")) return Response.json({ ok: true, result: { message_id: 1 } });
  return realFetch(url, init);
};

let failures = 0;
function check(name, cond, extra = "") { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name}${extra ? " — " + extra : ""}`); } }
async function call(path, opts = {}) {
  const headers = {}; if (opts.cookie) headers.cookie = opts.cookie; if (opts.body !== undefined) headers["content-type"] = "application/json";
  const r = await worker.fetch(new Request(`${base}${path}`, { method: opts.method || "GET", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }), env);
  let d = {}; try { d = await r.json(); } catch {}
  return { response: r, data: d };
}

let result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
let adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("admin login", result.response.status === 200);

// clear today's marker so backup runs
await env.DB.prepare("DELETE FROM settings WHERE key = 'backup_last_day'").run();
await env.DB.prepare("UPDATE settings SET value = '777' WHERE key = 'admin_chat_id'").run();

result = await call("/api/admin/backup/run", { method: "POST", cookie: adminCookie });
check("backup run ok", result.response.status === 200, JSON.stringify(result.data));
check("has tables/rows", Number(result.data.tables) > 0 && Number(result.data.rows) >= 0, JSON.stringify(result.data));

globalThis.fetch = realFetch;
db.close();
if (failures) { console.error(`\n${failures} failed`); process.exit(1); }
console.log("\nall backup-run tests passed");
