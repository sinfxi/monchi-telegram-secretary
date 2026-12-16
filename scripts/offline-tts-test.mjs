import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "sinafxi";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "offlinetest",
    SESSION_SECRET: "offline-session",
    TELEGRAM_BOT_TOKEN: "999999:offline-test-token",
  },
});

const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (raw.startsWith("https://api.telegram.org/")) {
    const method = raw.split("/").pop().split("?")[0];
    const payload = init?.body && typeof init.body === "string" ? (() => { try { return JSON.parse(init.body); } catch { return {}; } })() : {};
    if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "offline_bot" } });
    if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } });
    sent.push({ method, payload });
    return Response.json({ ok: true, result: { message_id: 10 } });
  }
  return realFetch(url, init);
};

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log("  ok  " + name);
  else { failures += 1; console.error("  FAIL " + name + (extra ? " — " + extra : "")); }
}

async function call(path, opts = {}) {
  const headers = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const response = await worker.fetch(new Request(base + path, { method: opts.method || "GET", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }), env);
  let data = {};
  try { data = await response.json(); } catch { data = {}; }
  return { response, data };
}

async function telegram(payload) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'webhook_secret'").first();
  const r = await worker.fetch(new Request(base + "/api/tg/" + row.value, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": row.value },
    body: JSON.stringify(payload),
  }), env);
  if (r.status !== 200) console.error("WEBHOOK", r.status, await r.text());
}

let updateId = 7000;
await call("/api/public/config");
await env.DB.prepare("UPDATE settings SET value = '777' WHERE key = 'admin_chat_id'").run();
await env.DB.prepare("UPDATE settings SET value = 'offlinewebhooksecret123' WHERE key = 'webhook_secret'").run();
await new Promise((r) => setTimeout(r, 5200));

console.log("offline TTS test\n");

sent.length = 0;
await telegram({ update_id: ++updateId, message: { message_id: ++updateId, from: { id: 777, is_bot: false, first_name: "admin" }, chat: { id: 777, type: "private" }, date: Math.floor(Date.now() / 1000), text: "/voice سلام دنیا" } });

console.log("SENT:", JSON.stringify(sent.map(s=>({m:s.method,t:s.payload&&s.payload.text}))))
check("audio sent", sent.some((m) => m.method === "sendVoice" || m.method === "sendAudio"), JSON.stringify(sent.map((s) => s.method)));
if (sent.find((m) => m.method === "sendVoice" || m.method === "sendAudio")) {
  console.log(JSON.stringify(sent));
}

globalThis.fetch = realFetch;
db.close();
if (failures) { console.error("\n" + failures + " failed"); process.exit(1); }
console.log("\nall offline TTS tests passed");
