import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "sinafxi";
const cloneUrl = "http://clone.test.local";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "clonetest",
    SESSION_SECRET: "clone-session",
    TELEGRAM_BOT_TOKEN: "999999:clone-test-token",
  },
});

const sent = [];
const cloneCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (raw.startsWith("https://api.telegram.org/")) {
    const method = raw.split("/").pop().split("?")[0];
    const payload = init?.body && typeof init.body === "string" ? (() => { try { return JSON.parse(init.body); } catch { return {}; } })() : {};
    if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "clone_bot" } });
    if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } });
    if (method === "getFile") return Response.json({ ok: true, result: { file_path: "voice/sample.ogg" } });
    if (raw.includes("/file/bot")) return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "audio/ogg" } });
    sent.push({ method, payload });
    return Response.json({ ok: true, result: { message_id: 10 } });
  }
  if (raw.startsWith(cloneUrl)) {
    const path = raw.slice(cloneUrl.length);
    cloneCalls.push({ path, method: init?.method || "GET" });
    if (path === "/clone") {
      return Response.json({ id: "clone_42" });
    }
    if (path === "/speak") {
      return new Response(new Uint8Array(1024).fill(7), { status: 200, headers: { "content-type": "audio/wav" } });
    }
    return new Response("not found", { status: 404 });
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

let updateId = 8000;
await call("/api/public/config");
await env.DB.prepare("UPDATE settings SET value = '777' WHERE key = 'admin_chat_id'").run();
await env.DB.prepare("UPDATE settings SET value = 'clonewebhooksecret123' WHERE key = 'webhook_secret'").run();
await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'voice_clone_url'").bind(cloneUrl).run();
await env.DB.prepare("UPDATE settings SET value = 'secret' WHERE key = 'voice_clone_key'").run();
// give admin a pro plan with own quota
await new Promise((r) => setTimeout(r, 5200));

console.log("self-hosted clone test\n");

// 1. send a voice message -> should clone
sent.length = 0;
cloneCalls.length = 0;
await telegram({ update_id: ++updateId, message: { message_id: ++updateId, from: { id: 777, is_bot: false, first_name: "admin" }, chat: { id: 777, type: "private" }, date: Math.floor(Date.now() / 1000), voice: { file_id: "abc123", mime_type: "audio/ogg", duration: 3 } } });
console.log("clone SENT:", JSON.stringify(sent.map(s=>s.method)));
check("clone called self-hosted /clone", cloneCalls.some(c => c.path === "/clone"), JSON.stringify(cloneCalls));
check("clone success message sent", sent.some(m => m.method === "sendMessage" && /کلون/.test(m.payload?.text || "")), JSON.stringify(sent.map(s=>s.method)));

// 2. /voice text -> should speak via self-hosted
sent.length = 0;
cloneCalls.length = 0;
await telegram({ update_id: ++updateId, message: { message_id: ++updateId, from: { id: 777, is_bot: false, first_name: "admin" }, chat: { id: 777, type: "private" }, date: Math.floor(Date.now() / 1000), text: "/voice سلام دنیا" } });
console.log("speak SENT:", JSON.stringify(sent.map(s=>s.method)));
check("speak called self-hosted /speak", cloneCalls.some(c => c.path === "/speak"), JSON.stringify(cloneCalls));
check("audio sent", sent.some(m => m.method === "sendVoice" || m.method === "sendAudio"), JSON.stringify(sent.map(s=>s.method)));

globalThis.fetch = realFetch;
db.close();
if (failures) { console.error("\n" + failures + " failed"); process.exit(1); }
console.log("\nall self-hosted clone tests passed");
