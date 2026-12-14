import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "sinafxi";
const convUrl = "http://video.test.local";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "videotest",
    SESSION_SECRET: "video-session",
    TELEGRAM_BOT_TOKEN: "999999:video-test-token",
  },
});

const sent = [];
const convCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (raw.startsWith("https://api.telegram.org/")) {
    const method = raw.split("/").pop().split("?")[0];
    if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "video_bot" } });
    if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } });
    if (method === "getFile") return Response.json({ ok: true, result: { file_path: "video/sample.mp4" } });
    if (raw.includes("/file/bot")) return new Response(new Uint8Array(512).fill(1), { status: 200, headers: { "content-type": "video/mp4" } });
    const payload = init?.body && typeof init.body === "string" ? (() => { try { return JSON.parse(init.body); } catch { return {}; } })() : {};
    sent.push({ method, payload });
    return Response.json({ ok: true, result: { message_id: 10 } });
  }
  if (raw.startsWith(convUrl)) {
    convCalls.push({ path: raw.slice(convUrl.length), method: init?.method || "GET" });
    return new Response(new Uint8Array(1024).fill(2), { status: 200, headers: { "content-type": "video/mp4" } });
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

let updateId = 9000;
await call("/api/public/config");
await env.DB.prepare("UPDATE settings SET value = '777' WHERE key = 'admin_chat_id'").run();
await env.DB.prepare("UPDATE settings SET value = 'videowebhooksecret123' WHERE key = 'webhook_secret'").run();
await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'video_convert_url'").bind(convUrl).run();
await env.DB.prepare("UPDATE settings SET value = 'secret' WHERE key = 'video_convert_key'").run();
await new Promise((r) => setTimeout(r, 5200));

console.log("self-hosted video test\n");

sent.length = 0;
convCalls.length = 0;
await telegram({ update_id: ++updateId, message: { message_id: ++updateId, from: { id: 777, is_bot: false, first_name: "admin" }, chat: { id: 777, type: "private" }, date: Math.floor(Date.now() / 1000), video: { file_id: "vid123", mime_type: "video/mp4", width: 320, height: 240, duration: 10 } } });
console.log("SENT:", JSON.stringify(sent.map(s=>s.method)));
check("convert called self-hosted /convert", convCalls.some(c => c.path === "/convert"), JSON.stringify(convCalls));
check("video note sent", sent.some(m => m.method === "sendVideoNote"), JSON.stringify(sent.map(s=>s.method)));

globalThis.fetch = realFetch;
db.close();
if (failures) { console.error("\n" + failures + " failed"); process.exit(1); }
console.log("\nall self-hosted video tests passed");
