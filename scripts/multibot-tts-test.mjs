import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = { ADMIN_PASSWORD: "mbtts-pw", PANEL_SECRET: "mbtts", SESSION_SECRET: "mbtts-s" };
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const TOKEN_B = `222222:${"B".repeat(30)}`;
const calls = [];
let cookie = "";
let failures = 0;
let updateId = 2000;

function check(name, cond, extra = "") { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name}${extra ? " — " + extra : ""}`); } }
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const m = url.match(/\/bot([^/]+)\/([A-Za-z]+)$/);
  const token = m?.[1] || "";
  const method = m?.[2] || "";
  let body = {}; try { body = init.body ? JSON.parse(init.body) : {}; } catch { body = {}; }
  calls.push({ token, method, body });
  let result = { message_id: calls.length };
  if (method === "getMe") result = { id: 222222, is_bot: true, username: "mb_bot" };
  if (method === "getFile") result = { file_path: "x" };
  if (url.includes("/file/bot")) return new Response(new Uint8Array([1,2,3]), { status: 200, headers: { "content-type": "audio/ogg" } });
  return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { "content-type": "application/json" } });
};

async function call(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: { ...(opts.headers || {}) } };
  if (cookie) init.headers.cookie = cookie;
  if (opts.body !== undefined) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(opts.body); }
  return worker.fetch(new Request(`${base}${path}`, init), env);
}
async function json(path, opts = {}) {
  const r = await call(path, opts);
  let d = null; try { d = await r.json(); } catch {}
  return { response: r, data: d };
}

console.log("multi-bot TTS test\n");
let r = await json("/api/auth/login", { method: "POST", body: { password: vars.ADMIN_PASSWORD } });
cookie = String(r.response.headers.get("set-cookie") || "").split(";")[0];
check("login", r.response.status === 200);

r = await json("/api/admin/bots", { method: "POST", body: { token: TOKEN_B, label: "B" } });
const botB = { id: String(r.data?.id || ""), webhook: String(r.data?.webhookUrl || "").replace(base, "") };
check("bot B registered", r.response.status === 200 && botB.id.startsWith("b"));

// send /voice to bot B
updateId += 1;
const upd = { update_id: updateId, message: { message_id: updateId, from: { id: 3003, is_bot: false, first_name: "u" }, chat: { id: 3003, type: "private" }, date: Math.floor(Date.now()/1000), text: "/voice hello" } };
r = await call(botB.webhook, { method: "POST", body: upd, headers: { "x-telegram-bot-api-secret-token": botB.webhook.split("/").pop() } });
check("webhook accepted", r.status === 200, String(r.status));

const send = calls.filter(c => c.method === "sendVoice" || c.method === "sendAudio").at(-1);
check("TTS reply uses bot B token", send?.token === TOKEN_B, JSON.stringify({ token: send?.token?.slice(0,6) }));

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? failures + " failed" : "all multi-bot TTS tests passed"}`);
process.exit(failures ? 1 : 0);
