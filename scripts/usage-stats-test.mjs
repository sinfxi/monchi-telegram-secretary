import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "usagetest-admin";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: { ADMIN_PASSWORD: adminPassword, PANEL_SECRET: "u", SESSION_SECRET: "s", TELEGRAM_BOT_TOKEN: "111:tok" },
});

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

// login
let result = await call("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
let adminCookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("admin login", result.response.status === 200);

// create a customer with pro plan and telegram chat id
result = await call("/api/admin/customers", { method: "POST", cookie: adminCookie, body: { username: "voiceuser", name: "Voice User", plan: "pro", status: "active", price: 1000, password: "pass1234" } });
check("customer created", result.response.status === 200, JSON.stringify(result.data));
await env.DB.prepare("UPDATE customers SET telegram_chat_id = '555' WHERE username = 'voiceuser'").run();

// insert a voice_usage row for that chat
await env.DB.prepare("INSERT INTO voice_usage(chat_id, bot_id, robot_used, own_used, updated_at) VALUES (?,?,?, ?,?)").bind("555", "main", 3, 7, Date.now()).run();

// call usage-stats
result = await call("/api/admin/usage-stats", { cookie: adminCookie });
check("endpoint ok", result.response.status === 200, JSON.stringify(result.data));
const u = (result.data.users || []).find((x) => String(x.chatId) === "555");
check("user present", Boolean(u), JSON.stringify(result.data.users));
check("plan is pro", u && u.plan === "pro", JSON.stringify(u));

globalThis.fetch = realFetch;
db.close();
if (failures) { console.error(`\n${failures} failed`); process.exit(1); }
console.log("\nall usage-stats tests passed");
