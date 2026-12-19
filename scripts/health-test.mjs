/**
 * Regression test for the bot health guardian:
 * - /healthz reflects D1 + token + webhook state.
 * - cron checkBotHealth transitions ok <-> degraded.
 * - alerts respect the 30-minute cooldown.
 */
import worker, { clearRuntimeCaches } from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const fakeToken = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: "health-password",
    PANEL_SECRET: "healthpanel",
    SESSION_SECRET: "health-session",
    TELEGRAM_BOT_TOKEN: fakeToken,
  },
});

const realFetch = globalThis.fetch;
let tgMode = { getMe: "ok", getWebhookInfo: "ok" };
const sentMessages = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (!u.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = u.split("/").pop().split("?")[0];
  if (method === "getMe") {
    if (tgMode.getMe === "ok")
      return new Response(JSON.stringify({ ok: true, result: { username: "Aifxi_bot" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    return new Response(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }
  if (method === "getWebhookInfo") {
    if (tgMode.getWebhookInfo === "ok")
      return new Response(JSON.stringify({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    return new Response(
      JSON.stringify({ ok: true, result: { url: "https://example.com/api/tg/wrong", pending_update_count: 5, last_error_message: "Unauthorized" } }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  if (method === "sendMessage") {
    let body = {};
    try {
      body = JSON.parse(init.body || "{}");
    } catch {}
    sentMessages.push(body);
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  return new Response(JSON.stringify({ ok: false, description: "unknown method" }), {
    status: 404,
    headers: { "content-type": "application/json" },
  });
};

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function healthz() {
  const response = await worker.fetch(new Request(`${base}/healthz`), env);
  let data = {};
  try {
    data = await response.json();
  } catch {}
  return { response, data };
}

async function runCron() {
  // Simulate a tick where the heavy five-minute jobs are due.
  await env.DB.prepare("UPDATE settings SET value = '0' WHERE key = 'server_heavy_at'")
    .run()
    .catch(() => {});
  await worker.scheduled({ scheduledTime: Date.now(), cron: "* * * * *" }, env, {});
}

async function setSetting(key, value) {
  await env.DB.prepare(
    `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
    .bind(key, String(value), Date.now())
    .run();
  // Written behind the worker's back, so wait out its short settings memo (100ms).
  await new Promise((resolve) => setTimeout(resolve, 150));
}

console.log("منشی — health guardian regression test\n");

// 1. Initial schema + first cron run (unknown -> ok, no alert because previous was unknown).
await runCron();
await setSetting("admin_chat_id", "900");

let h = await healthz();
check("/healthz responds 200", h.response.status === 200);
check("/healthz status ok after first cron", h.data.status === "ok", JSON.stringify(h.data));
check("/healthz d1 true", h.data.d1 === true);
check("/healthz tokenConfigured true", h.data.tokenConfigured === true);
check("/healthz tokenInvalid false", h.data.tokenInvalid === false);
check("/healthz checkedAt present", typeof h.data.checkedAt === "number" && h.data.checkedAt > 0);
check("no alert on first run from unknown", sentMessages.length === 0, String(sentMessages.length));

// 2. Transition ok -> degraded (invalid token) triggers an alert.
tgMode.getMe = "invalid";
await runCron();
h = await healthz();
check("status degraded on invalid token", h.data.status === "degraded", JSON.stringify(h.data));
check("tokenInvalid true", h.data.tokenInvalid === true);
check("issue/lastError populated", Boolean(h.data.lastError || h.data.issue), JSON.stringify(h.data));
check("alert sent on becameUnhealthy", sentMessages.length === 1, String(sentMessages.length));
check("alert is warning", /⚠️/.test(sentMessages[0]?.text || ""), sentMessages[0]?.text);

// 3. Cooldown: immediate repeat does NOT send another alert.
const beforeCooldown = sentMessages.length;
await runCron();
check("no alert within 30-min cooldown", sentMessages.length === beforeCooldown, String(sentMessages.length));

// 4. After cooldown elapses, alert fires again.
await setSetting("bot_health_alerted_at", String(Date.now() - 31 * 60 * 1000));
await runCron();
check("alert fires after cooldown", sentMessages.length === beforeCooldown + 1, String(sentMessages.length));

// 5. Webhook degraded (stale) keeps degraded and respects cooldown.
tgMode.getMe = "ok";
tgMode.getWebhookInfo = "stale";
await setSetting("bot_health_alerted_at", String(Date.now())); // reset cooldown to now
const beforeStale = sentMessages.length;
await runCron();
h = await healthz();
check("webhookConfigured true on stale (url present)", h.data.webhookConfigured === true);
check("webhook issue unauthorized on stale", h.data.issue === "unauthorized", h.data.issue);
check("webhookPending reflects stale pending", h.data.webhookPending === 5, String(h.data.webhookPending));
check("status degraded on stale webhook", h.data.status === "degraded", JSON.stringify(h.data));
// previous was degraded already, becameUnhealthy false, cooldown active -> no new alert
check("no duplicate alert for still-degraded", sentMessages.length === beforeStale, String(sentMessages.length));

// 6. Recovery (ok again) sends recovery alert.
tgMode.getWebhookInfo = "ok";
await runCron();
h = await healthz();
check("status ok after recovery", h.data.status === "ok", JSON.stringify(h.data));
check("recovery alert sent", sentMessages.length === beforeStale + 1, String(sentMessages.length));
check("recovery alert is success", /✅/.test(sentMessages[sentMessages.length - 1]?.text || ""), sentMessages[sentMessages.length - 1]?.text);

// 7. Missing token path.
// Clear token from env + db so resolveMainBotToken returns empty.
await setSetting("main_bot_token", "");
const originalEnvToken = env.TELEGRAM_BOT_TOKEN;
env.TELEGRAM_BOT_TOKEN = "";
// bust the token cache the same way an admin save would
await clearRuntimeCaches(env);
await setSetting("bot_health_status", "ok");
await runCron();
h = await healthz();
check("missing token -> degraded", h.data.status === "degraded", JSON.stringify(h.data));
check("tokenConfigured false", h.data.tokenConfigured === false);
env.TELEGRAM_BOT_TOKEN = originalEnvToken;

// 8. /healthz HEAD support
const headResp = await worker.fetch(new Request(`${base}/healthz`, { method: "HEAD" }), env);
check("/healthz HEAD 200", headResp.status === 200);

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — health guardian");
process.exit(failures ? 1 : 0);
