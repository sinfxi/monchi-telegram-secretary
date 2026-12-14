import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "cmds-pw",
  PANEL_SECRET: "cmds",
  SESSION_SECRET: "cmds-s",
  TELEGRAM_BOT_TOKEN: `111111:${"A".repeat(32)}`,
};
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
const calls = [];
let cookie = "";
let failures = 0;
let updateId = 7000;

function check(name, cond, extra = "") {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.error(`  FAIL ${name}${extra ? " — " + extra : ""}`);
  }
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const m = url.match(/\/bot([^/]+)\/([A-Za-z]+)$/);
  let body = {};
  try {
    body = init.body ? JSON.parse(init.body) : {};
  } catch {
    body = {};
  }
  calls.push({ token: m?.[1] || "", method: m?.[2] || "", body });
  let result = { message_id: calls.length };
  if (m?.[2] === "getMe") result = { id: 111111, is_bot: true, username: "cmds_bot" };
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function call(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: { ...(opts.headers || {}) } };
  if (cookie) init.headers.cookie = cookie;
  if (opts.body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  return worker.fetch(new Request(`${base}${path}`, init), env);
}
async function json(path, opts = {}) {
  const r = await call(path, opts);
  let d = null;
  try {
    d = await r.json();
  } catch {}
  return { response: r, data: d };
}
function lastSendTo(chatId) {
  return calls
    .filter((c) => c.method === "sendMessage" && String(c.body.chat_id) === String(chatId))
    .at(-1);
}
async function sendText(hook, chatId, text) {
  updateId += 1;
  const update = {
    update_id: updateId,
    message: {
      message_id: updateId,
      from: { id: chatId, is_bot: false, first_name: "u" },
      chat: { id: chatId, type: "private" },
      date: Math.floor(Date.now() / 1000),
      text,
    },
  };
  return call(hook, {
    method: "POST",
    body: update,
    headers: { "x-telegram-bot-api-secret-token": hook.split("/").pop() },
  });
}

console.log("bot command menu test\n");

let r = await json("/api/auth/login", { method: "POST", body: { password: vars.ADMIN_PASSWORD } });
cookie = String(r.response.headers.get("set-cookie") || "").split(";")[0];
check("login", r.response.status === 200, String(r.response.status));

// Turning a feature on must rebuild the menu without a manual refresh.
calls.length = 0;
r = await json("/api/admin/settings", {
  method: "PUT",
  body: { settings: { admin_chat_id: "555", feature_tts: "1", feature_commands: "1" } },
});
check("settings saved", r.response.status === 200, JSON.stringify(r.data?.error || "").slice(0, 120));

const menus = calls.filter((c) => c.method === "setMyCommands");
const userMenu = menus.find((c) => !c.body.scope);
const adminMenu = menus.find((c) => c.body.scope);
check("user menu sent", !!userMenu, String(menus.length));
const userNames = (userMenu?.body.commands || []).map((c) => c.command);
check("user menu has voice", userNames.includes("voice"), userNames.join(","));
check("user menu has subscribe/redeem/fcoin", ["subscribe", "redeem", "fcoin", "id", "help"].every((n) => userNames.includes(n)), userNames.join(","));
check("admin menu sent to owner chat", adminMenu?.body.scope?.chat_id === 555, JSON.stringify(adminMenu?.body.scope));
const adminNames = (adminMenu?.body.commands || []).map((c) => c.command);
check("admin menu has panel/stats/sales", ["panel", "stats", "sales", "on", "off"].every((n) => adminNames.includes(n)), adminNames.join(","));

// Extra bots live behind /api/admin/bot/connect; the hook comes from it.
r = await json("/api/admin/bot/connect", { method: "POST" });
const hook = String(r.data?.webhookUrl || "").replace(base, "");
check("webhook registered", r.response.status === 200 && hook.startsWith("/api/tg/"), JSON.stringify(r.data || "").slice(0, 160));

// A normal user sees every command that works, not only /start and /help.
await sendText(hook, 777, "/help");
const userHelp = String(lastSendTo(777)?.body.text || "");
check("user help lists /voice", userHelp.includes("/voice"), userHelp.slice(0, 120));
check("user help lists /subscribe", userHelp.includes("/subscribe"));
check("user help lists /redeem", userHelp.includes("/redeem"));
check("user help stays short", userHelp.length < 420, String(userHelp.length));
check("user help shows command icons", userHelp.includes("🚀 /start") && userHelp.includes("🎙 /voice"), userHelp.slice(0, 160));
check("user help hides admin commands", !userHelp.includes("/newbot"), userHelp.slice(0, 200));

await sendText(hook, 777, "/start");
const startText = String(lastSendTo(777)?.body.text || "");
check("start points at /help and /voice", startText.includes("/help") && startText.includes("/voice"), startText.slice(-160));
check("start stays short", startText.length < 700, String(startText.length));

// The owner gets the admin list in the same /help.
await sendText(hook, 555, "/help");
const adminHelp = String(lastSendTo(555)?.body.text || "");
check("admin help lists /stats", adminHelp.includes("/stats"), adminHelp.slice(0, 140));
check("admin help lists /sales", adminHelp.includes("/sales"));
check("admin help lists /newbot", adminHelp.includes("/newbot"));

globalThis.fetch = originalFetch;
db.close();
console.log(`\n${failures ? failures + " failed" : "all bot command menu tests passed"}`);
process.exit(failures ? 1 : 0);
