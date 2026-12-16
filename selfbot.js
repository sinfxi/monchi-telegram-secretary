/**
 * سلف‌بات — control plane on the Worker.
 *
 * The Telegram account itself is handled by the Python engine
 * (`selfbot_engine/`), because MTProto needs a persistent session that a
 * Worker cannot keep. This module owns everything a Worker is good at:
 *
 *   - the owner-only panel API (rules, templates, manual sends, logs),
 *   - a small signed job queue the engine polls from the owner's machine,
 *   - the engine heartbeat so the panel can show "connected / offline".
 *
 * Engine requests are authenticated with the `x-engine-token` header. The token
 * is either the static `ENGINE_TOKEN` secret or a per-engine token issued when
 * the engine pairs with a two-minute one-time code from the panel. No customer,
 * tenant or multi-account paths exist: every write here is the owner's account.
 */

const ENGINE_HEADER = "x-engine-token";
const ENGINE_OFFLINE_AFTER_MS = 90_000;
// A pairing code is valid for two minutes. It is deleted on the first request
// after it expires, or immediately after it is used once.
const PAIR_CODE_TTL_MS = 120_000;
const PAIR_CODE_LENGTH = 8;
const PAIR_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
// A job claimed by an engine that then disappears is returned to the queue.
const STALE_JOB_MS = 120_000;
const MAX_JOB_ATTEMPTS = 3;
const RULE_ACTIONS = new Set(["reply", "forward", "delete", "mark_read", "notify"]);
const MATCH_TYPES = new Set(["keyword", "regex", "any"]);
const CHAT_SCOPES = new Set(["all", "private", "group", "channel", "bot"]);
const MAX_PATTERN = 200;
const MAX_MESSAGE_TEXT = 4096;
// A scheduled send must be at least a minute ahead (clock skew) and at most a year away.
const MIN_SCHEDULE_DELAY_MS = 60_000;
const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

class SelfBotError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function clip(value, max) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .slice(0, max)
    .trim();
}

function asInt(value, { min, max, fallback }) {
  const number = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function normalizeChatId(value) {
  const text = String(value ?? "").trim();
  if (/^-?\d{1,20}$/.test(text) || /^@[A-Za-z0-9_]{4,64}$/.test(text)) return text;
  throw new SelfBotError(400, "شناسهٔ گفتگو باید عدد یا @username باشد.");
}

function normalizeMessageText(value) {
  const text = String(value ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) throw new SelfBotError(400, "متن پیام خالی است.");
  if (text.length > MAX_MESSAGE_TEXT) {
    throw new SelfBotError(400, "متن پیام بیش از ۴۰۹۶ کاراکتر است.");
  }
  return text;
}

/* 0 means "send as soon as an engine asks"; anything else is a due timestamp. */
function normalizeRunAt(value, now = Date.now()) {
  const raw = String(value ?? "").trim();
  if (!raw) return 0;
  const parsed = /^\d{10,16}$/.test(raw) ? Number(raw) : Date.parse(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new SelfBotError(400, "زمان ارسال معتبر نیست.");
  }
  if (parsed < now + MIN_SCHEDULE_DELAY_MS) {
    throw new SelfBotError(400, "زمان ارسال باید حداقل یک دقیقه بعد از الان باشد.");
  }
  if (parsed > now + MAX_SCHEDULE_AHEAD_MS) {
    throw new SelfBotError(400, "زمان ارسال حداکثر تا یک سال آینده است.");
  }
  return Math.round(parsed);
}

async function readJson(request) {
  try {
    return (await request.json()) || {};
  } catch {
    return {};
  }
}

function randomHex(bytes = 32) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return [...buffer].map((item) => item.toString(16).padStart(2, "0")).join("");
}

function randomPairCode() {
  const buffer = new Uint8Array(PAIR_CODE_LENGTH);
  crypto.getRandomValues(buffer);
  return [...buffer].map((item) => PAIR_CODE_ALPHABET[item % PAIR_CODE_ALPHABET.length]).join("");
}

function normalizePairCode(value) {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((item) => item.toString(16).padStart(2, "0")).join("");
}

async function purgeExpiredPairCodes(env, now = Date.now()) {
  await env.DB.prepare("DELETE FROM selfbot_pair_codes WHERE expires_at <= ?").bind(now).run();
}

/* Constant-time-ish compare: length first, then a fixed number of XOR steps. */
function constantTimeEqual(left, right) {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const size = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let index = 0; index < size; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0;
}

function engineReady(env) {
  return Boolean(String(env.ENGINE_TOKEN || "").trim());
}

async function engineAuthorized(request, env) {
  const provided = String(request.headers.get(ENGINE_HEADER) || "").trim();
  if (!provided) return false;
  const expected = String(env.ENGINE_TOKEN || "").trim();
  if (expected && constantTimeEqual(provided, expected)) return true;
  const tokenHash = await sha256Hex(provided);
  const row = await env.DB.prepare(
    "SELECT id, last_used_at FROM selfbot_engine_tokens WHERE token_hash = ?"
  )
    .bind(tokenHash)
    .first();
  if (!row) return false;
  const now = Date.now();
  // The engine polls every few seconds; one write per minute is enough here.
  if (now - Number(row.last_used_at || 0) > 60_000) {
    await env.DB.prepare("UPDATE selfbot_engine_tokens SET last_used_at = ? WHERE id = ?")
      .bind(now, row.id)
      .run();
  }
  return true;
}

export async function ensureSelfBotSchema(env) {
  if (!env?.DB?.batch) return;
  await env.DB.batch([
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS selfbot_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS selfbot_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        match_type TEXT NOT NULL DEFAULT 'keyword',
        pattern TEXT NOT NULL DEFAULT '',
        chat_scope TEXT NOT NULL DEFAULT 'all',
        action TEXT NOT NULL DEFAULT 'reply',
        response TEXT NOT NULL DEFAULT '',
        forward_to TEXT NOT NULL DEFAULT '',
        cooldown_seconds INTEGER NOT NULL DEFAULT 30,
        max_per_hour INTEGER NOT NULL DEFAULT 20,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS selfbot_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS selfbot_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        result TEXT NOT NULL DEFAULT '',
        attempts INTEGER NOT NULL DEFAULT 0,
        run_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS selfbot_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL DEFAULT 'info',
        event TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS selfbot_pair_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )`
    ),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS idx_selfbot_pair_codes_expires ON selfbot_pair_codes(expires_at)"
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS selfbot_engine_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL DEFAULT 'pair',
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL DEFAULT 0
      )`
    ),
  ]);
  // Databases created before the forward action existed get the column added.
  const columns = await env.DB.prepare("PRAGMA table_info(selfbot_rules)").all();
  if (!(columns.results || []).some((column) => column.name === "forward_to")) {
    await env.DB.prepare(
      "ALTER TABLE selfbot_rules ADD COLUMN forward_to TEXT NOT NULL DEFAULT ''"
    ).run();
  }
  // Databases created before scheduled sends existed get run_at added.
  const jobColumns = await env.DB.prepare("PRAGMA table_info(selfbot_jobs)").all();
  if (!(jobColumns.results || []).some((column) => column.name === "run_at")) {
    await env.DB.prepare(
      "ALTER TABLE selfbot_jobs ADD COLUMN run_at INTEGER NOT NULL DEFAULT 0"
    ).run();
  }
}

export async function selfBotLog(env, level, event, detail = "") {
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO selfbot_logs(level, event, detail, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(clip(level, 12) || "info", clip(event, 64) || "event", clip(detail, 500), now)
    .run();
  // Keep the panel log bounded without a cron trigger.
  await env.DB.prepare(
    "DELETE FROM selfbot_logs WHERE id <= (SELECT COALESCE(MAX(id), 0) - 500 FROM selfbot_logs)"
  ).run();
}

/* ------------------------------------------------------------------ */
/* public entry                                                        */
/* ------------------------------------------------------------------ */

export async function handleSelfBotRequest(request, env, url, { isOwner = false } = {}) {
  const method = request.method.toUpperCase();
  const path = url.pathname;
  try {
    // The engine polls every few seconds, so an expired code is removed from
    // the database on the first request after its two minutes are over.
    await purgeExpiredPairCodes(env, Date.now());
    if (path.startsWith("/api/selfbot/engine/")) {
      if (path === "/api/selfbot/engine/pair" && method === "POST") {
        return await handleEnginePair(request, env);
      }
      if (!(await engineAuthorized(request, env))) {
        return reply({ error: "unauthorized", message: "توکن موتور نامعتبر است." }, 401);
      }
      return await handleEngine(request, env, url, method);
    }
    if (!isOwner) {
      return reply({ error: "unauthorized", message: "ابتدا وارد شوید." }, 401);
    }
    return await handleOwner(request, env, url, method);
  } catch (error) {
    if (error instanceof SelfBotError) {
      return reply({ error: "request_failed", message: error.message }, error.status);
    }
    console.error("selfbot error:", error?.stack || error?.message || error);
    return reply({ error: "server_error", message: "خطای داخلی بخش سلف‌بات." }, 500);
  }
}

/* ------------------------------------------------------------------ */
/* engine API                                                          */
/* ------------------------------------------------------------------ */

async function handleEngine(request, env, url, method) {
  const now = Date.now();

  if (url.pathname === "/api/selfbot/engine/heartbeat" && method === "POST") {
    const body = await readJson(request);
    const account = body?.account && typeof body.account === "object" ? body.account : {};
    const id = /^-?\d{1,20}$/.test(String(account.id ?? "")) ? String(account.id) : "";
    const username = clip(account.username, 64).replace(/^@/, "");
    const name = clip(account.name, 120);
    const version = clip(body?.version, 32);

    const previous = await env.DB.prepare(
      "SELECT value FROM selfbot_state WHERE key = 'engine_last_seen'"
    ).first();
    const wasOnline = previous && now - Number(previous.value || 0) < ENGINE_OFFLINE_AFTER_MS;

    const entries = {
      engine_last_seen: String(now),
      engine_account_id: id,
      engine_account_username: username,
      engine_account_name: name,
      engine_version: version,
    };
    await env.DB.batch(
      Object.entries(entries).map(([key, value]) =>
        env.DB.prepare(
          `INSERT INTO selfbot_state(key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ).bind(key, value, now)
      )
    );
    if (!wasOnline) {
      await selfBotLog(
        env,
        "info",
        "engine.online",
        username ? `موتور سلف‌بات متصل شد (@${username}).` : "موتور سلف‌بات متصل شد."
      );
    }
    return reply({ ok: true, now });
  }

  if (url.pathname === "/api/selfbot/engine/jobs/next" && method === "POST") {
    // Reclaim jobs the engine claimed but never finished (crash, disconnect).
    const staleBefore = now - STALE_JOB_MS;
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE selfbot_jobs SET status = 'failed', result = ?, updated_at = ?
          WHERE status = 'running' AND updated_at < ? AND attempts >= ?`
      ).bind("موتور هنگام اجرا قطع شد.", now, staleBefore, MAX_JOB_ATTEMPTS),
      env.DB.prepare(
        `UPDATE selfbot_jobs SET status = 'pending', updated_at = ?
          WHERE status = 'running' AND updated_at < ? AND attempts < ?`
      ).bind(now, staleBefore, MAX_JOB_ATTEMPTS),
    ]);
    // Scheduled jobs stay invisible to the engine until they are due.
    const row = await env.DB.prepare(
      `SELECT id, kind, payload FROM selfbot_jobs
        WHERE status = 'pending' AND run_at <= ?
        ORDER BY run_at, id LIMIT 1`
    )
      .bind(now)
      .first();
    if (!row) return reply({ ok: true, job: null });
    // Claim atomically: only a still-due, still-pending row may move to running.
    const claimed = await env.DB.prepare(
      `UPDATE selfbot_jobs
          SET status = 'running', attempts = attempts + 1, updated_at = ?
        WHERE id = ? AND status = 'pending' AND run_at <= ?`
    )
      .bind(now, row.id, now)
      .run();
    if (!Number(claimed?.meta?.changes || 0)) {
      return reply({ ok: true, job: null, retry: true });
    }
    let payload = {};
    try {
      payload = JSON.parse(row.payload || "{}");
    } catch {
      payload = {};
    }
    return reply({ ok: true, job: { id: row.id, kind: row.kind, payload } });
  }

  const resultMatch = url.pathname.match(/^\/api\/selfbot\/engine\/jobs\/(\d+)\/result$/);
  if (resultMatch && method === "POST") {
    const body = await readJson(request);
    const ok = body?.ok !== false;
    const detail = clip(body?.detail, 2000);
    await env.DB.prepare(
      "UPDATE selfbot_jobs SET status = ?, result = ?, updated_at = ? WHERE id = ?"
    )
      .bind(ok ? "done" : "failed", detail, now, Number(resultMatch[1]))
      .run();
    if (!ok) {
      await selfBotLog(env, "warn", "job.failed", `کار №${resultMatch[1]}: ${detail || "بدون جزئیات"}`);
    }
    return reply({ ok: true });
  }

  if (url.pathname === "/api/selfbot/engine/rules" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT * FROM selfbot_rules WHERE enabled = 1 ORDER BY id"
    ).all();
    return reply({ ok: true, rules: (rows.results || []).map(rulePayload) });
  }

  return reply({ error: "not_found" }, 404);
}

async function handleEnginePair(request, env) {
  const now = Date.now();
  const body = await readJson(request);
  const code = normalizePairCode(body?.code);
  if (!code) throw new SelfBotError(400, "رمز اتصال را وارد کنید.");
  const codeHash = await sha256Hex(code);
  const row = await env.DB.prepare(
    "SELECT id FROM selfbot_pair_codes WHERE code_hash = ? AND expires_at > ?"
  )
    .bind(codeHash, now)
    .first();
  if (!row) throw new SelfBotError(400, "رمز اتصال نامعتبر یا منقضی است.");
  // One-time: remove every pending code on the first successful pairing.
  await env.DB.prepare("DELETE FROM selfbot_pair_codes").run();
  // The engine keeps this random token; only its hash is stored in the database.
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  await env.DB.prepare(
    "INSERT INTO selfbot_engine_tokens(token_hash, label, created_at, last_used_at) VALUES (?, ?, ?, 0)"
  )
    .bind(tokenHash, "pair", now)
    .run();
  await selfBotLog(env, "info", "engine.paired", "موتور با رمز یکبارمصرف به سایت وصل شد.");
  return reply({ ok: true, token, createdAt: now });
}

/* ------------------------------------------------------------------ */
/* owner API                                                           */
/* ------------------------------------------------------------------ */

function rulePayload(row) {
  return {
    id: Number(row.id),
    name: row.name,
    enabled: Number(row.enabled) ? 1 : 0,
    match_type: row.match_type,
    pattern: row.pattern,
    chat_scope: row.chat_scope,
    action: row.action,
    response: row.response,
    forward_to: row.forward_to || "",
    cooldown_seconds: Number(row.cooldown_seconds || 0),
    max_per_hour: Number(row.max_per_hour || 1),
  };
}

async function handleOwner(request, env, url, method) {
  const now = Date.now();
  const path = url.pathname;

  if (path === "/api/selfbot/pair-code" && method === "POST") {
    // Only one code is active at a time; making a new one cancels the old one.
    const code = randomPairCode();
    const codeHash = await sha256Hex(code);
    const expiresAt = now + PAIR_CODE_TTL_MS;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM selfbot_pair_codes"),
      env.DB.prepare(
        "INSERT INTO selfbot_pair_codes(code_hash, expires_at, created_at) VALUES (?, ?, ?)"
      ).bind(codeHash, expiresAt, now),
    ]);
    await selfBotLog(env, "info", "engine.pair.code", "رمز اتصال یکبارمصرف ساخته شد (۲ دقیقه اعتبار).");
    return reply({
      ok: true,
      code: `${code.slice(0, 4)}-${code.slice(4)}`,
      expiresAt,
      ttlSeconds: Math.round(PAIR_CODE_TTL_MS / 1000),
    });
  }

  if (path === "/api/selfbot/engine-tokens" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id, label, created_at, last_used_at FROM selfbot_engine_tokens ORDER BY id DESC"
    ).all();
    return reply({
      ok: true,
      tokens: (rows.results || []).map((row) => ({
        id: Number(row.id),
        label: row.label || "",
        createdAt: Number(row.created_at),
        lastUsedAt: Number(row.last_used_at || 0),
      })),
    });
  }

  const tokenMatch = path.match(/^\/api\/selfbot\/engine-tokens\/(\d+)$/);
  if (tokenMatch && method === "DELETE") {
    await env.DB.prepare("DELETE FROM selfbot_engine_tokens WHERE id = ?")
      .bind(Number(tokenMatch[1]))
      .run();
    await selfBotLog(env, "info", "engine.token.revoked", `اتصال موتور №${tokenMatch[1]} قطع شد.`);
    return reply({ ok: true });
  }

  if (path === "/api/selfbot/overview" && method === "GET") {
    const state = {};
    const rows = await env.DB.prepare("SELECT key, value FROM selfbot_state").all();
    for (const row of rows.results || []) state[row.key] = row.value;

    const count = async (sql) => Number((await env.DB.prepare(sql).first())?.c || 0);
    const scheduled = await env.DB.prepare(
      `SELECT COUNT(*) AS c, MIN(run_at) AS next FROM selfbot_jobs
        WHERE status = 'pending' AND run_at > ?`
    )
      .bind(now)
      .first();
    const lastSeen = Number(state.engine_last_seen || 0);
    const paired = await env.DB.prepare("SELECT COUNT(*) AS c FROM selfbot_engine_tokens").first();
    const pairedCount = Number(paired?.c || 0);
    const logs = await env.DB.prepare(
      "SELECT id, level, event, detail, created_at FROM selfbot_logs ORDER BY id DESC LIMIT 20"
    ).all();
    return reply({
      ok: true,
      engine: {
        online: Boolean(lastSeen) && now - lastSeen < ENGINE_OFFLINE_AFTER_MS,
        lastSeen,
        account: {
          id: state.engine_account_id || "",
          username: state.engine_account_username || "",
          name: state.engine_account_name || "",
        },
        version: state.engine_version || "",
      },
      tokenConfigured: engineReady(env) || pairedCount > 0,
      pairedCount,
      counts: {
        rules: await count("SELECT COUNT(*) AS c FROM selfbot_rules"),
        rulesEnabled: await count("SELECT COUNT(*) AS c FROM selfbot_rules WHERE enabled = 1"),
        templates: await count("SELECT COUNT(*) AS c FROM selfbot_templates"),
        jobsPending: await count("SELECT COUNT(*) AS c FROM selfbot_jobs WHERE status = 'pending'"),
        jobsRunning: await count("SELECT COUNT(*) AS c FROM selfbot_jobs WHERE status = 'running'"),
        jobsFailed: await count("SELECT COUNT(*) AS c FROM selfbot_jobs WHERE status = 'failed'"),
        jobsScheduled: Number(scheduled?.c || 0),
      },
      nextScheduledAt: Number(scheduled?.next || 0),
      logs: (logs.results || []).map((row) => ({
        id: Number(row.id),
        level: row.level,
        event: row.event,
        detail: row.detail,
        created_at: Number(row.created_at),
      })),
    });
  }

  if (path === "/api/selfbot/rules" && method === "GET") {
    const rows = await env.DB.prepare("SELECT * FROM selfbot_rules ORDER BY id DESC").all();
    return reply({ ok: true, rules: (rows.results || []).map(rulePayload) });
  }

  if (path === "/api/selfbot/rules" && method === "POST") {
    const body = await readJson(request);
    const rule = normalizeRule(body);
    const created = await env.DB.prepare(
      `INSERT INTO selfbot_rules
         (name, enabled, match_type, pattern, chat_scope, action, response,
          forward_to, cooldown_seconds, max_per_hour, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        rule.name,
        rule.enabled,
        rule.match_type,
        rule.pattern,
        rule.chat_scope,
        rule.action,
        rule.response,
        rule.forward_to,
        rule.cooldown_seconds,
        rule.max_per_hour,
        now,
        now
      )
      .run();
    await selfBotLog(env, "info", "rule.create", `قاعدهٔ «${rule.name}» ساخته شد.`);
    return reply({ ok: true, id: Number(created?.meta?.last_row_id || 0) });
  }

  const ruleMatch = path.match(/^\/api\/selfbot\/rules\/(\d+)$/);
  if (ruleMatch && method === "PUT") {
    const body = await readJson(request);
    const rule = normalizeRule(body);
    await env.DB.prepare(
      `UPDATE selfbot_rules
          SET name = ?, enabled = ?, match_type = ?, pattern = ?, chat_scope = ?,
              action = ?, response = ?, forward_to = ?, cooldown_seconds = ?, max_per_hour = ?,
              updated_at = ?
        WHERE id = ?`
    )
      .bind(
        rule.name,
        rule.enabled,
        rule.match_type,
        rule.pattern,
        rule.chat_scope,
        rule.action,
        rule.response,
        rule.forward_to,
        rule.cooldown_seconds,
        rule.max_per_hour,
        now,
        Number(ruleMatch[1])
      )
      .run();
    await selfBotLog(env, "info", "rule.update", `قاعدهٔ «${rule.name}» ویرایش شد.`);
    return reply({ ok: true });
  }

  if (ruleMatch && method === "DELETE") {
    await env.DB.prepare("DELETE FROM selfbot_rules WHERE id = ?").bind(Number(ruleMatch[1])).run();
    await selfBotLog(env, "info", "rule.delete", `قاعده №${ruleMatch[1]} حذف شد.`);
    return reply({ ok: true });
  }

  if (path === "/api/selfbot/templates" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id, name, body, created_at FROM selfbot_templates ORDER BY id DESC"
    ).all();
    return reply({
      ok: true,
      templates: (rows.results || []).map((row) => ({
        id: Number(row.id),
        name: row.name,
        body: row.body,
        created_at: Number(row.created_at),
      })),
    });
  }

  if (path === "/api/selfbot/templates" && method === "POST") {
    const body = await readJson(request);
    const name = clip(body?.name, 60) || "قالب بدون نام";
    const text = normalizeMessageText(body?.body);
    const created = await env.DB.prepare(
      "INSERT INTO selfbot_templates(name, body, created_at, updated_at) VALUES (?, ?, ?, ?)"
    )
      .bind(name, text, now, now)
      .run();
    await selfBotLog(env, "info", "template.create", `قالب «${name}» ساخته شد.`);
    return reply({ ok: true, id: Number(created?.meta?.last_row_id || 0) });
  }

  const templateMatch = path.match(/^\/api\/selfbot\/templates\/(\d+)$/);
  if (templateMatch && method === "DELETE") {
    await env.DB.prepare("DELETE FROM selfbot_templates WHERE id = ?")
      .bind(Number(templateMatch[1]))
      .run();
    await selfBotLog(env, "info", "template.delete", `قالب №${templateMatch[1]} حذف شد.`);
    return reply({ ok: true });
  }

  if (path === "/api/selfbot/send" && method === "POST") {
    const body = await readJson(request);
    const chat = normalizeChatId(body?.chat_id);
    const text = normalizeMessageText(body?.text);
    const runAt = normalizeRunAt(body?.scheduled_at, now);
    const created = await env.DB.prepare(
      "INSERT INTO selfbot_jobs(kind, payload, status, run_at, created_at, updated_at) VALUES ('send_message', ?, 'pending', ?, ?, ?)"
    )
      .bind(JSON.stringify({ chat_id: chat, text, run_at: runAt }), runAt, now, now)
      .run();
    await selfBotLog(
      env,
      "info",
      "job.queued",
      runAt
        ? `پیام زمان‌بندی‌شده برای ${chat} در صف گذاشته شد.`
        : `پیام دستی برای ${chat} در صف گذاشته شد.`
    );
    return reply({
      ok: true,
      id: Number(created?.meta?.last_row_id || 0),
      scheduled: Boolean(runAt),
      run_at: runAt,
    });
  }

  if (path === "/api/selfbot/logs" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id, level, event, detail, created_at FROM selfbot_logs ORDER BY id DESC LIMIT 100"
    ).all();
    return reply({
      ok: true,
      logs: (rows.results || []).map((row) => ({
        id: Number(row.id),
        level: row.level,
        event: row.event,
        detail: row.detail,
        created_at: Number(row.created_at),
      })),
    });
  }

  return reply({ error: "not_found" }, 404);
}

function normalizeRule(body) {
  const name = clip(body?.name, 60) || "قاعدهٔ بدون نام";
  const matchType = MATCH_TYPES.has(String(body?.match_type)) ? String(body.match_type) : "keyword";
  const pattern = clip(body?.pattern, MAX_PATTERN);
  if (matchType !== "any" && !pattern) {
    throw new SelfBotError(400, "الگوی قاعده خالی است.");
  }
  if (matchType === "regex") {
    try {
      new RegExp(pattern);
    } catch {
      throw new SelfBotError(400, "الگوی regex معتبر نیست.");
    }
  }
  const scope = CHAT_SCOPES.has(String(body?.chat_scope)) ? String(body.chat_scope) : "all";
  const action = RULE_ACTIONS.has(String(body?.action)) ? String(body.action) : "reply";
  const response = clip(body?.response, 1000);
  if (action === "reply" && !response) {
    throw new SelfBotError(400, "برای پاسخ، متن پاسخ را بنویسید.");
  }
  let forwardTo = "";
  if (action === "forward") {
    const target = String(body?.forward_to ?? "").trim();
    if (!target) throw new SelfBotError(400, "برای بازفرست، مقصد را مشخص کنید.");
    forwardTo = normalizeChatId(target);
  }
  return {
    name,
    enabled: body?.enabled === false || body?.enabled === 0 || body?.enabled === "0" ? 0 : 1,
    match_type: matchType,
    pattern,
    chat_scope: scope,
    action,
    response,
    forward_to: forwardTo,
    cooldown_seconds: asInt(body?.cooldown_seconds, { min: 0, max: 86_400, fallback: 30 }),
    max_per_hour: asInt(body?.max_per_hour, { min: 1, max: 600, fallback: 20 }),
  };
}
