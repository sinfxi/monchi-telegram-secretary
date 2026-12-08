/**
 * Regression test for the panel health card:
 * - /api/admin/overview carries the same health snapshot as /healthz,
 * - the outbound replay queue (pending / sending) and dead letters are reported,
 * - the dead letter keeps its reason even after the queue row is cleaned up,
 * - the dashboard markup still holds the card and its containers.
 */
import fs from "node:fs";
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const fakeToken = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: "health-dash-password",
    PANEL_SECRET: "healthdashpanel",
    SESSION_SECRET: "health-dash-session",
    TELEGRAM_BOT_TOKEN: fakeToken,
  },
});

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (!u.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = u.split("/").pop().split("?")[0];
  if (method === "getMe")
    return new Response(JSON.stringify({ ok: true, result: { username: "Aifxi_bot" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  if (method === "getWebhookInfo")
    return new Response(
      JSON.stringify({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
    status: 200,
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

let cookie = "";
async function json(path, { method = "GET", body } = {}) {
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

console.log("منشی — panel health dashboard regression test\n");

// 1. First cron run creates the schema and the health snapshot.
await worker.scheduled({ scheduledTime: Date.now(), cron: "* * * * *" }, env, {});

const login = await json("/api/auth/login", {
  method: "POST",
  body: { password: "health-dash-password" },
});
cookie = String(login.response.headers.get("set-cookie") || "").split(";")[0];
check("login succeeds", login.response.status === 200);

let overview = await json("/api/admin/overview");
let healthz = await json("/healthz");
check("overview returns 200", overview.response.status === 200);
check("overview.health present", Boolean(overview.data?.health), JSON.stringify(overview.data?.health));
check("overview.health mirrors /healthz status", overview.data?.health?.status === healthz.data?.status, `${overview.data?.health?.status} vs ${healthz.data?.status}`);
check("overview.health mirrors /healthz checkedAt", overview.data?.health?.checkedAt === healthz.data?.checkedAt);
check("overview.health d1 true", overview.data?.health?.d1 === true);
check("overview.health tokenConfigured true", overview.data?.health?.tokenConfigured === true);
check(
  "overview.health mirrors /healthz webhook state",
  overview.data?.health?.webhookConfigured === healthz.data?.webhookConfigured
);
check("overview.health mirrors /healthz lastError", overview.data?.health?.lastError === healthz.data?.lastError);

check("empty queue reports zero pending", overview.data?.outbound?.pending === 0, String(overview.data?.outbound?.pending));
check("empty queue reports zero dead", overview.data?.outbound?.dead === 0, String(overview.data?.outbound?.dead));
check("empty queue has no next attempt", overview.data?.outbound?.nextDueAt === null, String(overview.data?.outbound?.nextDueAt));
check("no dead letter when nothing failed", overview.data?.outbound?.lastDeadAt === null && overview.data?.outbound?.lastDeadDetail === "");

// 2. A message waiting for replay and a dead letter both show up.
const now = Date.now();
await env.DB.prepare(
  `INSERT INTO outbound_retry(bot_id, method, payload, chat_id, attempts, next_attempt_at, last_error, state, created_at, updated_at)
   VALUES ('main', 'sendMessage', ?, 555, 1, ?, 'Telegram 500', 'pending', ?, ?)`
)
  .bind(JSON.stringify({ chat_id: 555, text: "سلام" }), now + 60_000, now, now)
  .run();
await env.DB.prepare(
  `INSERT INTO outbound_retry(bot_id, method, payload, chat_id, attempts, next_attempt_at, last_error, state, created_at, updated_at)
   VALUES ('main', 'sendMessage', ?, 556, 5, ?, 'still down', 'dead', ?, ?)`
)
  .bind(JSON.stringify({ chat_id: 556, text: "یادآوری" }), now, now, now)
  .run();
await env.DB.prepare("INSERT INTO audit(action, detail, ip, created_at) VALUES ('outbound.dead', ?, 'cron', ?)")
  .bind("id=9 method=sendMessage attempts=5 still down", now)
  .run();

overview = await json("/api/admin/overview");
check("overview counts the pending replay", overview.data?.outbound?.pending === 1, String(overview.data?.outbound?.pending));
check("overview reports the next attempt time", overview.data?.outbound?.nextDueAt === now + 60_000, String(overview.data?.outbound?.nextDueAt));
check("overview counts the dead letter", overview.data?.outbound?.dead === 1, String(overview.data?.outbound?.dead));
check("overview shows the dead letter time", overview.data?.outbound?.lastDeadAt === now, String(overview.data?.outbound?.lastDeadAt));
check(
  "overview shows the dead letter reason",
  String(overview.data?.outbound?.lastDeadDetail || "").includes("still down"),
  overview.data?.outbound?.lastDeadDetail
);

// 3. The dead-letter reason survives cleanup of the queue row (audit is durable).
await env.DB.prepare("DELETE FROM outbound_retry WHERE state = 'dead'").run();
overview = await json("/api/admin/overview");
check("dead count follows the queue rows", overview.data?.outbound?.dead === 0, String(overview.data?.outbound?.dead));
check("dead letter reason survives queue cleanup", String(overview.data?.outbound?.lastDeadDetail || "").includes("still down"));

// 4. Static guard: the dashboard still renders the card into these containers.
const html = fs.readFileSync("admin.html", "utf8");
for (const id of ["healthCard", "healthBadge", "healthStatus", "healthQueue"]) {
  check(`admin.html keeps #${id}`, html.includes(`id="${id}"`));
}
const adminJs = fs.readFileSync("src/admin.js", "utf8");
check("admin.js renders the health card", /function renderHealth\(/.test(adminJs) && /renderHealth\(data\)/.test(adminJs));

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — panel health dashboard");
process.exit(failures ? 1 : 0);
