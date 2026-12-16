/**
 * Regression test for the admin server page:
 * - /api/admin/server returns measured D1 and Telegram state plus flags.
 * - server switches save through the normal settings endpoint.
 * - maintenance pauses the webhook and background jobs; outbound pause stops
 *   the retry queue; cron still records its last run.
 * - the hot-query indexes exist.
 * - the admin markup keeps the server page and its switches.
 */
import fs from "node:fs";
import worker, { clearRuntimeCaches } from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const fakeToken = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: "server-test-password",
    PANEL_SECRET: "servertestpanel",
    SESSION_SECRET: "server-test-session",
    TELEGRAM_BOT_TOKEN: fakeToken,
  },
});

const realFetch = globalThis.fetch;
let telegramCalls = 0;
let sendCalls = 0;
globalThis.fetch = async (url, init = {}) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  telegramCalls += 1;
  const method = raw.split("/").pop().split("?")[0];
  if (method === "getMe")
    return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "server_test_bot" } });
  if (method === "getWebhookInfo")
    return Response.json({
      ok: true,
      result: { url: `${base}/api/tg/x`, pending_update_count: 0, last_error_message: "" },
    });
  sendCalls += 1;
  return Response.json({ ok: true, result: { message_id: 1 } });
};

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

let cookie = "";
async function req(path, { method = "GET", body } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await worker.fetch(new Request(`${base}${path}`, init), env);
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}

async function runCron() {
  await worker.scheduled({ scheduledTime: Date.now(), cron: "* * * * *" }, env, {});
}

console.log("منشی — server status dashboard regression test\n");

await runCron();

const login = await req("/api/auth/login", {
  method: "POST",
  body: { password: "server-test-password" },
});
cookie = String(login.response.headers.get("set-cookie") || "").split(";")[0];
check("login succeeds", login.response.status === 200);

let status = await req("/api/admin/server");
check("server endpoint returns 200", status.response.status === 200, String(status.response.status));
const data = status.data || {};
check("server payload ok", data.ok === true);
check("d1 reachable with measured latency", data.database?.ok === true && typeof data.database?.latencyMs === "number");
check("d1 table counts are numbers", typeof data.database?.tables?.messages === "number" && typeof data.database?.tables?.contacts === "number");
check("d1 reports indexes", Number(data.database?.tables?.indexes) > 0, String(data.database?.tables?.indexes));
check("d1 size is measured or null", data.database?.sizeBytes === null || Number(data.database?.sizeBytes) >= 0);
check("worker uptime is tracked", Number(data.runtime?.uptimeMs) >= 0 && Number(data.runtime?.bootedAt) > 0);
check("telegram probe succeeded", data.telegram?.configured === true && data.telegram?.ok === true && data.telegram?.username === "server_test_bot");
check("telegram latency is measured", typeof data.telegram?.latencyMs === "number");
check("webhook state is included", data.telegram?.webhook !== null && data.telegram?.webhook?.configured === true);
check("cron run time is recorded", Number(data.cron?.lastRunAt) > 0 && Number(data.cron?.lastMs) >= 0);
check("all server switches are off by default", data.flags?.server_maintenance === false && data.flags?.server_pause_outbound === false);
check("feature flags are reported", typeof data.flags?.feature_auto_reply === "boolean" && typeof data.flags?.secretary_enabled === "boolean");

// Switch save: maintenance turns on and shows up in the snapshot.
let save = await req("/api/admin/settings", { method: "PUT", body: { settings: { server_maintenance: "1" } } });
check("server maintenance switch saves", save.response.status === 200 && save.data?.settings?.server_maintenance === "1", JSON.stringify(save.data).slice(0, 160));
status = await req("/api/admin/server");
check("maintenance flag is reported", status.data?.flags?.server_maintenance === true);
check("cron reports paused", status.data?.cron?.paused === true);

// Maintenance holds the webhook without touching contacts or messages.
await env.DB.prepare(
  `INSERT INTO settings(key, value, updated_at) VALUES ('webhook_secret', 'serversecret', ?)
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`
)
  .bind(Date.now())
  .run();
await clearRuntimeCaches(env);
const hookResponse = await worker.fetch(
  new Request(`${base}/api/tg/serversecret`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "serversecret" },
    body: JSON.stringify({
      update_id: 9001,
      message: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: 777, type: "private", first_name: "Test" }, text: "سلام" },
    }),
  }),
  env
);
const hookData = await hookResponse.json().catch(() => null);
check("webhook answers 200 while paused", hookResponse.status === 200 && hookData?.paused === true, JSON.stringify(hookData));
const contactRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM contacts WHERE chat_id = 777").first();
check("paused webhook stores no contact", Number(contactRow?.c || 0) === 0, String(contactRow?.c));

// Outbound pause keeps the retry queue untouched; cron still finishes.
await req("/api/admin/settings", { method: "PUT", body: { settings: { server_maintenance: "0", server_pause_outbound: "1" } } });
const now = Date.now();
await env.DB.prepare(
  `INSERT INTO outbound_retry(bot_id, method, payload, chat_id, attempts, next_attempt_at, last_error, state, created_at, updated_at)
   VALUES ('main', 'sendMessage', ?, 555, 0, ?, '', 'pending', ?, ?)`
)
  .bind(JSON.stringify({ chat_id: 555, text: "تعویق" }), now - 1000, now - 2000, now - 2000)
  .run();
const sendsBefore = sendCalls;
await runCron();
const queued = await env.DB.prepare("SELECT state, attempts FROM outbound_retry WHERE chat_id = 555").first();
check("outbound pause leaves the queue pending", queued?.state === "pending" && Number(queued?.attempts) === 0, JSON.stringify(queued));
check("outbound pause sends nothing to Telegram", sendCalls === sendsBefore, `${sendCalls} vs ${sendsBefore}`);
status = await req("/api/admin/server");
check("outbound pause flag is reported", status.data?.flags?.server_pause_outbound === true);
check("cron updates its last run time", Number(status.data?.cron?.lastRunAt || 0) >= now);

// Manual health check runs and is audited.
const checkResponse = await req("/api/admin/server/check", { method: "POST" });
check("manual health check answers 200", checkResponse.response.status === 200 && checkResponse.data?.ok === true);
check("manual health check updates checkedAt", Number(checkResponse.data?.health?.checkedAt) > 0);
const auditRow = await env.DB.prepare("SELECT action FROM audit WHERE action = 'server.check' ORDER BY id DESC LIMIT 1").first();
check("manual health check is audited", Boolean(auditRow));

// Hot-query indexes.
const indexNames = new Set(
  (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all()).results.map((row) => row.name)
);
for (const name of ["idx_messages_dir_created", "idx_messages_bot_created", "idx_audit_action", "idx_processed_created"]) {
  check(`index ${name} exists`, indexNames.has(name));
}

// Static guards for the panel page and its switches.
const html = fs.readFileSync("admin.html", "utf8");
const adminJs = fs.readFileSync("src/admin.js", "utf8");
check("admin.html has the server page", html.includes('data-page="server"') && html.includes('id="navServer"'));
for (const id of ["serverMaintenanceToggle", "serverOutboundToggle", "serverAutoReplyToggle", "serverSecretaryToggle", "serverNotifyToggle", "serverAiToggle", "serverTtsToggle", "serverCommandsToggle"]) {
  check(`admin.html keeps #${id}`, html.includes(`id="${id}"`));
}
check("admin.js renders the server page", /function renderServerPage\(/.test(adminJs) && /function loadServerPage\(/.test(adminJs));
check("admin.js wires the server actions", /data-action=\\"server-check\\"/.test(adminJs) || /action === "server-check"/.test(adminJs));

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — server status dashboard");
process.exit(failures ? 1 : 0);
