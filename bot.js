/**
 * منشی — Telegram secretary bot + secret admin panel API.
 *
 * Env:
 *   DB                    D1 database binding
 *   ASSETS                static assets binding
 *   TELEGRAM_BOT_TOKEN    bot token (secret)
 *   ADMIN_PASSWORD        panel password (secret)
 *   PANEL_SECRET          secret path segment: /p/<PANEL_SECRET>
 *   SESSION_SECRET        optional; defaults to ADMIN_PASSWORD + PANEL_SECRET
 */

const SESSION_MAX_AGE = 12 * 60 * 60; // seconds
const SESSION_COOKIE = "monchi_session";
const PORTAL_MAX_AGE = 7 * 24 * 60 * 60; // seconds
const PORTAL_COOKIE = "monchi_portal";
const CUSTOMER_STATUSES = ["active", "suspended", "expired"];
const CUSTOMER_PLANS = {
  starter: { title: "شروع", price: 0, botLimit: 1 },
  pro: { title: "حرفه‌ای", price: 490000, botLimit: 1 },
  business: { title: "کسب‌وکار", price: 990000, botLimit: 3 },
  agency: { title: "آژانس", price: 1990000, botLimit: 10 },
};
function primaryOrigin(env) {
  return String(env.PRIMARY_ORIGIN || "").trim().replace(/\/+$/, "");
}

function isPrimaryDeployment(env, origin) {
  const primary = primaryOrigin(env);
  return !primary || primary === String(origin || "").replace(/\/+$/, "");
}

function assertPrimary(env, origin) {
  if (!isPrimaryDeployment(env, origin)) {
    throw new ApiError(409, "این نسخهٔ پشتیبان است؛ مدیریت وبهوک و ربات فقط روی نسخهٔ اصلی انجام می‌شود.");
  }
}
const PANEL_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
  "script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const ALLOWED_UPDATES = [
  "message",
  "callback_query",
  "business_connection",
  "business_message",
  "edited_business_message",
  "deleted_business_messages",
];

const DEFAULT_WORK_HOURS = [
  { d: 0, on: true, from: "09:00", to: "17:00" },
  { d: 1, on: true, from: "09:00", to: "17:00" }, // دوشنبه
  { d: 2, on: true, from: "09:00", to: "17:00" }, // سه‌شنبه
  { d: 3, on: true, from: "09:00", to: "17:00" }, // چهارشنبه
  { d: 4, on: false, from: "09:00", to: "17:00" }, // پنجشنبه
  { d: 5, on: false, from: "09:00", to: "17:00" }, // جمعه
  { d: 6, on: true, from: "10:00", to: "14:00" }, // شنبه
];

const DEFAULTS = {
  secretary_enabled: "1",
  away_message:
    "سلام 👋 الان در دسترس نیستم.\nپیامتون ثبت شد و در اولین فرصت خودم پاسخ می‌دم.",
  ack_message: "پیامتون دریافت شد ✅\nبه‌زودی پاسخ می‌دم.",
  greeting_message:
    "سلام {name} 👋\nمن دستیار پاسخگویی هستم. هر سوالی داری همین‌جا بنویس؛ پیامت ثبت می‌شه و در اسرع وقت جواب می‌گیری.",
  timezone: "Asia/Tehran",
  notify_admin: "1",
  admin_chat_id: "",
  work_hours: JSON.stringify(DEFAULT_WORK_HOURS),
  bot_name: "منشی",
  bot_about: "منشی هوشمند پاسخگویی و مدیریت پیام‌ها",
  bot_description:
    "ربات منشی: پاسخ خودکار، ساعات کاری، قواعد پاسخ کلیدواژه‌ای و پنل مدیریت خصوصی.",
  bot_commands: JSON.stringify([
    { command: "start", description: "شروع و خوش‌آمدگویی" },
    { command: "help", description: "راهنمای استفاده" },
  ]),
  away_until: "0",
  webhook_secret: "",
  // Fallback handle for the site links and the panel until the token's own
  // getMe answer replaces it on connect.
  bot_username: "fxibot1_bot",
  session_epoch: "initial",
  // Public site content and owner-controlled switches (the site panel edits
  // these; the landing page reads them from /api/public/config).
  site_title: "منشی | پاسخگویی تلگرام از حساب خودت",
  site_description:
    "منشی، پاسخگویی تلگرام از حساب خودت: با اتصال Telegram Business پیام‌ها را می‌گیرد و با هویت خودت جواب می‌دهد.",
  site_brand: "منشی",
  site_hero_eyebrow: "برای کسب‌وکارهای کوچک و آدم‌های پرمشغله",
  site_hero_title: "وقتی خودت نیستی، منشی جواب می‌دهد.",
  site_hero_lead:
    "پیام‌های تلگرامت را می‌گیرد و از طریق Telegram Business با هویت خودت جواب می‌دهد؛ نه از یک ربات جدا. تو فقط وقتی رسیدی، سراغ گفتگوهای مهم می‌روی.",
  site_cta_label: "شروع در تلگرام",
  site_accent: "#3f6b52",
  site_keywords: "منشی، تلگرام، پاسخگویی خودکار، Telegram Business",
  site_og_image: "",
  site_contact_email: "",
  site_contact_phone: "",
  site_announcement: "",
  site_announcement_link: "",
  site_announcement_enabled: "0",
  site_maintenance: "0",
  site_maintenance_text: "سایت موقتاً در حال به‌روزرسانی است. لطفاً کمی بعد سر بزنید.",
  site_analytics: "1",
};

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS contacts (
    chat_id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    last_name TEXT,
    business_connection_id TEXT,
    msg_count INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    last_away_at INTEGER NOT NULL DEFAULT 0,
    last_ack_at INTEGER NOT NULL DEFAULT 0,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    direction TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT,
    rule_id INTEGER,
    business_connection_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS business_connections (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    user_chat_id INTEGER,
    user_name TEXT,
    username TEXT,
    bot_id TEXT NOT NULL DEFAULT 'main',
    is_enabled INTEGER NOT NULL DEFAULT 1,
    can_reply INTEGER NOT NULL DEFAULT 0,
    rights_json TEXT NOT NULL DEFAULT '{}',
    connected_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_checked_at INTEGER NOT NULL DEFAULT 0,
    check_error TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    keywords TEXT NOT NULL,
    match_type TEXT NOT NULL DEFAULT 'contains',
    reply TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100,
    hits INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT NOT NULL,
    detail TEXT,
    ip TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    uses INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS broadcasts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    tag TEXT NOT NULL DEFAULT '',
    due_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'operator',
    pass_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_login INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    pass_hash TEXT NOT NULL,
    plan TEXT NOT NULL DEFAULT 'starter',
    status TEXT NOT NULL DEFAULT 'active',
    price INTEGER NOT NULL DEFAULT 0,
    bot_limit INTEGER NOT NULL DEFAULT 1,
    expires_at INTEGER NOT NULL DEFAULT 0,
    session_epoch INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_login INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS processed_updates (
    update_id INTEGER PRIMARY KEY,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS throttle (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    reset_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL DEFAULT '',
    token_enc TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'offline',
    last_error TEXT NOT NULL DEFAULT '',
    hook_secret TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_settings (
    bot_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, id)`,
  `CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    contact TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'site',
    status TEXT NOT NULL DEFAULT 'new',
    note TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS site_visits (
    day TEXT NOT NULL,
    path TEXT NOT NULL DEFAULT '/',
    referrer TEXT NOT NULL DEFAULT '',
    hits INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, path, referrer)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_site_visits_day ON site_visits(day)`,
  `CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_contacts_seen ON contacts(last_seen)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_created ON audit(created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_hook ON bots(hook_secret)`,
];

let schemaReady = null;

async function ensureSchema(env) {
  if (!env.DB) throw new ApiError(500, "اتصال دیتابیس (D1) تنظیم نشده است.");
  if (!schemaReady) {
    schemaReady = (async () => {
      await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
      await ensureColumn(env, "contacts", "business_connection_id", "TEXT");
      await ensureColumn(env, "messages", "business_connection_id", "TEXT");
      await ensureColumn(env, "contacts", "bot_id", "TEXT NOT NULL DEFAULT 'main'");
      await ensureColumn(env, "messages", "bot_id", "TEXT NOT NULL DEFAULT 'main'");
      await ensureColumn(env, "business_connections", "bot_id", "TEXT NOT NULL DEFAULT 'main'");
      await ensureColumn(env, "business_connections", "last_checked_at", "INTEGER NOT NULL DEFAULT 0");
      await ensureColumn(env, "business_connections", "check_error", "TEXT NOT NULL DEFAULT ''");
      await ensureColumn(env, "contacts", "tags", "TEXT NOT NULL DEFAULT ''");
      await ensureColumn(env, "contacts", "note", "TEXT NOT NULL DEFAULT ''");
      await ensureColumn(env, "bots", "customer_id", "INTEGER NOT NULL DEFAULT 0");
      await ensureColumn(env, "rules", "bot_id", "TEXT NOT NULL DEFAULT 'main'");
      await ensureColumn(env, "rules", "window_from", "TEXT NOT NULL DEFAULT ''");
      await ensureColumn(env, "rules", "window_to", "TEXT NOT NULL DEFAULT ''");
      await ensureColumn(env, "rules", "regex_flags", "TEXT NOT NULL DEFAULT 'i'");
      await ensureColumn(env, "broadcasts", "attempts", "INTEGER NOT NULL DEFAULT 0");
      await env.DB.batch([
        env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_contacts_business ON contacts(business_connection_id)"
        ),
        env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_messages_business ON messages(business_connection_id)"
        ),
        env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_bots_customer ON bots(customer_id, created_at)"
        ),
        env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_contacts_bot_seen ON contacts(bot_id, last_seen)"
        ),
        env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_messages_bot_chat ON messages(bot_id, chat_id, id)"
        ),
        env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_rules_bot ON rules(bot_id, enabled, priority)"
        ),
      ]);
      const seed = Object.entries(DEFAULTS).map(([key, value]) =>
        env.DB.prepare(
          "INSERT OR IGNORE INTO settings(key, value, updated_at) VALUES (?, ?, ?)"
        ).bind(key, value, Date.now())
      );
      await env.DB.batch(seed);
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function ensureColumn(env, table, column, type) {
  const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all();
  if ((results || []).some((row) => row.name === column)) return;
  await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------------------------------------------ */
/* crypto & encoding                                                   */
/* ------------------------------------------------------------------ */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function b64url(bytes) {
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function unb64url(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomHex(bytes = 24) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
}

/* Extra bots keep their token encrypted at rest. TOKEN_KEY is preferred so
   rotating the panel password never locks stored bot tokens; the legacy
   material (panel secrets) stays readable for rows sealed before it existed. */
function botTokenMaterials(env) {
  const materials = [];
  const dedicated = String(env.TOKEN_KEY || "").trim();
  if (dedicated) materials.push(`bots|token|${dedicated}`);
  materials.push(
    `bots|${env.SESSION_SECRET || env.ADMIN_PASSWORD || "dev"}|${env.PANEL_SECRET || "panel"}`
  );
  return materials;
}

async function botTokenKey(material) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(material));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function sealToken(env, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await botTokenKey(botTokenMaterials(env)[0]),
    encoder.encode(String(token))
  );
  return `${b64url(iv)}.${b64url(new Uint8Array(cipher))}`;
}

async function openToken(env, sealed) {
  const [ivPart, dataPart] = String(sealed || "").split(".");
  if (!ivPart || !dataPart) return "";
  for (const material of botTokenMaterials(env)) {
    try {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: unb64url(ivPart) },
        await botTokenKey(material),
        unb64url(dataPart)
      );
      return decoder.decode(plain);
    } catch {
      /* try the next key */
    }
  }
  return "";
}

// Extra bots keep their own token, so outgoing calls for their updates must use
// that token. `null` means "use env.TELEGRAM_BOT_TOKEN" (the main bot).
async function botToken(env, botId) {
  const id = String(botId || "main");
  if (id === "main") return null;
  const row = await env.DB.prepare("SELECT token_enc FROM bots WHERE id = ?").bind(id).first();
  if (!row) return null;
  return (await openToken(env, row.token_enc)) || null;
}

async function sessionKey(env) {
  const material = `monchi|${env.SESSION_SECRET || env.ADMIN_PASSWORD || "dev"}|${
    env.PANEL_SECRET || "panel"
  }`;
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(material),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function createSession(env, epoch, { user = "admin", role = "admin" } = {}) {
  const payload = b64url(
    encoder.encode(
      JSON.stringify({
        exp: Date.now() + SESSION_MAX_AGE * 1000,
        n: randomHex(8),
        e: String(epoch || ""),
        u: user,
        r: role,
      })
    )
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await sessionKey(env),
    encoder.encode(payload)
  );
  return `${payload}.${b64url(new Uint8Array(signature))}`;
}

async function verifySession(env, token) {
  if (!token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = b64url(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", await sessionKey(env), encoder.encode(payload))
    )
  );
  if (!safeEqual(expected, signature)) return null;
  try {
    const data = JSON.parse(decoder.decode(unb64url(payload)));
    if (!(Number(data.exp) > Date.now()) || !data.e || data.r === "customer") return null;
    // Only the epoch matters here; reading one row keeps this off the full
    // settings load that every authenticated request would otherwise pay for.
    const row = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'session_epoch'"
    ).first();
    if (!safeEqual(String(data.e), String(row?.value ?? DEFAULTS.session_epoch))) return null;
    const user = String(data.u || "admin");
    const role = ["admin", "operator", "viewer"].includes(data.r) ? data.r : "admin";
    if (user !== "admin") {
      // A deleted or demoted staff account must lose access immediately, not
      // when its 12-hour cookie happens to expire.
      const account = await env.DB.prepare("SELECT role FROM users WHERE username = ?")
        .bind(user)
        .first();
      if (!account) return null;
      return { user, role: USER_ROLES.includes(account.role) ? account.role : "operator" };
    }
    return { user, role };
  } catch {
    return null;
  }
}

async function createPortalSession(env, customer) {
  const payload = b64url(
    encoder.encode(
      JSON.stringify({
        exp: Date.now() + PORTAL_MAX_AGE * 1000,
        n: randomHex(8),
        c: Number(customer.id),
        u: customer.username,
        e: Number(customer.session_epoch || 0),
        r: "customer",
      })
    )
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await sessionKey(env),
    encoder.encode(payload)
  );
  return `${payload}.${b64url(new Uint8Array(signature))}`;
}

async function verifyPortalSession(env, token) {
  if (!token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = b64url(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", await sessionKey(env), encoder.encode(payload))
    )
  );
  if (!safeEqual(expected, signature)) return null;
  try {
    const data = JSON.parse(decoder.decode(unb64url(payload)));
    if (!(Number(data.exp) > Date.now()) || data.r !== "customer") return null;
    const customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
      .bind(Number(data.c) || 0)
      .first();
    if (!customer || customer.status !== "active") return null;
    if (Number(customer.expires_at || 0) > 0 && Number(customer.expires_at) < Date.now()) return null;
    if (Number(data.e) !== Number(customer.session_epoch || 0)) return null;
    return { customerId: Number(customer.id), username: customer.username, role: "customer", customer };
  } catch {
    return null;
  }
}

async function portalAuthed(request, env) {
  return verifyPortalSession(env, getCookie(request, PORTAL_COOKIE));
}

/* Panel accounts live next to the owner password: the owner (ADMIN_PASSWORD)
   always stays a full admin, and extra staff get their own PBKDF2 hash and role. */
const USER_ROLES = ["admin", "operator", "viewer"];

async function hashPassword(password, salt = randomHex(16)) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(String(password)),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    // Cloudflare Workers rejects PBKDF2 above 100,000 iterations at runtime
    // (local workerd does not), so keep this at the production ceiling.
    { name: "PBKDF2", salt: encoder.encode(`monchi|${salt}`), iterations: 100000, hash: "SHA-256" },
    key,
    256
  );
  return `pbkdf2$${salt}$${b64url(new Uint8Array(bits))}`;
}

async function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored || "").split("$");
  if (scheme !== "pbkdf2" || !salt || !hash) return false;
  const candidate = await hashPassword(password, salt);
  return safeEqual(candidate, `pbkdf2$${salt}$${hash}`);
}

async function getUser(env, username) {
  const clean = String(username || "").trim().toLowerCase().slice(0, 40);
  if (!clean) return null;
  return env.DB.prepare("SELECT * FROM users WHERE username = ?").bind(clean).first();
}

function getCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}

function clientIp(request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "local"
  );
}

/* ------------------------------------------------------------------ */
/* responses                                                           */
/* ------------------------------------------------------------------ */

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

async function readJson(request) {
  const raw = await request.text();
  if (!raw || raw.length > 100_000) throw new ApiError(400, "بدنه درخواست نامعتبر است.");
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, "JSON نامعتبر است.");
  }
}

/* ------------------------------------------------------------------ */
/* storage helpers                                                     */
/* ------------------------------------------------------------------ */

async function getSettings(env) {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
  const settings = { ...DEFAULTS };
  for (const row of results || []) settings[row.key] = row.value;
  return settings;
}

async function saveSettings(env, patch) {
  const now = Date.now();
  const statements = Object.entries(patch).map(([key, value]) =>
    env.DB.prepare(
      `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).bind(key, String(value), now)
  );
  if (statements.length) await env.DB.batch(statements);
  return getSettings(env);
}

// Settings that a customer may override for their own bot. Anything not in
// this list (site content, panel secrets, webhook key) stays owner-only.
const CUSTOMER_SETTING_KEYS = [
  "secretary_enabled",
  "away_message",
  "ack_message",
  "greeting_message",
  "timezone",
  "notify_admin",
  "admin_chat_id",
  "work_hours",
  "bot_name",
  "bot_about",
  "bot_description",
  "bot_commands",
];

async function getSettingsForBot(env, botId = "main") {
  const settings = await getSettings(env);
  if (!botId || botId === "main") return settings;
  const { results } = await env.DB.prepare(
    "SELECT key, value FROM bot_settings WHERE bot_id = ?"
  )
    .bind(botId)
    .all();
  const merged = { ...settings, admin_chat_id: "", webhook_secret: "" };
  for (const row of results || []) {
    if (CUSTOMER_SETTING_KEYS.includes(row.key)) merged[row.key] = row.value;
  }
  return merged;
}

async function saveBotSettings(env, botId, patch) {
  const allowed = Object.fromEntries(
    Object.entries(patch || {}).filter(([key]) => CUSTOMER_SETTING_KEYS.includes(key))
  );
  if (!Object.keys(allowed).length) return getSettingsForBot(env, botId);
  const now = Date.now();
  await env.DB.batch(
    Object.entries(allowed).map(([key, value]) =>
      env.DB.prepare(
        `INSERT INTO bot_settings(bot_id, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(bot_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).bind(botId, key, String(value), now)
    )
  );
  return getSettingsForBot(env, botId);
}

async function logAudit(env, action, detail, ip = "") {
  try {
    await env.DB.prepare(
      "INSERT INTO audit(action, detail, ip, created_at) VALUES (?, ?, ?, ?)"
    )
      .bind(action, String(detail || "").slice(0, 500), ip, Date.now())
      .run();
  } catch {
    /* audit must never break the request */
  }
}

async function bumpThrottle(env, key, limit, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT count, reset_at FROM throttle WHERE key = ?")
    .bind(key)
    .first();
  if (!row || Number(row.reset_at) < now) {
    await env.DB.prepare(
      `INSERT INTO throttle(key, count, reset_at) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at`
    )
      .bind(key, now + windowMs)
      .run();
    return { allowed: true, retryAfter: 0 };
  }
  if (Number(row.count) >= limit) {
    return { allowed: false, retryAfter: Number(row.reset_at) - now };
  }
  await env.DB.prepare("UPDATE throttle SET count = count + 1 WHERE key = ?")
    .bind(key)
    .run();
  return { allowed: true, retryAfter: 0 };
}

/* ------------------------------------------------------------------ */
/* telegram                                                            */
/* ------------------------------------------------------------------ */

async function tg(env, method, payload, tokenOverride = null) {
  const token = String(tokenOverride || env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token) {
    return { ok: false, simulated: true, description: "TELEGRAM_BOT_TOKEN تنظیم نشده است." };
  }
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload || {}),
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!data || !data.ok) {
      return {
        ok: false,
        description: data?.description || `خطای تلگرام (${response.status})`,
        code: data?.error_code || response.status,
      };
    }
    return { ok: true, result: data.result };
  } catch (error) {
    return { ok: false, description: `عدم دسترسی به تلگرام: ${error.message || error}` };
  }
}

// A registered webhook is not proof of a working one: Telegram keeps serving an
// old URL (with an old secret) or keeps rejecting updates with 401. The main bot
// and every extra bot go through this single check so the panel reports them the
// same way.
function webhookIssueOf(lastError) {
  return /(^|\D)401(\D|$)|unauthorized/i.test(String(lastError || ""));
}

async function webhookHealth(env, token, hookSecret) {
  const info = await tg(env, "getWebhookInfo", {}, token);
  if (!info.ok) {
    const error = String(info.description || "بررسی وبهوک با خطا روبه‌رو شد.").slice(0, 300);
    // getWebhookInfo returns 401 for a revoked token and 404 for a token whose
    // bot no longer exists. In both cases no webhook can be working, and the
    // previous panel reported "not configured", which hid the real cause.
    const tokenInvalid =
      Number(info.code) === 401 ||
      Number(info.code) === 404 ||
      /unauthorized|not found/i.test(error);
    return {
      checked: false,
      configured: false,
      tokenInvalid,
      stale: false,
      issue: tokenInvalid ? "invalid_token" : "check_failed",
      urlMatches: false,
      url: "",
      lastError: error,
      error,
      pending: 0,
    };
  }
  const url = String(info.result?.url || "");
  const lastError = String(info.result?.last_error_message || "").slice(0, 300);
  let urlMatches = false;
  if (url && hookSecret) {
    try {
      urlMatches = new URL(url).pathname === `/api/tg/${hookSecret}`;
    } catch {
      urlMatches = false;
    }
  }
  const unauthorized = webhookIssueOf(lastError);
  const stale = Boolean(url) && (!hookSecret || !urlMatches || unauthorized);
  return {
    checked: true,
    configured: Boolean(url),
    tokenInvalid: false,
    stale,
    issue: !stale ? "" : unauthorized ? "unauthorized" : !hookSecret ? "missing_secret" : "url_mismatch",
    urlMatches,
    url,
    lastError,
    error: "",
    pending: Number(info.result?.pending_update_count || 0),
  };
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[\u200c\u200f\u200e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function ruleMatches(text, rule, timeZone = "Asia/Tehran") {
  let keywords = [];
  try {
    keywords = JSON.parse(rule.keywords || "[]");
  } catch {
    return false;
  }
  if (!Array.isArray(keywords)) return false;
  // Optional active window: a rule can be limited to part of the day.
  if (rule.window_from || rule.window_to) {
    const { minutes } = localTimeParts(timeZone, Date.now());
    const from = clockToMinutes(rule.window_from || "00:00");
    const to = clockToMinutes(rule.window_to || "23:59") + 1;
    const inside = from <= to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
    if (!inside) return false;
  }
  if (rule.match_type === "regex") {
    return keywords.some((keyword) => {
      const pattern = String(keyword || "").trim();
      if (!pattern) return false;
      try {
        return new RegExp(pattern, "iu").test(String(text || ""));
      } catch {
        return false;
      }
    });
  }
  const haystack = normalizeText(text);
  return keywords.some((keyword) => {
    const needle = normalizeText(keyword);
    if (!needle) return false;
    if (rule.match_type === "exact") return haystack === needle;
    if (rule.match_type === "starts") return haystack.startsWith(needle);
    return haystack.includes(needle);
  });
}

function extractText(message) {
  let text = (message.text || message.caption || "").trim();
  if (!text) {
    if (message.photo) text = "📷 عکس";
    else if (message.voice) text = "🎙 پیام صوتی";
    else if (message.video) text = "🎬 ویدیو";
    else if (message.video_note) text = "🎥 پیام ویدیویی";
    else if (message.audio) text = "🎧 فایل صوتی";
    else if (message.document) text = `📎 فایل${message.document.file_name ? `: ${message.document.file_name}` : ""}`;
    else if (message.sticker) text = "✨ استیکر";
    else if (message.location) text = "📍 موقعیت مکانی";
    else if (message.contact) text = "👤 مخاطب";
    else text = "—";
  }
  return text.slice(0, 4000);
}

function renderTemplate(template, from) {
  const name = [from?.first_name, from?.last_name].filter(Boolean).join(" ") || "دوست عزیز";
  return String(template || "")
    .replace(/\{name\}/g, name)
    .replace(/\{username\}/g, from?.username ? `@${from.username}` : "")
    .slice(0, 4000);
}

function localTimeParts(timeZone, nowMs) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || "Asia/Tehran",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(nowMs));
  const lookup = {};
  for (const part of parts) lookup[part.type] = part.value;
  const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = Number(lookup.hour) % 24;
  return {
    day: days[lookup.weekday] ?? 0,
    minutes: hour * 60 + Number(lookup.minute || 0),
  };
}

function clockToMinutes(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ""));
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

function isWithinWorkHours(rawWorkHours, timeZone, nowMs = Date.now()) {
  let hours = DEFAULT_WORK_HOURS;
  try {
    const parsed = JSON.parse(rawWorkHours || "[]");
    if (Array.isArray(parsed) && parsed.length === 7) hours = parsed;
  } catch {
    /* use defaults */
  }
  const { day, minutes } = localTimeParts(timeZone, nowMs);
  const entry = hours[day];
  if (!entry || !entry.on) return false;
  const from = clockToMinutes(entry.from);
  const to = clockToMinutes(entry.to);
  if (from === to) return false;
  if (from < to) return minutes >= from && minutes < to;
  return minutes >= from || minutes < to; // overnight window
}

async function sendAndStore(
  env,
  chatId,
  text,
  direction,
  ruleId = null,
  { businessConnectionId = null, botId = "main", token = null } = {}
) {
  const body = String(text || "").slice(0, 4000);
  if (!body) return { ok: false, status: "empty" };
  const payload = {
    chat_id: chatId,
    text: body,
    link_preview_options: { is_disabled: true },
  };
  if (businessConnectionId) payload.business_connection_id = businessConnectionId;
  const response = await tg(env, "sendMessage", payload, token);
  let status;
  let ok;
  if (response.ok) {
    ok = true;
    status = "sent";
  } else if (response.simulated) {
    ok = true;
    status = "simulated";
  } else {
    ok = false;
    status = `failed: ${String(response.description || "error").slice(0, 180)}`;
  }
  await insertMessage(env, chatId, direction, body, status, { ruleId, businessConnectionId, botId });
  return { ok, status, simulated: !!response.simulated, description: response.description };
}

async function notifyAdmin(env, settings, from, chatId, text, { business = null } = {}) {
  const adminId = Number(settings.admin_chat_id || 0);
  if (!adminId || settings.notify_admin !== "1") return;
  const who = [from?.first_name, from?.last_name].filter(Boolean).join(" ") || "کاربر";
  const username = from?.username ? `@${from.username}` : "بدون یوزرنیم";
  const source = business ? `\n💼 حساب: ${business.user_name || business.username || "Business"}` : "";
  const body =
    `📩 پیام جدید${source}\n\n` +
    `👤 ${who} (${username})\n` +
    `🆔 ${chatId}\n\n` +
    `${String(text).slice(0, 900)}`;
  await tg(env, "sendMessage", {
    chat_id: adminId,
    text: body.slice(0, 4000),
    link_preview_options: { is_disabled: true },
  });
}

function canReplyBusiness(connection) {
  return Boolean(
    connection && Number(connection.is_enabled) === 1 && Number(connection.can_reply) === 1
  );
}

async function getBusinessConnectionRow(env, id) {
  if (!id) return null;
  return env.DB.prepare("SELECT * FROM business_connections WHERE id = ?").bind(id).first();
}

async function saveBusinessConnection(env, connection, botId = "main") {
  const id = String(connection?.id || "").trim().slice(0, 200);
  if (!id) return null;
  const user = connection.user || {};
  const rights = connection.rights || {};
  const canReply = rights.can_reply === true || connection.can_reply === true;
  const enabled = connection.is_enabled !== false;
  const name =
    [user.first_name, user.last_name].filter(Boolean).join(" ") ||
    (user.username ? `@${user.username}` : "");
  const connectedAt =
    Number(connection.date || 0) > 0 ? Number(connection.date) * 1000 : Date.now();

  await env.DB.prepare(
    `INSERT INTO business_connections(
       id, bot_id, user_id, user_chat_id, user_name, username, is_enabled, can_reply, rights_json, connected_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       bot_id = CASE WHEN excluded.bot_id = 'main' THEN business_connections.bot_id ELSE excluded.bot_id END,
       user_id = CASE WHEN excluded.user_id > 0 THEN excluded.user_id ELSE business_connections.user_id END,
       user_chat_id = COALESCE(excluded.user_chat_id, business_connections.user_chat_id),
       user_name = COALESCE(NULLIF(excluded.user_name, ''), business_connections.user_name),
       username = COALESCE(excluded.username, business_connections.username),
       is_enabled = excluded.is_enabled,
       can_reply = excluded.can_reply,
       rights_json = excluded.rights_json,
       updated_at = excluded.updated_at`
  )
    .bind(
      id,
      String(botId || "main"),
      Number(user.id || 0),
      Number(connection.user_chat_id || 0) || null,
      name || null,
      user.username || null,
      enabled ? 1 : 0,
      canReply ? 1 : 0,
      JSON.stringify(rights).slice(0, 4000),
      connectedAt,
      Date.now()
    )
    .run();

  return getBusinessConnectionRow(env, id);
}

async function handleBusinessConnection(env, connection, botId = "main") {
  if (!connection?.id) return;
  const existing = await getBusinessConnectionRow(env, connection.id);
  const saved = await saveBusinessConnection(env, connection, botId);
  const enabled = Number(saved?.is_enabled) === 1;
  const label =
    [saved?.user_name, saved?.username ? `@${saved.username}` : ""].filter(Boolean).join(" ") ||
    String(connection.id).slice(0, 12);
  await logAudit(
    env,
    enabled ? "business.connected" : "business.disabled",
    label,
    "telegram"
  );

  if (enabled && !existing && Number(saved?.user_chat_id || 0) > 0) {
    await tg(env, "sendMessage", {
      chat_id: Number(saved.user_chat_id),
      text:
        "✅ اتصال Telegram Business برقرار شد.\n\n" +
        "از این پس پاسخ‌های منشی از حساب خودتان ارسال می‌شود. " +
        "برای دیدن وضعیت، پنل را تازه کنید.",
      link_preview_options: { is_disabled: true },
    }, await botToken(env, botId));
  }
}

async function upsertContact(env, chatId, profile, incoming, businessConnectionId = null, botId = "main") {
  const now = Date.now();
  // RETURNING gives the fresh row in the same round-trip, so callers no longer
  // need a follow-up SELECT before deciding how to reply.
  return env.DB.prepare(
    `INSERT INTO contacts(
       chat_id, username, first_name, last_name, business_connection_id, bot_id,
       msg_count, unread, first_seen, last_seen
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       username = COALESCE(excluded.username, contacts.username),
       first_name = COALESCE(excluded.first_name, contacts.first_name),
       last_name = COALESCE(excluded.last_name, contacts.last_name),
       business_connection_id = COALESCE(excluded.business_connection_id, contacts.business_connection_id),
       bot_id = excluded.bot_id,
       last_seen = excluded.last_seen,
       msg_count = contacts.msg_count + excluded.msg_count,
       unread = contacts.unread + excluded.unread
     RETURNING *`
  )
    .bind(
      chatId,
      profile?.username || null,
      profile?.first_name || null,
      profile?.last_name || null,
      businessConnectionId,
      botId,
      incoming ? 1 : 0,
      incoming ? 1 : 0,
      now,
      now
    )
    .first();
}

function insertMessage(
  env,
  chatId,
  direction,
  text,
  status,
  { ruleId = null, businessConnectionId = null, botId = "main" } = {}
) {
  return env.DB.prepare(
    `INSERT INTO messages(chat_id, direction, text, status, rule_id, business_connection_id, bot_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(chatId, direction, text, status, ruleId, businessConnectionId, botId, Date.now())
    .run();
}

async function autoRespond(
  env,
  settings,
  { chatId, from, text, contact, businessConnectionId = null, business = null, botId = "main", token = null }
) {
  const now = Date.now();
  let rules = await env.DB.prepare(
    "SELECT id, keywords, match_type, reply, window_from, window_to FROM rules WHERE enabled = 1 AND bot_id = ? ORDER BY priority ASC, id ASC"
  )
    .bind(botId)
    .all();
  if (!(rules.results || []).length && botId !== "main") {
    // Owner-owned helper bots inherit the owner's main rules until they get
    // their own. Customer bots never read another tenant's rules.
    const row = await env.DB.prepare("SELECT customer_id FROM bots WHERE id = ?").bind(botId).first();
    if (Number(row?.customer_id || 0) === 0) {
      rules = await env.DB.prepare(
        "SELECT id, keywords, match_type, reply, window_from, window_to FROM rules WHERE enabled = 1 AND bot_id = 'main' ORDER BY priority ASC, id ASC"
      ).all();
    }
  }
  const hit = (rules.results || []).find((rule) =>
    ruleMatches(text, rule, settings.timezone || "Asia/Tehran")
  );
  const send = (body, direction, ruleId = null) =>
    sendAndStore(env, chatId, body, direction, ruleId, { businessConnectionId, botId, token });

  if (hit) {
    const sent = await send(hit.reply, "auto", hit.id);
    if (sent.ok) {
      await env.DB.prepare("UPDATE rules SET hits = hits + 1 WHERE id = ?").bind(hit.id).run();
    }
  } else if (settings.secretary_enabled === "1") {
    const away = Number(settings.away_until || 0) > now;
    const open = isWithinWorkHours(settings.work_hours, settings.timezone, now);
    if (away || !open) {
      if (now - Number(contact.last_away_at || 0) > 6 * 3600_000) {
        await send(settings.away_message, "auto");
        await env.DB.prepare("UPDATE contacts SET last_away_at = ? WHERE chat_id = ?")
          .bind(now, chatId)
          .run();
      }
    } else if (now - Number(contact.last_ack_at || 0) > 12 * 3600_000) {
      await send(settings.ack_message, "auto");
      await env.DB.prepare("UPDATE contacts SET last_ack_at = ? WHERE chat_id = ?")
        .bind(now, chatId)
        .run();
    }
  }

  await notifyAdmin(env, settings, from, chatId, text, { business });
}

async function handleBusinessMessage(env, message, settings, { botId = "main", token = null } = {}) {
  const connectionId = String(message.business_connection_id || "").trim();
  const chatId = message.chat?.id;
  if (!connectionId || !chatId || message.from?.is_bot) return;
  // A Business update belongs to the bot it was delivered to, so replies for an
  // extra bot must use that bot's token; the main bot keeps using the env token.
  const sendToken = token || (await botToken(env, botId));

  let connection = await getBusinessConnectionRow(env, connectionId);
  if (!connection) {
    const fetched = await tg(
      env,
      "getBusinessConnection",
      { business_connection_id: connectionId },
      sendToken
    );
    if (fetched.ok && fetched.result) {
      connection = await saveBusinessConnection(env, fetched.result, botId);
    }
  }

  const ownerId = Number(connection?.user_id || 0);
  const from = message.from || {};
  const outgoing = ownerId > 0 && Number(from.id) === ownerId;
  const text = extractText(message);
  const profile = outgoing ? message.chat : from;

  const contact = await upsertContact(env, chatId, profile, !outgoing, connectionId, botId);
  if (outgoing) {
    await insertMessage(env, chatId, "out", text, "received", {
      businessConnectionId: connectionId,
      botId,
    });
    return;
  }

  await insertMessage(env, chatId, "in", text, "received", {
    businessConnectionId: connectionId,
    botId,
  });
  if (!contact || Number(contact.blocked) === 1) return;

  if (!canReplyBusiness(connection)) {
    await logAudit(env, "business.no_reply", `connection=${connectionId}`, "telegram");
    return;
  }

  await autoRespond(env, settings, {
    chatId,
    from,
    text,
    contact,
    businessConnectionId: connectionId,
    business: connection,
    botId,
    token: sendToken,
  });
}

async function adminBusiness(env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM business_connections ORDER BY is_enabled DESC, updated_at DESC"
  ).all();
  const settings = await getSettings(env);
  const { results: botRows } = await env.DB.prepare("SELECT id, username, label FROM bots").all();
  const botNames = new Map(
    (botRows || []).map((row) => [row.id, row.username ? `@${row.username}` : row.label || row.id])
  );
  const mainName = settings.bot_username ? `@${settings.bot_username}` : "ربات اصلی";
  return {
    tokenConfigured: Boolean(String(env.TELEGRAM_BOT_TOKEN || "").trim()) || (botRows || []).length > 0,
    // Last sweep, whether it ran from the cron trigger or from an open dashboard.
    checkedAt: Number(settings.business_checked_at || 0),
    connections: (results || []).map((row) => {
      let rights = {};
      try {
        rights = JSON.parse(row.rights_json || "{}");
      } catch {
        rights = {};
      }
      return {
        id: row.id,
        botId: String(row.bot_id || "main"),
        botName: String(row.bot_id || "main") === "main" ? mainName : botNames.get(row.bot_id) || String(row.bot_id),
        userId: row.user_id,
        userChatId: row.user_chat_id,
        name: row.user_name || "",
        username: row.username || "",
        isEnabled: Number(row.is_enabled) === 1,
        canReply: Number(row.can_reply) === 1,
        canReadMessages: rights.can_read_messages === true,
        connectedAt: row.connected_at,
        updatedAt: row.updated_at,
        lastCheckedAt: Number(row.last_checked_at || 0),
        checkError: row.check_error || "",
      };
    }),
  };
}

async function refreshBusinessConnections(env, { notify = false } = {}) {
  const { results } = await env.DB.prepare("SELECT * FROM business_connections").all();
  const rows = results || [];
  const settings = notify ? await getSettings(env) : null;
  const errors = [];
  let changed = 0;

  for (const row of rows) {
    const botId = String(row.bot_id || "main");
    const token = await botToken(env, botId);
    if (botId === "main" && !String(env.TELEGRAM_BOT_TOKEN || "").trim()) {
      errors.push({ id: row.id, error: "TELEGRAM_BOT_TOKEN تنظیم نشده است." });
      continue;
    }
    if (botId !== "main" && !token) {
      errors.push({ id: row.id, error: "توکن این ربات قابل خواندن نیست." });
      continue;
    }
    const fetched = await tg(
      env,
      "getBusinessConnection",
      { business_connection_id: row.id },
      token
    );
    if (!fetched.ok || !fetched.result) {
      const message = String(fetched.description || "بررسی ناموفق بود.").slice(0, 300);
      errors.push({ id: row.id, error: message });
      await env.DB.prepare(
        "UPDATE business_connections SET last_checked_at = ?, check_error = ? WHERE id = ?"
      )
        .bind(Date.now(), message, row.id)
        .run();
      continue;
    }

    const before = {
      enabled: Number(row.is_enabled) === 1,
      canReply: Number(row.can_reply) === 1,
    };
    const saved = await saveBusinessConnection(env, { ...fetched.result, id: row.id }, botId);
    const after = {
      enabled: Number(saved?.is_enabled) === 1,
      canReply: Number(saved?.can_reply) === 1,
    };
    await env.DB.prepare(
      "UPDATE business_connections SET last_checked_at = ?, check_error = '' WHERE id = ?"
    )
      .bind(Date.now(), row.id)
      .run();
    if (before.enabled === after.enabled && before.canReply === after.canReply) continue;

    changed += 1;
    const label = saved?.user_name || saved?.username || row.id;
    await logAudit(
      env,
      after.enabled ? "business.connected" : "business.disabled",
      `checked:${label}`,
      notify ? "cron" : "panel"
    );
    const adminId = Number(settings?.admin_chat_id || 0);
    if (notify && adminId && (!after.enabled || !after.canReply)) {
      await tg(
        env,
        "sendMessage",
        {
          chat_id: adminId,
          text:
            `⚠️ ${after.enabled ? "اجازهٔ پاسخ‌دادن به پیام‌ها گرفته شد." : "اتصال Business قطع شد."}\n\n` +
            "منشی دیگر نمی‌تواند از حساب شما پاسخ بدهد. در تلگرام → Chat Automation دوباره وصل کنید.",
          link_preview_options: { is_disabled: true },
        },
        token
      );
    }
  }

  await saveSettings(env, { business_checked_at: String(Date.now()) });
  return { ok: true, changed, errors, ...(await adminBusiness(env)) };
}

async function statsForTelegram(env, settings, botId = "main") {
  const rows = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS c FROM contacts WHERE bot_id = ?").bind(botId),
    env.DB.prepare("SELECT COUNT(*) AS c FROM messages WHERE direction = 'in' AND bot_id = ?").bind(botId),
    env.DB.prepare("SELECT COUNT(*) AS c FROM rules WHERE enabled = 1 AND bot_id = ?").bind(botId),
  ]);
  const count = (row) => Number(row?.results?.[0]?.c || 0);
  const open = isWithinWorkHours(settings.work_hours, settings.timezone);
  const away = Number(settings.away_until || 0) > Date.now();
  return (
    `📊 آمار منشی\n\n` +
    `👥 مخاطبین: ${count(rows[0])}\n` +
    `💬 پیام‌های دریافتی: ${count(rows[1])}\n` +
    `⚙️ قواعد فعال: ${count(rows[2])}\n` +
    `🟢 منشی: ${settings.secretary_enabled === "1" ? "روشن" : "خاموش"}\n` +
    `🕒 وضعیت: ${away ? "حالت سکوت" : open ? "در ساعات کاری" : "خارج از ساعات کاری"}`
  );
}

async function handleAdminMessage(env, settings, message, text, ctx = {}) {
  const chatId = message.chat.id;
  const botId = ctx.botId || "main";
  const saveForBot = (patch) =>
    botId === "main" ? saveSettings(env, patch) : saveBotSettings(env, botId, patch);
  const command = text.startsWith("/")
    ? text.split(/\s+/)[0].split("@")[0].toLowerCase()
    : "";
  let reply;

  switch (command) {
    case "/id":
      reply =
        `🆔 شناسه گفتگوی شما:\n${chatId}\n\n` +
        `این عدد را در پنل → منشی → شناسه مدیر ثبت کنید تا اعلان‌ها فعال شود.`;
      break;
    case "/on":
      await saveForBot({ secretary_enabled: "1" });
      await logAudit(env, "bot.command", "/on", "telegram");
      reply = "✅ حالت منشی روشن شد.";
      break;
    case "/off":
      await saveForBot({ secretary_enabled: "0" });
      await logAudit(env, "bot.command", "/off", "telegram");
      reply = "⛔️ حالت منشی خاموش شد.";
      break;
    case "/away":
      if (botId === "main") await saveSettings(env, { away_until: String(Date.now() + 4 * 3600_000) });
      else await saveForBot({ secretary_enabled: "0" });
      await logAudit(env, "bot.command", "/away 4h", "telegram");
      reply =
        botId === "main"
          ? "🌙 حالت سکوت برای ۴ ساعت فعال شد."
          : "⛔️ منشی این ربات خاموش شد؛ با /back دوباره روشنش کنید.";
      break;
    case "/back":
      if (botId === "main") await saveSettings(env, { away_until: "0" });
      else await saveForBot({ secretary_enabled: "1" });
      await logAudit(env, "bot.command", "/back", "telegram");
      reply = "☀️ حالت سکوت غیرفعال شد.";
      break;
    case "/stats":
      reply = await statsForTelegram(env, settings, botId);
      break;
    case "/panel": {
      const origin = ctx.origin || settings.public_origin || "";
      const secret = (env.PANEL_SECRET || "").trim();
      reply =
        origin && secret
          ? `🔐 ${botId === "main" ? "پنل مدیریت" : "پنل مشتری"}:\n${origin}/${botId === "main" ? "p" : "u"}/${encodeURIComponent(secret)}`
          : "آدرس عمومی پنل مشخص نیست؛ یک بار در پنل روی «اتصال ربات» بزنید.";
      break;
    }
    case "/bots":
      if (botId !== "main") {
        reply = "فهرست همهٔ ربات‌ها فقط در پنل اصلی در دسترس است.";
        break;
      }
      reply = await botSummaryForTelegram(env);
      break;
    case "/newbot": {
      if (botId !== "main") {
        reply = "ساخت ربات جدید از پنل مشتری انجام می‌شود، نه از داخل ربات.";
        break;
      }
      const rest = text.slice(command.length).trim();
      const [rawToken, ...labelParts] = rest.split(/\s+/);
      if (!rawToken) {
        reply = "توکن ربات را بعد از دستور بفرستید:\n/newbot 123456789:AA… [نام دلخواه]";
        break;
      }
      if (message.message_id) {
        // The message carries the token; drop it from the chat once read.
        await tg(env, "deleteMessage", { chat_id: chatId, message_id: message.message_id });
      }
      const origin = ctx.origin || settings.public_origin || "";
      if (!origin) {
        reply = "آدرس عمومی سرور مشخص نیست؛ یک بار از پنل «اتصال ربات» را بزنید.";
        break;
      }
      try {
        const created = await provisionBot(env, {
          token: rawToken,
          label: labelParts.join(" "),
          origin,
        });
        reply = created.online
          ? `✅ @${created.username || "ربات"} ساخته و آنلاین شد.\nهمین حالا در تلگرام بازش کنید و /start بزنید.`
          : `⚠️ ثبت شد ولی وبهوک آنلاین نشد:\n${created.error}`;
      } catch (error) {
        reply = `⚠️ ${error.message}`;
      }
      break;
    }
    case "/delbot": {
      if (botId !== "main") {
        reply = "حذف ربات از پنل مشتری انجام می‌شود.";
        break;
      }
      const target = text.slice(command.length).trim();
      if (!target) {
        reply = "شناسه یا یوزرنیم ربات را بدهید:\n/delbot @my_bot";
        break;
      }
      const row = await findBotByTarget(env, target);
      if (!row) {
        reply = "ربات پیدا نشد.";
        break;
      }
      await removeBotRow(env, row);
      reply = `🗑 ربات @${row.username || row.id} حذف و وبهوکش برداشته شد.`;
      break;
    }
    default:
      reply =
        "دستورهای مدیریتی:\n\n" +
        "/stats — آمار منشی\n" +
        "/on — روشن کردن منشی\n" +
        "/off — خاموش کردن منشی\n" +
        "/away — حالت سکوت ۴ ساعته\n" +
        "/back — پایان سکوت\n" +
        "/panel — لینک پنل خصوصی\n" +
        "/bots — فهرست ربات‌ها\n" +
        "/newbot <token> — ساخت ربات جدید\n" +
        "/delbot <@user|id> — حذف ربات\n" +
        "/id — نمایش شناسه گفتگو";
  }
  await tg(env, "sendMessage", {
    chat_id: chatId,
    text: reply,
    link_preview_options: { is_disabled: true },
  }, ctx.token || (await botToken(env, botId)));
}

async function handleTelegramUpdate(env, update, ctx = {}) {
  if (!update || typeof update !== "object") return;
  const botId = ctx.botId || "main";
  const token = ctx.token || null;

  if (update.update_id != null) {
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO processed_updates(update_id, created_at) VALUES (?, ?)"
    )
      .bind(update.update_id, Date.now())
      .run();
    if (inserted.meta && inserted.meta.changes === 0) return;
  }

  if (update.business_connection) {
    await handleBusinessConnection(env, update.business_connection, botId);
    return;
  }

  if (update.business_message) {
    const settings = await getSettingsForBot(env, botId);
    await handleBusinessMessage(env, update.business_message, settings, { botId, token });
    return;
  }

  if (update.edited_business_message || update.deleted_business_messages) {
    await logAudit(env, "business.update", Object.keys(update).join(","), "telegram");
    return;
  }

  if (update.callback_query) {
    await tg(env, "answerCallbackQuery", { callback_query_id: update.callback_query.id });
    return;
  }

  const message = update.message;
  if (!message || !message.chat || message.chat.type !== "private") return;
  if (message.from?.is_bot) return;

  const settings = await getSettingsForBot(env, botId);
  const chatId = message.chat.id;
  const from = message.from || {};
  const adminId = Number(settings.admin_chat_id || 0);
  const text = extractText(message);

  if (adminId && chatId === adminId) {
    await handleAdminMessage(env, settings, message, text, ctx);
    return;
  }

  // Until an admin chat is configured, /id is the one command that must still
  // answer, otherwise the owner can never learn the number the panel asks for.
  if (!adminId && botId === "main" && /^\/id(@\w+)?$/i.test(text.trim())) {
    await tg(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text:
          `🆔 شناسه گفتگوی شما:\n${chatId}\n\n` +
          "این عدد را در پنل → حالت منشی → شناسه مدیر ثبت کنید تا کنترل ربات و اعلان‌ها فعال شود.",
        link_preview_options: { is_disabled: true },
      },
      token
    );
    return;
  }

  const contact = await upsertContact(env, chatId, from, true, null, botId);
  await insertMessage(env, chatId, "in", text, "received", { botId });
  if (!contact || Number(contact.blocked) === 1) return;

  const command = text.startsWith("/")
    ? text.split(/\s+/)[0].split("@")[0].toLowerCase()
    : "";

  if (command === "/start") {
    const intro = renderTemplate(settings.greeting_message, from);
    const features =
      "\n\n✨ من این کارها را انجام می‌دهم:\n" +
      "• پاسخ خودکار با قواعد کلیدواژه‌ای\n" +
      "• پاسخ در ساعات کاری و پیام سکوت خارج از آن\n" +
      "• ثبت همهٔ گفتگوها برای پیگیری در پنل\n" +
      "• اعلان پیام جدید به مدیر\n\n" +
      "دستورها: /help راهنما · /id شناسهٔ گفتگو";
    await sendAndStore(env, chatId, `${intro}${features}`, "out", null, { botId, token });
    return;
  }
  if (command === "/help") {
    await sendAndStore(
      env,
      chatId,
      "راهنمای منشی 📘\n\n" +
        "من این کارها را انجام می‌دهم:\n" +
        "• پاسخ خودکار به پیام‌ها با قواعد کلیدواژه‌ای\n" +
        "• رعایت ساعات کاری و حالت سکوت\n" +
        "• ثبت همهٔ گفتگوها در پنل\n" +
        "• اعلان پیام جدید به مدیر\n" +
        "• گزارش آمار با /stats\n\n" +
        "دستورها: /start شروع، /help همین راهنما، /id شناسهٔ گفتگو.\n" +
        "برای تنظیم متن‌ها، قواعد و ساعات کاری از پنل استفاده کنید.",
      "out",
      null,
      { botId, token }
    );
    return;
  }

  await autoRespond(env, settings, { chatId, from, text, contact, botId, token });
}

/* ------------------------------------------------------------------ */
/* validation                                                          */
/* ------------------------------------------------------------------ */

const TEXT_LIMITS = {
  away_message: 1000,
  ack_message: 1000,
  greeting_message: 1200,
  bot_name: 64,
  bot_about: 120,
  bot_description: 512,
  timezone: 64,
  admin_chat_id: 32,
};

function validClock(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || "")) ? String(value) : "09:00";
}

function sanitizeSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "ورودی نامعتبر است.");
  }
  const out = {};

  for (const [key, max] of Object.entries(TEXT_LIMITS)) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string") throw new ApiError(400, `مقدار ${key} باید متن باشد.`);
    out[key] = input[key].slice(0, max);
  }

  if (out.admin_chat_id !== undefined) {
    const value = out.admin_chat_id.trim();
    if (value && !/^-?\d{3,20}$/.test(value)) {
      throw new ApiError(400, "شناسه مدیر باید عددی باشد (مثل 123456789).");
    }
    out.admin_chat_id = value;
  }

  if (out.timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: out.timezone });
    } catch {
      throw new ApiError(400, "منطقه زمانی نامعتبر است.");
    }
  }

  for (const key of ["secretary_enabled", "notify_admin"]) {
    if (input[key] === undefined) continue;
    out[key] = input[key] === "1" || input[key] === 1 || input[key] === true ? "1" : "0";
  }

  if (input.away_until !== undefined) {
    const value = Number(input.away_until);
    if (!Number.isFinite(value) || value < 0 || value > Date.now() + 30 * 86400_000) {
      throw new ApiError(400, "زمان حالت سکوت نامعتبر است.");
    }
    out.away_until = String(Math.floor(value));
  }

  if (input.work_hours !== undefined) {
    let hours = input.work_hours;
    if (typeof hours === "string") {
      try {
        hours = JSON.parse(hours);
      } catch {
        throw new ApiError(400, "ساعات کاری نامعتبر است.");
      }
    }
    if (!Array.isArray(hours) || hours.length !== 7) {
      throw new ApiError(400, "ساعات کاری باید برای ۷ روز ارسال شود.");
    }
    out.work_hours = JSON.stringify(
      hours.map((entry, index) => ({
        d: index,
        on: !!(entry && entry.on),
        from: validClock(entry && entry.from),
        to: validClock(entry && entry.to),
      }))
    );
  }

  if (input.bot_commands !== undefined) {
    let commands = input.bot_commands;
    if (typeof commands === "string") {
      try {
        commands = JSON.parse(commands);
      } catch {
        throw new ApiError(400, "فهرست دستورها نامعتبر است.");
      }
    }
    if (!Array.isArray(commands) || commands.length > 20) {
      throw new ApiError(400, "حداکثر ۲۰ دستور مجاز است.");
    }
    out.bot_commands = JSON.stringify(
      commands
        .map((item) => ({
          command: String(item?.command || "")
            .replace(/[^a-zA-Z0-9_]/g, "")
            .slice(0, 32),
          description: String(item?.description || "").slice(0, 256),
        }))
        .filter((item) => item.command && item.description)
    );
  }

  if (!Object.keys(out).length) throw new ApiError(400, "تغییری ارسال نشد.");
  return out;
}

function sanitizeRule(input, existing = {}) {
  const name = String(input.name ?? existing.name ?? "").trim().slice(0, 80);
  if (!name) throw new ApiError(400, "نام قاعده را وارد کنید.");

  const reply = String(input.reply ?? existing.reply ?? "").trim().slice(0, 2000);
  if (!reply) throw new ApiError(400, "متن پاسخ را وارد کنید.");

  const matchType = ["contains", "exact", "starts", "regex"].includes(input.match_type)
    ? input.match_type
    : existing.match_type || "contains";

  let keywords = input.keywords ?? existing.keywords ?? [];
  if (typeof keywords === "string") {
    const raw = keywords.trim();
    if (raw.startsWith("[")) {
      try {
        keywords = JSON.parse(raw);
      } catch {
        keywords = raw.split(/[,\n،]/);
      }
    } else {
      // A regular expression may legitimately contain commas, so regex rules
      // take one pattern per line instead of the comma-separated list.
      keywords = matchType === "regex" ? raw.split(/\n/) : raw.split(/[,\n،]/);
    }
  }
  if (!Array.isArray(keywords)) throw new ApiError(400, "کلیدواژه‌ها نامعتبر است.");
  keywords = keywords.map((item) => String(item).trim()).filter(Boolean).slice(0, 30);
  if (!keywords.length) throw new ApiError(400, "حداقل یک کلیدواژه لازم است.");
  if (matchType === "regex") {
    for (const pattern of keywords) {
      if (pattern.length > 200) throw new ApiError(400, "الگوی regex طولانی است (حداکثر ۲۰۰ نویسه).");
      try {
        new RegExp(pattern, "iu");
      } catch (error) {
        throw new ApiError(400, `الگوی regex نامعتبر است: ${pattern}`);
      }
    }
  }

  const priority = Math.min(
    1000,
    Math.max(0, Number(input.priority ?? existing.priority ?? 100) || 0)
  );
  const enabled =
    input.enabled === undefined ? Number(existing.enabled ?? 1) : input.enabled ? 1 : 0;

  const clock = (value, fallback) => {
    const raw = String(value ?? fallback ?? "").trim();
    if (!raw) return "";
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) {
      throw new ApiError(400, "ساعت پنجرهٔ فعال باید به شکل HH:MM باشد.");
    }
    return raw;
  };
  const windowFrom = clock(input.window_from, existing.window_from);
  const windowTo = clock(input.window_to, existing.window_to);
  if (Boolean(windowFrom) !== Boolean(windowTo)) {
    throw new ApiError(400, "برای پنجرهٔ فعال، هم ساعت شروع و هم پایان لازم است.");
  }

  return {
    name,
    reply,
    keywords: JSON.stringify(keywords),
    match_type: matchType,
    priority,
    enabled,
    window_from: windowFrom,
    window_to: windowTo,
  };
}

/* ------------------------------------------------------------------ */
/* auth                                                                */
/* ------------------------------------------------------------------ */

async function isAuthed(request, env) {
  return verifySession(env, getCookie(request, SESSION_COOKIE));
}

function isWriteAllowed(session) {
  return Boolean(session) && session.role !== "viewer";
}

async function handleLogin(request, env, url) {
  const ip = clientIp(request);
  const gate = await bumpThrottle(env, `login:${ip}`, 8, 15 * 60_000);
  if (!gate.allowed) {
    return json(
      { error: "rate_limited", message: "تلاش‌های ناموفق زیاد بود. کمی بعد دوباره تلاش کنید." },
      429,
      { "retry-after": String(Math.ceil(gate.retryAfter / 1000)) }
    );
  }

  const expected = (env.ADMIN_PASSWORD || "").trim();
  if (!expected) {
    return json(
      { error: "not_configured", message: "رمز پنل (ADMIN_PASSWORD) روی سرور تنظیم نشده است." },
      503
    );
  }

  const panelSecret = (env.PANEL_SECRET || "").trim();
  if (!panelSecret) {
    return json(
      { error: "panel_disabled", message: "مسیر پنل (PANEL_SECRET) روی سرور تنظیم نشده است." },
      503
    );
  }

  const body = await readJson(request);
  if (!body || typeof body.password !== "string" || !body.password) {
    throw new ApiError(400, "رمز عبور را وارد کنید.");
  }

  const username = String(body.username || "admin").trim().toLowerCase().slice(0, 40) || "admin";
  let sessionUser = "admin";
  let role = "admin";
  if (username === "admin") {
    if (!safeEqual(body.password, expected)) {
      await logAudit(env, "auth.failed", `user=admin ip=${ip}`, ip);
      return json({ error: "invalid_password", message: "رمز عبور اشتباه است." }, 401);
    }
  } else {
    const account = await getUser(env, username);
    if (!account || !(await verifyPassword(body.password, account.pass_hash))) {
      await logAudit(env, "auth.failed", `user=${username} ip=${ip}`, ip);
      return json({ error: "invalid_credentials", message: "نام کاربری یا رمز عبور اشتباه است." }, 401);
    }
    sessionUser = account.username;
    role = USER_ROLES.includes(account.role) ? account.role : "operator";
    await env.DB.prepare("UPDATE users SET last_login = ? WHERE id = ?")
      .bind(Date.now(), account.id)
      .run();
  }

  const settings = await getSettings(env);
  const token = await createSession(env, settings.session_epoch, { user: sessionUser, role });
  const secure = url.protocol === "https:" ? "; Secure" : "";
  await logAudit(env, "auth.login", `${sessionUser} · ${role}`, ip);
  return json(
    {
      ok: true,
      // Proven password = permission to know where the panel lives, so a
      // changed PANEL_SECRET still lands the user in the right place.
      redirect: `/p/${encodeURIComponent(panelSecret)}`,
    },
    200,
    {
      "set-cookie": `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE}${secure}`,
    }
  );
}

async function handleSession(request, env) {
  const session = await isAuthed(request, env);
  return json({
    authenticated: Boolean(session),
    user: session?.user || "",
    role: session?.role || "",
    portalPath: (env.PANEL_SECRET || "").trim() ? `/u/${encodeURIComponent(env.PANEL_SECRET.trim())}` : "",
  });
}

function customerSummary(row) {
  const plan = CUSTOMER_PLANS[row.plan] || CUSTOMER_PLANS.starter;
  const expired = Number(row.expires_at || 0) > 0 && Number(row.expires_at) < Date.now();
  return {
    id: Number(row.id),
    username: row.username,
    name: row.name || row.username,
    email: row.email || "",
    phone: row.phone || "",
    company: row.company || "",
    plan: row.plan || "starter",
    planTitle: plan.title,
    price: Number(row.price || 0),
    botLimit: Number(row.bot_limit || plan.botLimit || 1),
    status: expired ? "expired" : row.status || "active",
    expiresAt: Number(row.expires_at || 0),
    note: row.note || "",
    createdAt: Number(row.created_at || 0),
    lastLogin: Number(row.last_login || 0),
  };
}

async function handlePortalLogin(request, env, url) {
  const ip = clientIp(request);
  const gate = await bumpThrottle(env, `portal-login:${ip}`, 8, 15 * 60_000);
  if (!gate.allowed) {
    return json(
      { error: "rate_limited", message: "تلاش‌های ناموفق زیاد بود. کمی بعد دوباره تلاش کنید." },
      429,
      { "retry-after": String(Math.ceil(gate.retryAfter / 1000)) }
    );
  }
  const body = await readJson(request);
  const username = String(body?.username || "").trim().toLowerCase().slice(0, 40);
  const password = String(body?.password || "");
  if (!username || !password) throw new ApiError(400, "نام کاربری و رمز عبور را وارد کنید.");
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE username = ?")
    .bind(username)
    .first();
  if (!customer || !(await verifyPassword(password, customer.pass_hash))) {
    await logAudit(env, "portal.login_failed", `user=${username} ip=${ip}`, ip);
    return json({ error: "invalid_credentials", message: "نام کاربری یا رمز عبور اشتباه است." }, 401);
  }
  if (customer.status !== "active") {
    return json({ error: "suspended", message: "حساب شما غیرفعال است؛ با پشتیبانی تماس بگیرید." }, 403);
  }
  if (Number(customer.expires_at || 0) > 0 && Number(customer.expires_at) < Date.now()) {
    return json({ error: "expired", message: "اشتراک شما به پایان رسیده است؛ برای تمدید با پشتیبانی تماس بگیرید." }, 403);
  }
  const token = await createPortalSession(env, customer);
  const secure = url.protocol === "https:" ? "; Secure" : "";
  await env.DB.prepare("UPDATE customers SET last_login = ? WHERE id = ?")
    .bind(Date.now(), customer.id)
    .run();
  await logAudit(env, "portal.login", `${customer.username}`, ip);
  return json(
    { ok: true, customer: customerSummary(customer), redirect: `/u/${encodeURIComponent((env.PANEL_SECRET || "").trim())}` },
    200,
    {
      "set-cookie": `${PORTAL_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${PORTAL_MAX_AGE}${secure}`,
    }
  );
}

async function handlePortalSession(request, env) {
  const session = await portalAuthed(request, env);
  return json({
    authenticated: Boolean(session),
    customer: session ? customerSummary(session.customer) : null,
  });
}

/* ------------------------------------------------------------------ */
/* admin API                                                           */
/* ------------------------------------------------------------------ */

function countOf(result) {
  return Number(result?.results?.[0]?.c || 0);
}

async function adminOverview(env, origin = "") {
  const settings = await getSettings(env);
  const now = Date.now();
  const dayAgo = now - 86400_000;
  const start = new Date(now - 6 * 86400_000);
  start.setUTCHours(0, 0, 0, 0);

  const results = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS c FROM contacts"),
    env.DB.prepare("SELECT COUNT(*) AS c FROM contacts WHERE blocked = 0"),
    env.DB.prepare("SELECT COUNT(*) AS c FROM messages"),
    env.DB.prepare("SELECT COUNT(*) AS c FROM messages WHERE direction = 'in' AND created_at >= ?").bind(dayAgo),
    env.DB.prepare("SELECT COUNT(*) AS c FROM messages WHERE direction = 'auto' AND created_at >= ?").bind(dayAgo),
    env.DB.prepare("SELECT COUNT(*) AS c FROM rules WHERE enabled = 1"),
    env.DB.prepare("SELECT COALESCE(SUM(hits), 0) AS c FROM rules"),
    env.DB.prepare("SELECT id, name, hits FROM rules ORDER BY hits DESC, id ASC LIMIT 5"),
    env.DB.prepare(
      `SELECT m.id, m.text, m.direction, m.created_at, m.chat_id, c.first_name, c.username
       FROM messages m LEFT JOIN contacts c ON c.chat_id = m.chat_id AND c.bot_id = m.bot_id
       ORDER BY m.id DESC LIMIT 8`
    ),
    env.DB.prepare(
      `SELECT date(created_at / 1000, 'unixepoch') AS d, COUNT(*) AS c
       FROM messages WHERE direction = 'in' AND created_at >= ?
       GROUP BY d`
    ).bind(start.getTime()),
  ]);

  // Sites has no cron trigger, so a stale Business connection is re-checked while
  // the owner has the dashboard open. Ten minutes keeps Telegram calls rare.
  if (
    String(env.TELEGRAM_BOT_TOKEN || "").trim() &&
    now - Number(settings.business_checked_at || 0) > 10 * 60_000
  ) {
    try {
      await refreshBusinessConnections(env);
      await saveSettings(env, { business_checked_at: String(now) });
      settings.business_checked_at = String(now);
    } catch (error) {
      await logAudit(env, "business.check_failed", String(error?.message || error), "overview");
    }
  }

  const dayKeys = [];
  for (let i = 6; i >= 0; i -= 1) {
    const date = new Date(now - i * 86400_000);
    dayKeys.push(date.toISOString().slice(0, 10));
  }
  const seriesMap = new Map(
    (results[9]?.results || []).map((row) => [row.d, Number(row.c)])
  );
  const business = await env.DB.prepare(
    "SELECT * FROM business_connections WHERE is_enabled = 1 ORDER BY updated_at DESC LIMIT 1"
  ).first();
  // The newest sweep can belong to a connection that is already disabled, so it is
  // read separately instead of from the enabled row above.
  const businessCheck = await env.DB.prepare(
    "SELECT last_checked_at, check_error FROM business_connections ORDER BY last_checked_at DESC LIMIT 1"
  ).first();
  // Every bot can own Business connections, so the panel needs the newest sweep
  // per bot instead of one global row.
  const { results: businessRows } = await env.DB.prepare(
    "SELECT bot_id, user_name, username, check_error, last_checked_at FROM business_connections ORDER BY last_checked_at DESC"
  ).all();
  const latestByBot = new Map();
  for (const row of businessRows || []) {
    const key = String(row.bot_id || "main");
    if (!latestByBot.has(key)) latestByBot.set(key, row);
  }
  const businessIssues = [...latestByBot.entries()]
    .filter(([, row]) => row.check_error)
    .map(([botId, row]) => ({
      botId,
      account: row.user_name || row.username || "",
      error: row.check_error,
      checkedAt: Number(row.last_checked_at || 0),
    }));
  const botHealth = await collectBotHealth(env);
  const extraBotNames = new Map(
    botHealth.map((bot) => [bot.id, bot.username ? `@${bot.username}` : bot.label || bot.id])
  );
  for (const issue of businessIssues) {
    issue.botName =
      issue.botId === "main"
        ? settings.bot_username
          ? `@${settings.bot_username}`
          : "ربات اصلی"
        : extraBotNames.get(issue.botId) || issue.botId;
  }
  const tokenConfigured = Boolean(String(env.TELEGRAM_BOT_TOKEN || "").trim());
  const hook = tokenConfigured
    ? await webhookHealth(env, env.TELEGRAM_BOT_TOKEN, settings.webhook_secret)
    : {
        checked: false,
        configured: false,
        tokenInvalid: false,
        stale: false,
        issue: "missing_token",
        urlMatches: false,
        url: "",
        lastError: "",
        error: "",
        pending: 0,
      };
  const webhookConfigured = hook.configured;
  const webhookSimulated = !tokenConfigured && Boolean(settings.webhook_secret);
  // Telegram never reports whether a webhook was registered with secret_token, so
  // stale registrations are caught by webhookHealth(). A rejected token is a
  // separate failure: no webhook can receive updates until the token is replaced.
  const webhookUrlMatches = hook.urlMatches;
  const webhookLastError = hook.lastError;
  const webhookStale = tokenConfigured && hook.stale;
  const webhookIssue = !tokenConfigured
    ? "missing_token"
    : hook.tokenInvalid
      ? "invalid_token"
      : hook.error
        ? "check_failed"
        : hook.issue;
  const tokenInvalid = hook.tokenInvalid;
  const primary = primaryOrigin(env);
  const primaryDeployment = isPrimaryDeployment(env, origin);
  const customerStats = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
       SUM(CASE WHEN status = 'active' AND (expires_at = 0 OR expires_at > ?) THEN 1 ELSE 0 END) AS active,
       SUM(CASE WHEN status = 'active' AND expires_at > ? AND expires_at <= ? THEN 1 ELSE 0 END) AS expiring,
       SUM(CASE WHEN status = 'active' AND (expires_at = 0 OR expires_at > ?) THEN price ELSE 0 END) AS mrr,
       SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS new30
     FROM customers`
  )
    .bind(now, now, now + 7 * 86400_000, now, now - 30 * 86400_000)
    .first();

  return {
    stats: {
      contacts: countOf(results[0]),
      activeContacts: countOf(results[1]),
      messages: countOf(results[2]),
      incoming24h: countOf(results[3]),
      auto24h: countOf(results[4]),
      activeRules: countOf(results[5]),
      ruleHits: countOf(results[6]),
    },
    topRules: results[7]?.results || [],
    recent: results[8]?.results || [],
    customers: {
      total: Number(customerStats?.total || 0),
      active: Number(customerStats?.active || 0),
      expiring: Number(customerStats?.expiring || 0),
      mrr: Number(customerStats?.mrr || 0),
      new30: Number(customerStats?.new30 || 0),
    },
    series: dayKeys.map((date) => ({ date, count: seriesMap.get(date) || 0 })),
    status: {
      tokenConfigured,
      botUsername: settings.bot_username || "",
      demoMode: String(env.DEMO_MODE || "").trim() === "1",
      webhookConfigured: primaryDeployment ? webhookConfigured : false,
      webhookChecked: primaryDeployment ? hook.checked : false,
      webhookError: primaryDeployment ? hook.error : "",
      webhookSimulated,
      webhookPending: primaryDeployment ? hook.pending : 0,
      webhookLastError: primaryDeployment ? webhookLastError : "",
      webhookUrlMatches,
      webhookStale: primaryDeployment ? webhookStale : false,
      webhookIssue: primaryDeployment ? webhookIssue : "remote_primary",
      tokenInvalid: primaryDeployment ? tokenInvalid : false,
      isPrimaryDeployment: primaryDeployment,
      primaryOrigin: primary,
      webhookRemote: !primaryDeployment,
      portalPath: (env.PANEL_SECRET || "").trim() ? `/u/${encodeURIComponent(env.PANEL_SECRET.trim())}` : "",
      botIssues: botHealth
        .filter((bot) => bot.webhookStale || bot.tokenInvalid || bot.status === "error")
        .map((bot) => ({
          id: bot.id,
          label: bot.label,
          username: bot.username,
          status: bot.status,
          webhookStale: bot.webhookStale,
          tokenInvalid: Boolean(bot.tokenInvalid),
          webhookIssue: bot.webhookIssue,
          webhookError: bot.webhookError,
          webhookLastError: bot.webhookLastError,
          webhookPending: bot.webhookPending,
          lastError: bot.lastError,
        })),
      botCount: botHealth.length,
      botOnline: botHealth.filter((bot) => bot.status === "online" && !bot.webhookStale).length,
      businessIssues,
      businessLastCheckedAt:
        Number(businessCheck?.last_checked_at || 0) || Number(settings.business_checked_at || 0),
      businessCheckError: businessCheck?.check_error || "",
      businessConnected: tokenConfigured && Boolean(business && Number(business.is_enabled) === 1),
      businessAccount: business?.user_name || "",
      businessUsername: business?.username || "",
      businessCanReply: Boolean(business && Number(business.can_reply) === 1),
      secretary: settings.secretary_enabled === "1",
      awayUntil: Number(settings.away_until || 0),
      withinHours: isWithinWorkHours(settings.work_hours, settings.timezone, now),
      timezone: settings.timezone,
    },
  };
}

async function adminSettings(env) {
  const settings = await getSettings(env);
  const { webhook_secret, session_epoch, ...safe } = settings;
  return {
    settings: {
      ...safe,
      webhookConfigured: !!webhook_secret,
      webhookSecretMasked: webhook_secret ? `${webhook_secret.slice(0, 4)}…${webhook_secret.slice(-4)}` : "",
    },
  };
}

async function adminSaveSettings(request, env) {
  const body = await readJson(request);
  const patch = sanitizeSettings(body?.settings ?? body);
  const settings = await saveSettings(env, patch);
  await logAudit(env, "settings.update", Object.keys(patch).join(", "), clientIp(request));
  const { webhook_secret, session_epoch, ...safe } = settings;
  return { ok: true, settings: { ...safe, webhookConfigured: !!webhook_secret } };
}

async function adminRules(env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM rules WHERE bot_id = 'main' ORDER BY priority ASC, id ASC"
  ).all();
  return { rules: results || [] };
}

async function adminCreateRule(request, env) {
  const body = await readJson(request);
  const rule = sanitizeRule(body || {});
  const result = await env.DB.prepare(
    `INSERT INTO rules(name, keywords, match_type, reply, enabled, priority, window_from, window_to, hits, bot_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'main', ?)`
  )
    .bind(
      rule.name,
      rule.keywords,
      rule.match_type,
      rule.reply,
      rule.enabled,
      rule.priority,
      rule.window_from,
      rule.window_to,
      Date.now()
    )
    .run();
  await logAudit(env, "rule.create", rule.name, clientIp(request));
  return { ok: true, id: result.meta?.last_row_id };
}

async function adminUpdateRule(request, env, id) {
  const existing = await env.DB.prepare("SELECT * FROM rules WHERE id = ? AND bot_id = 'main'").bind(id).first();
  if (!existing) throw new ApiError(404, "قاعده پیدا نشد.");
  const body = await readJson(request);
  const rule = sanitizeRule(body || {}, existing);
  await env.DB.prepare(
    `UPDATE rules SET name = ?, keywords = ?, match_type = ?, reply = ?, enabled = ?, priority = ?,
       window_from = ?, window_to = ?
     WHERE id = ?`
  )
    .bind(
      rule.name,
      rule.keywords,
      rule.match_type,
      rule.reply,
      rule.enabled,
      rule.priority,
      rule.window_from,
      rule.window_to,
      id
    )
    .run();
  await logAudit(env, "rule.update", rule.name, clientIp(request));
  return { ok: true };
}

async function adminDeleteRule(request, env, id) {
  const existing = await env.DB.prepare("SELECT name FROM rules WHERE id = ? AND bot_id = 'main'").bind(id).first();
  await env.DB.prepare("DELETE FROM rules WHERE id = ? AND bot_id = 'main'").bind(id).run();
  await logAudit(env, "rule.delete", existing?.name || `#${id}`, clientIp(request));
  return { ok: true };
}

async function adminConversations(env, url) {
  const search = (url.searchParams.get("q") || "").trim().slice(0, 60);
  const pattern = `%${search.replace(/[%_]/g, "")}%`;
  const { results } = await env.DB.prepare(
    `SELECT c.*,
       (SELECT text FROM messages m WHERE m.chat_id = c.chat_id ORDER BY m.id DESC LIMIT 1) AS last_text,
       (SELECT direction FROM messages m WHERE m.chat_id = c.chat_id ORDER BY m.id DESC LIMIT 1) AS last_direction,
       (SELECT created_at FROM messages m WHERE m.chat_id = c.chat_id ORDER BY m.id DESC LIMIT 1) AS last_at
     FROM contacts c
     WHERE (? = '%%' OR c.first_name LIKE ? OR c.last_name LIKE ? OR c.username LIKE ? OR CAST(c.chat_id AS TEXT) LIKE ?)
     ORDER BY c.last_seen DESC
     LIMIT 200`
  )
    .bind(pattern, pattern, pattern, pattern, pattern)
    .all();

  const conversations = (results || []).map((row) => ({
    chatId: row.chat_id,
    username: row.username,
    name: [row.first_name, row.last_name].filter(Boolean).join(" ") || `کاربر ${row.chat_id}`,
    msgCount: row.msg_count,
    unread: row.unread,
    blocked: !!row.blocked,
    lastText: row.last_text || "",
    lastDirection: row.last_direction || "",
    lastAt: row.last_at || row.last_seen,
    business: Boolean(row.business_connection_id),
  }));

  return { conversations, unreadTotal: conversations.reduce((sum, item) => sum + Number(item.unread || 0), 0) };
}

async function adminMessages(env, chatId) {
  const contact = await env.DB.prepare("SELECT * FROM contacts WHERE chat_id = ?")
    .bind(chatId)
    .first();
  if (!contact) throw new ApiError(404, "مخاطب پیدا نشد.");
  const { results } = await env.DB.prepare(
    "SELECT id, direction, text, status, rule_id, created_at FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT 300"
  )
    .bind(chatId)
    .all();
  await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ?").bind(chatId).run();
  return {
    contact: {
      chatId: contact.chat_id,
      name: [contact.first_name, contact.last_name].filter(Boolean).join(" ") || `کاربر ${chatId}`,
      username: contact.username,
      blocked: !!contact.blocked,
      business: Boolean(contact.business_connection_id),
      firstSeen: contact.first_seen,
      lastSeen: contact.last_seen,
      msgCount: contact.msg_count,
    },
    messages: (results || []).reverse(),
  };
}

async function adminReply(request, env, chatId) {
  const body = await readJson(request);
  const text = String(body?.text || "").trim().slice(0, 4000);
  if (!text) throw new ApiError(400, "متن پاسخ خالی است.");
  const contact = await env.DB.prepare(
    "SELECT chat_id, business_connection_id FROM contacts WHERE chat_id = ?"
  )
    .bind(chatId)
    .first();
  if (!contact) throw new ApiError(404, "مخاطب پیدا نشد.");
  const businessConnectionId = contact.business_connection_id || null;
  if (businessConnectionId) {
    const connection = await getBusinessConnectionRow(env, businessConnectionId);
    if (!canReplyBusiness(connection)) {
      throw new ApiError(
        409,
        "اتصال Business این مخاطب غیرفعال است یا اجازه پاسخ‌دادن ندارد. در تلگرام اتصال و مجوز پاسخ را بررسی کنید."
      );
    }
  }
  // Reply from the bot that actually owns this conversation.
  const lastIn = await env.DB.prepare(
    "SELECT bot_id FROM messages WHERE chat_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1"
  )
    .bind(chatId)
    .first();
  const botId = String(lastIn?.bot_id || "main");
  const botRow =
    botId === "main"
      ? null
      : await env.DB.prepare("SELECT token_enc FROM bots WHERE id = ?").bind(botId).first();
  const token = botRow ? await openToken(env, botRow.token_enc) : null;
  const result = await sendAndStore(env, chatId, text, "out", null, {
    businessConnectionId,
    botId,
    token,
  });
  await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ?").bind(chatId).run();
  await logAudit(env, "message.reply", `chat=${chatId}`, clientIp(request));
  if (!result.ok) {
    throw new ApiError(502, `ارسال نشد: ${String(result.description || result.status).slice(0, 200)}`);
  }
  return { ok: true, status: result.status, simulated: !!result.simulated };
}

async function adminBlock(request, env, chatId) {
  const body = await readJson(request);
  const blocked = body?.blocked ? 1 : 0;
  await env.DB.prepare("UPDATE contacts SET blocked = ? WHERE chat_id = ?").bind(blocked, chatId).run();
  await logAudit(env, blocked ? "contact.block" : "contact.unblock", `chat=${chatId}`, clientIp(request));
  return { ok: true, blocked: !!blocked };
}

function parseTags(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(/[,\n،]/);
  const cleaned = list
    .map((tag) => String(tag).trim().replace(/^#/, "").replace(/[,\n]/g, "").slice(0, 24))
    .filter(Boolean);
  return [...new Set(cleaned)].slice(0, 8);
}

function tagsOf(value) {
  return String(value || "")
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

async function adminContacts(env, url) {
  const tag = String(url?.searchParams.get("tag") || "").trim().slice(0, 24);
  const statement = tag
    ? env.DB.prepare(
        "SELECT * FROM contacts WHERE (',' || tags || ',') LIKE ? ORDER BY last_seen DESC LIMIT 500"
      ).bind(`%,${tag},%`)
    : env.DB.prepare("SELECT * FROM contacts ORDER BY last_seen DESC LIMIT 500");
  const { results } = await statement.all();
  const allTags = new Set();
  const contacts = (results || []).map((row) => {
    const tags = tagsOf(row.tags);
    tags.forEach((item) => allTags.add(item));
    return {
      chatId: row.chat_id,
      username: row.username,
      name: [row.first_name, row.last_name].filter(Boolean).join(" ") || `کاربر ${row.chat_id}`,
      msgCount: row.msg_count,
      unread: row.unread,
      blocked: !!row.blocked,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      tags,
      note: row.note || "",
    };
  });
  return { contacts, tags: [...allTags].sort() };
}

async function adminContactMeta(request, env, chatId) {
  const body = await readJson(request);
  const existing = await env.DB.prepare("SELECT tags FROM contacts WHERE chat_id = ?")
    .bind(chatId)
    .first();
  if (!existing) throw new ApiError(404, "مخاطب پیدا نشد.");
  const tags = parseTags(body?.tags);
  const note = String(body?.note ?? "").trim().slice(0, 500);
  await env.DB.prepare("UPDATE contacts SET tags = ?, note = ? WHERE chat_id = ?")
    .bind(tags.join(","), note, chatId)
    .run();
  await logAudit(env, "contact.meta", `chat=${chatId} tags=${tags.join("|")}`, clientIp(request));
  return { ok: true, tags, note };
}

async function runBroadcast(env, { text, tag = "" }) {
  const cleanTag = String(tag || "").trim().slice(0, 24);
  const statement = cleanTag
    ? env.DB.prepare(
        `SELECT chat_id, business_connection_id, bot_id FROM contacts
         WHERE blocked = 0 AND msg_count > 0 AND (',' || tags || ',') LIKE ?
         ORDER BY last_seen DESC LIMIT 100`
      ).bind(`%,${cleanTag},%`)
    : env.DB.prepare(
        `SELECT chat_id, business_connection_id, bot_id FROM contacts
         WHERE blocked = 0 AND msg_count > 0 ORDER BY last_seen DESC LIMIT 100`
      );
  const { results } = await statement.all();
  const contacts = results || [];
  if (!contacts.length) {
    throw new ApiError(
      400,
      cleanTag
        ? `مخاطب فعالی با برچسب «${cleanTag}» پیدا نشد.`
        : "مخاطب فعالی برای ارسال پیدا نشد."
    );
  }
  const connections = new Map();
  const tokens = new Map();
  const connectionFor = async (id) => {
    if (!connections.has(id)) connections.set(id, await getBusinessConnectionRow(env, id));
    return connections.get(id);
  };
  const tokenFor = async (botId) => {
    const key = String(botId || "main");
    if (!tokens.has(key)) tokens.set(key, await botToken(env, key));
    return tokens.get(key);
  };
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const contact of contacts) {
    const businessConnectionId = contact.business_connection_id || null;
    if (businessConnectionId) {
      const connection = await connectionFor(businessConnectionId);
      if (!canReplyBusiness(connection)) {
        skipped += 1;
        continue;
      }
    }
    const botId = String(contact.bot_id || "main");
    const result = await sendAndStore(env, contact.chat_id, text, "out", null, {
      businessConnectionId,
      botId,
      token: botId === "main" ? null : await tokenFor(botId),
    });
    if (result.ok) sent += 1;
    else failed += 1;
  }
  return { total: contacts.length, sent, failed, skipped, tag: cleanTag };
}

async function adminBroadcast(request, env) {
  const body = await readJson(request);
  if (body?.confirm !== true) throw new ApiError(400, "ارسال گروهی نیاز به تأیید دارد.");
  const text = String(body?.text || "").trim().slice(0, 4000);
  if (!text) throw new ApiError(400, "متن پیام خالی است.");
  const tag = parseTags(body?.tag).join(",");
  const dueAt = Number(body?.dueAt || 0);

  if (dueAt > Date.now() + 60_000) {
    const now = Date.now();
    const result = await env.DB.prepare(
      `INSERT INTO broadcasts(text, tag, due_at, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`
    )
      .bind(text, tag, dueAt, now, now)
      .run();
    await logAudit(
      env,
      "broadcast.schedule",
      `id=${result.meta?.last_row_id || ""} due=${new Date(dueAt).toISOString()} tag=${tag}`,
      clientIp(request)
    );
    return { ok: true, scheduled: true, id: result.meta?.last_row_id, dueAt };
  }

  const outcome = await runBroadcast(env, { text, tag });
  await logAudit(
    env,
    "broadcast",
    `sent=${outcome.sent} failed=${outcome.failed} skipped=${outcome.skipped} tag=${tag}`,
    clientIp(request)
  );
  return { ok: true, scheduled: false, ...outcome };
}

async function adminBroadcasts(env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM broadcasts ORDER BY id DESC LIMIT 40"
  ).all();
  return { broadcasts: results || [] };
}

async function adminCancelBroadcast(request, env, id) {
  const row = await env.DB.prepare("SELECT * FROM broadcasts WHERE id = ?").bind(id).first();
  if (!row) throw new ApiError(404, "ارسال زمان‌بندی‌شده پیدا نشد.");
  if (row.status !== "pending") throw new ApiError(409, "این ارسال دیگر در انتظار نیست.");
  await env.DB.prepare("UPDATE broadcasts SET status = 'canceled', updated_at = ? WHERE id = ?")
    .bind(Date.now(), id)
    .run();
  await logAudit(env, "broadcast.cancel", `id=${id}`, clientIp(request));
  return { ok: true };
}

const BROADCAST_STALE_MS = 10 * 60_000;
const BROADCAST_MAX_ATTEMPTS = 2;

/* A Worker can die mid-send (deploy, eviction, crash), leaving the row claimed
   as 'sending' forever. Anything claimed that long ago is either retried once
   or, after its second claim, closed as failed so the queue cannot stall. */
async function recoverStaleBroadcasts(env) {
  const now = Date.now();
  const cutoff = now - BROADCAST_STALE_MS;
  const { results } = await env.DB.prepare(
    "SELECT id, attempts FROM broadcasts WHERE status = 'sending' AND updated_at <= ? LIMIT 10"
  )
    .bind(cutoff)
    .all();
  for (const job of results || []) {
    if (Number(job.attempts || 0) >= BROADCAST_MAX_ATTEMPTS) {
      const closed = await env.DB.prepare(
        "UPDATE broadcasts SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'sending' AND updated_at <= ?"
      )
        .bind(now, job.id, cutoff)
        .run();
      if (closed.meta?.changes) {
        await logAudit(env, "broadcast.failed", `id=${job.id} stale after ${job.attempts} attempts`, "cron");
      }
      continue;
    }
    const retried = await env.DB.prepare(
      "UPDATE broadcasts SET status = 'pending', due_at = ?, updated_at = ? WHERE id = ? AND status = 'sending' AND updated_at <= ?"
    )
      .bind(now, now, job.id, cutoff)
      .run();
    if (retried.meta?.changes) {
      await logAudit(env, "broadcast.retry", `id=${job.id} attempt=${Number(job.attempts || 0) + 1}`, "cron");
    }
  }
}

async function processPendingBroadcasts(env) {
  await recoverStaleBroadcasts(env);
  const now = Date.now();
  const { results } = await env.DB.prepare(
    "SELECT * FROM broadcasts WHERE status = 'pending' AND due_at <= ? ORDER BY due_at ASC LIMIT 5"
  )
    .bind(now)
    .all();
  for (const job of results || []) {
    // Claim the row first so a second cron run never sends it twice.
    const claim = await env.DB.prepare(
      "UPDATE broadcasts SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'"
    )
      .bind(now, job.id)
      .run();
    if (!claim.meta?.changes) continue;
    try {
      const outcome = await runBroadcast(env, { text: job.text, tag: job.tag });
      await env.DB.prepare(
        "UPDATE broadcasts SET status = 'sent', sent = ?, failed = ?, skipped = ?, updated_at = ? WHERE id = ?"
      )
        .bind(outcome.sent, outcome.failed, outcome.skipped, Date.now(), job.id)
        .run();
      await logAudit(
        env,
        "broadcast.sent",
        `id=${job.id} sent=${outcome.sent} failed=${outcome.failed} skipped=${outcome.skipped}`,
        "cron"
      );
    } catch (error) {
      await env.DB.prepare(
        "UPDATE broadcasts SET status = 'failed', updated_at = ? WHERE id = ?"
      )
        .bind(Date.now(), job.id)
        .run();
      await logAudit(env, "broadcast.failed", `id=${job.id} ${error?.message || error}`, "cron");
    }
  }
}

const BROADCAST_SWEEP_MS = 20_000;

/* Cloudflare Workers get a cron trigger, but Freebuff Sites has none, so the
   panel doubles as the clock: the first panel request after a due time sweeps
   the queue. The timestamp keeps ordinary polling from scanning every time,
   and the per-row claim in processPendingBroadcasts still prevents doubles. */
async function processDueBroadcastsLazily(env) {
  const row = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'broadcast_checked_at'"
  ).first();
  const now = Date.now();
  if (now - Number(row?.value || 0) < BROADCAST_SWEEP_MS) return;
  await saveSettings(env, { broadcast_checked_at: String(now) });
  await processPendingBroadcasts(env);
}

async function adminTemplates(env) {
  const { results } = await env.DB.prepare(
    "SELECT id, title, body, uses, created_at FROM templates ORDER BY uses DESC, id ASC LIMIT 100"
  ).all();
  return { templates: results || [] };
}

function sanitizeTemplate(input, existing = {}) {
  const title = String(input.title ?? existing.title ?? "").trim().slice(0, 60);
  const body = String(input.body ?? existing.body ?? "").trim().slice(0, 2000);
  if (!title) throw new ApiError(400, "عنوان قالب را وارد کنید.");
  if (!body) throw new ApiError(400, "متن قالب را وارد کنید.");
  return { title, body };
}

async function adminCreateTemplate(request, env) {
  const template = sanitizeTemplate((await readJson(request)) || {});
  const result = await env.DB.prepare(
    "INSERT INTO templates(title, body, uses, created_at) VALUES (?, ?, 0, ?)"
  )
    .bind(template.title, template.body, Date.now())
    .run();
  await logAudit(env, "template.create", template.title, clientIp(request));
  return { ok: true, id: result.meta?.last_row_id };
}

async function adminUpdateTemplate(request, env, id) {
  const existing = await env.DB.prepare("SELECT * FROM templates WHERE id = ?").bind(id).first();
  if (!existing) throw new ApiError(404, "قالب پیدا نشد.");
  const template = sanitizeTemplate((await readJson(request)) || {}, existing);
  await env.DB.prepare("UPDATE templates SET title = ?, body = ? WHERE id = ?")
    .bind(template.title, template.body, id)
    .run();
  await logAudit(env, "template.update", template.title, clientIp(request));
  return { ok: true };
}

async function adminDeleteTemplate(request, env, id) {
  const existing = await env.DB.prepare("SELECT title FROM templates WHERE id = ?").bind(id).first();
  await env.DB.prepare("DELETE FROM templates WHERE id = ?").bind(id).run();
  await logAudit(env, "template.delete", existing?.title || `#${id}`, clientIp(request));
  return { ok: true };
}

async function adminUsers(env) {
  const { results } = await env.DB.prepare(
    "SELECT id, username, name, role, created_at, last_login FROM users ORDER BY id ASC"
  ).all();
  return { users: results || [], roles: USER_ROLES };
}

async function adminSaveUser(request, env) {
  const body = await readJson(request);
  const username = String(body?.username || "")
    .trim()
    .toLowerCase()
    .slice(0, 40);
  if (!/^[a-z0-9_.-]{2,40}$/.test(username)) {
    throw new ApiError(400, "نام کاربری باید انگلیسی/عدد و حداقل ۲ نویسه باشد.");
  }
  if (username === "admin") {
    throw new ApiError(400, "حساب admin به رمز محیط وصل است و از اینجا تغییر نمی‌کند.");
  }
  const name = String(body?.name || "").trim().slice(0, 60);
  const role = USER_ROLES.includes(body?.role) ? body.role : "operator";
  const password = String(body?.password || "");
  const existing = await getUser(env, username);

  if (existing) {
    const updates = [name || existing.name, role, existing.id];
    let sql = "UPDATE users SET name = ?, role = ? WHERE id = ?";
    if (password) {
      if (password.length < 6) throw new ApiError(400, "رمز جدید باید حداقل ۶ نویسه باشد.");
      sql = "UPDATE users SET name = ?, role = ?, pass_hash = ? WHERE id = ?";
      updates.splice(2, 0, await hashPassword(password));
    }
    await env.DB.prepare(sql).bind(...updates).run();
    await logAudit(env, "user.update", `${username} · ${role}`, clientIp(request));
    return { ok: true, created: false };
  }

  if (password.length < 6) throw new ApiError(400, "رمز عبور باید حداقل ۶ نویسه باشد.");
  await env.DB.prepare(
    "INSERT INTO users(username, name, role, pass_hash, created_at, last_login) VALUES (?, ?, ?, ?, ?, 0)"
  )
    .bind(username, name || username, role, await hashPassword(password), Date.now())
    .run();
  await logAudit(env, "user.create", `${username} · ${role}`, clientIp(request));
  return { ok: true, created: true };
}

async function adminDeleteUser(request, env, username, session) {
  const clean = String(username || "").trim().toLowerCase();
  if (clean === "admin" || clean === session?.user) {
    throw new ApiError(400, "حساب خودتان یا حساب اصلی admin قابل حذف نیست.");
  }
  const row = await getUser(env, clean);
  if (!row) throw new ApiError(404, "کاربر پیدا نشد.");
  await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(row.id).run();
  await logAudit(env, "user.delete", clean, clientIp(request));
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* customer accounts + portal                                          */
/* ------------------------------------------------------------------ */

function parseExpiry(value) {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value === "number") return Math.max(0, Math.min(4102444800000, value));
  const raw = String(value).trim();
  if (!raw) return 0;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? Date.parse(`${raw}T23:59:59.999Z`)
    : Date.parse(raw);
  if (!Number.isFinite(parsed)) throw new ApiError(400, "تاریخ انقضا معتبر نیست.");
  return Math.max(0, Math.min(4102444800000, parsed));
}

function sanitizeCustomer(input, existing = null) {
  const username = String(input.username ?? existing?.username ?? "")
    .trim()
    .toLowerCase()
    .slice(0, 40);
  if (!/^[a-z0-9_.-]{2,40}$/.test(username)) {
    throw new ApiError(400, "نام کاربری مشتری باید انگلیسی/عدد و حداقل ۲ نویسه باشد.");
  }
  const plan = Object.hasOwn(CUSTOMER_PLANS, input.plan) ? input.plan : existing?.plan || "starter";
  const planInfo = CUSTOMER_PLANS[plan];
  const status = CUSTOMER_STATUSES.includes(input.status)
    ? input.status
    : existing?.status || "active";
  const price = Math.max(0, Math.min(100_000_000, Number(input.price ?? existing?.price ?? planInfo.price) || 0));
  const botLimit = Math.max(
    1,
    Math.min(20, Number(input.bot_limit ?? existing?.bot_limit ?? planInfo.botLimit) || planInfo.botLimit)
  );
  return {
    username,
    name: String(input.name ?? existing?.name ?? "").trim().slice(0, 60),
    email: String(input.email ?? existing?.email ?? "").trim().slice(0, 120),
    phone: String(input.phone ?? existing?.phone ?? "").trim().slice(0, 40),
    company: String(input.company ?? existing?.company ?? "").trim().slice(0, 80),
    plan,
    status,
    price,
    bot_limit: botLimit,
    expires_at: input.expires_at === undefined ? Number(existing?.expires_at || 0) : parseExpiry(input.expires_at),
    note: String(input.note ?? existing?.note ?? "").trim().slice(0, 500),
  };
}

async function adminCustomers(env) {
  const { results } = await env.DB.prepare(
    `SELECT c.*,
       (SELECT COUNT(*) FROM bots b WHERE b.customer_id = c.id) AS bot_count,
       (SELECT COUNT(*) FROM contacts ct WHERE ct.bot_id IN (SELECT id FROM bots b WHERE b.customer_id = c.id)) AS contact_count,
       (SELECT COUNT(*) FROM messages m WHERE m.bot_id IN (SELECT id FROM bots b WHERE b.customer_id = c.id)) AS message_count
     FROM customers c ORDER BY c.created_at DESC LIMIT 200`
  ).all();
  return {
    customers: (results || []).map((row) => ({
      ...customerSummary(row),
      botCount: Number(row.bot_count || 0),
      contactCount: Number(row.contact_count || 0),
      messageCount: Number(row.message_count || 0),
    })),
    plans: CUSTOMER_PLANS,
    statuses: CUSTOMER_STATUSES,
  };
}

async function adminSaveCustomer(request, env) {
  const body = (await readJson(request)) || {};
  const id = Number(body.id || 0);
  const existing = id
    ? await env.DB.prepare("SELECT * FROM customers WHERE id = ?").bind(id).first()
    : null;
  if (id && !existing) throw new ApiError(404, "مشتری پیدا نشد.");
  const customer = sanitizeCustomer(body, existing);
  const password = String(body.password || "");
  if (!existing && password.length < 6) {
    throw new ApiError(400, "برای مشتری جدید رمز عبور حداقل ۶ نویسه لازم است.");
  }
  if (password && password.length < 6) throw new ApiError(400, "رمز جدید باید حداقل ۶ نویسه باشد.");
  const now = Date.now();
  if (existing) {
    const rotate = Boolean(password) || customer.status !== existing.status;
    const hash = password ? await hashPassword(password) : existing.pass_hash;
    await env.DB.prepare(
      `UPDATE customers SET username = ?, name = ?, email = ?, phone = ?, company = ?, plan = ?,
         status = ?, price = ?, bot_limit = ?, expires_at = ?, note = ?, pass_hash = ?,
         session_epoch = session_epoch + ? WHERE id = ?`
    )
      .bind(
        customer.username,
        customer.name,
        customer.email,
        customer.phone,
        customer.company,
        customer.plan,
        customer.status,
        customer.price,
        customer.bot_limit,
        customer.expires_at,
        customer.note,
        hash,
        rotate ? 1 : 0,
        existing.id
      )
      .run();
    await logAudit(env, "customer.update", `${customer.username} · ${customer.plan}`, clientIp(request));
    return { ok: true, created: false, id: existing.id };
  }
  const result = await env.DB.prepare(
    `INSERT INTO customers(username, name, email, phone, company, pass_hash, plan, status,
       price, bot_limit, expires_at, session_epoch, note, created_at, last_login)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0)`
  )
    .bind(
      customer.username,
      customer.name || customer.username,
      customer.email,
      customer.phone,
      customer.company,
      await hashPassword(password),
      customer.plan,
      customer.status,
      customer.price,
      customer.bot_limit,
      customer.expires_at,
      customer.note,
      now
    )
    .run();
  await logAudit(env, "customer.create", `${customer.username} · ${customer.plan}`, clientIp(request));
  return { ok: true, created: true, id: result.meta?.last_row_id };
}

async function adminDeleteCustomer(request, env, id) {
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?").bind(id).first();
  if (!customer) throw new ApiError(404, "مشتری پیدا نشد.");
  const { results: bots } = await env.DB.prepare("SELECT * FROM bots WHERE customer_id = ?")
    .bind(id)
    .all();
  const botIds = (bots || []).map((bot) => bot.id);
  if (botIds.length) {
    const holes = botIds.map(() => "?").join(", ");
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM contacts WHERE bot_id IN (${holes})`).bind(...botIds),
      env.DB.prepare(`DELETE FROM messages WHERE bot_id IN (${holes})`).bind(...botIds),
      env.DB.prepare(`DELETE FROM business_connections WHERE bot_id IN (${holes})`).bind(...botIds),
    ]);
  }
  for (const bot of bots || []) await removeBotRow(env, bot);
  await env.DB.prepare("DELETE FROM customers WHERE id = ?").bind(id).run();
  await logAudit(env, "customer.delete", `${customer.username}`, clientIp(request));
  return { ok: true };
}

async function customerBotHealth(env, customerId, origin = "") {
  const { results } = await env.DB.prepare(
    "SELECT * FROM bots WHERE customer_id = ? ORDER BY created_at DESC"
  )
    .bind(customerId)
    .all();
  const bots = [];
  for (const row of results || []) {
    const token = await openToken(env, row.token_enc);
    const health = token
      ? await webhookHealth(env, token, row.hook_secret)
      : {
          checked: false,
          configured: false,
          tokenInvalid: false,
          stale: false,
          issue: "token_unreadable",
          error: "",
          lastError: "توکن این ربات قابل خواندن نیست.",
          pending: 0,
        };
    bots.push({
      id: row.id,
      label: row.label || "",
      username: row.username || "",
      status: row.status || "offline",
      createdAt: Number(row.created_at || 0),
      updatedAt: Number(row.updated_at || 0),
      webhookConfigured: isPrimaryDeployment(env, origin) && Boolean(health.configured && health.checked),
      webhookRemote: !isPrimaryDeployment(env, origin),
      isPrimaryDeployment: isPrimaryDeployment(env, origin),
      primaryOrigin: primaryOrigin(env),
      webhookChecked: health.checked,
      webhookStale: health.stale,
      webhookIssue: health.issue,
      tokenInvalid: Boolean(health.tokenInvalid),
      webhookError: health.error || "",
      webhookLastError: health.lastError || "",
      webhookPending: health.pending,
    });
  }
  return bots;
}

async function portalOverview(env, session, origin = "") {
  const customer = session.customer;
  const bots = await customerBotHealth(env, customer.id, origin);
  const scope = "(SELECT id FROM bots WHERE customer_id = ?)";
  const now = Date.now();
  const results = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS c FROM contacts WHERE bot_id IN ${scope}`).bind(customer.id),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM contacts WHERE bot_id IN ${scope} AND unread > 0`).bind(customer.id),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM messages WHERE bot_id IN ${scope}`).bind(customer.id),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM messages WHERE bot_id IN ${scope} AND direction = 'in' AND created_at >= ?`)
      .bind(customer.id, now - 86400_000),
    env.DB.prepare(
      `SELECT m.id, m.text, m.direction, m.created_at, m.chat_id, c.first_name, c.username
       FROM messages m LEFT JOIN contacts c ON c.chat_id = m.chat_id AND c.bot_id = m.bot_id
       WHERE m.bot_id IN ${scope} ORDER BY m.id DESC LIMIT 8`
    ).bind(customer.id),
  ]);
  return {
    customer: customerSummary(customer),
    stats: {
      contacts: countOf(results[0]),
      unread: countOf(results[1]),
      messages: countOf(results[2]),
      incoming24h: countOf(results[3]),
      bots: bots.length,
      online: bots.filter((bot) => bot.status === "online" && !bot.tokenInvalid).length,
    },
    recent: results[4]?.results || [],
    bots,
  };
}

async function portalBotAdd(request, env, session) {
  const customer = session.customer;
  assertPrimary(env, new URL(request.url).origin);
  if (Number(customer.expires_at || 0) > 0 && Number(customer.expires_at) < Date.now()) {
    throw new ApiError(403, "اشتراک شما به پایان رسیده است؛ برای تمدید با پشتیبانی تماس بگیرید.");
  }
  const count = await env.DB.prepare("SELECT COUNT(*) AS c FROM bots WHERE customer_id = ?")
    .bind(customer.id)
    .first();
  if (Number(count?.c || 0) >= Number(customer.bot_limit || 1)) {
    throw new ApiError(409, "سقف ربات‌های پلن شما پر شده است؛ برای ارتقا با پشتیبانی تماس بگیرید.");
  }
  const body = await readJson(request);
  const origin = new URL(request.url).origin;
  const created = await provisionBot(env, {
    token: body?.token,
    label: body?.label,
    origin,
    customerId: customer.id,
  });
  await logAudit(env, "portal.bot_add", `${customer.username} · ${created.id}`, clientIp(request));
  return { ok: true, ...created, bots: await customerBotHealth(env, customer.id, new URL(request.url).origin) };
}

async function portalBotAction(request, env, session, id, action) {
  assertPrimary(env, new URL(request.url).origin);
  const row = await env.DB.prepare("SELECT * FROM bots WHERE id = ? AND customer_id = ?")
    .bind(id, session.customerId)
    .first();
  if (!row) throw new ApiError(404, "ربات پیدا نشد.");
  const token = await openToken(env, row.token_enc);
  if (!token) throw new ApiError(409, "توکن این ربات قابل خواندن نیست؛ حذفش کنید و دوباره اضافه کنید.");
  const origin = new URL(request.url).origin;
  if (action === "disable") {
    await tg(env, "deleteWebhook", {}, token);
    await env.DB.prepare("UPDATE bots SET status = 'disabled', updated_at = ? WHERE id = ?")
      .bind(Date.now(), id)
      .run();
  } else {
    await connectBot(env, { id, hook: row.hook_secret, token, origin });
  }
  await logAudit(env, `portal.bot_${action}`, `${session.customer.username} · ${id}`, clientIp(request));
  return { ok: true, bots: await customerBotHealth(env, session.customerId, new URL(request.url).origin) };
}

async function portalBotRemove(request, env, session, id) {
  assertPrimary(env, new URL(request.url).origin);
  const row = await env.DB.prepare("SELECT * FROM bots WHERE id = ? AND customer_id = ?")
    .bind(id, session.customerId)
    .first();
  if (!row) throw new ApiError(404, "ربات پیدا نشد.");
  await removeBotRow(env, row);
  await logAudit(env, "portal.bot_remove", `${session.customer.username} · ${id}`, clientIp(request));
  return { ok: true, bots: await customerBotHealth(env, session.customerId, new URL(request.url).origin) };
}

async function portalConversations(env, session, url) {
  const botId = String(url.searchParams.get("botId") || "").trim();
  const search = String(url.searchParams.get("q") || "").trim().slice(0, 60);
  const pattern = `%${search.replace(/[%_]/g, "")}%`;
  const scope = botId
    ? "c.bot_id = ? AND c.bot_id IN (SELECT id FROM bots WHERE customer_id = ?)"
    : "c.bot_id IN (SELECT id FROM bots WHERE customer_id = ?)";
  const binds = botId ? [botId, session.customerId] : [session.customerId];
  const { results } = await env.DB.prepare(
    `SELECT c.*,
       (SELECT text FROM messages m WHERE m.chat_id = c.chat_id AND m.bot_id = c.bot_id ORDER BY m.id DESC LIMIT 1) AS last_text,
       (SELECT direction FROM messages m WHERE m.chat_id = c.chat_id AND m.bot_id = c.bot_id ORDER BY m.id DESC LIMIT 1) AS last_direction,
       (SELECT created_at FROM messages m WHERE m.chat_id = c.chat_id AND m.bot_id = c.bot_id ORDER BY m.id DESC LIMIT 1) AS last_at
     FROM contacts c
     WHERE ${scope}
       AND (? = '%%' OR c.first_name LIKE ? OR c.last_name LIKE ? OR c.username LIKE ? OR CAST(c.chat_id AS TEXT) LIKE ?)
     ORDER BY c.last_seen DESC LIMIT 100`
  )
    .bind(...binds, pattern, pattern, pattern, pattern, pattern)
    .all();
  return {
    conversations: (results || []).map((row) => ({
      chatId: row.chat_id,
      botId: row.bot_id,
      name: [row.first_name, row.last_name].filter(Boolean).join(" ") || `کاربر ${row.chat_id}`,
      username: row.username || "",
      msgCount: Number(row.msg_count || 0),
      unread: Number(row.unread || 0),
      blocked: Boolean(row.blocked),
      lastText: row.last_text || "",
      lastDirection: row.last_direction || "",
      lastAt: Number(row.last_at || row.last_seen || 0),
      business: Boolean(row.business_connection_id),
    })),
  };
}

async function portalMessages(env, session, chatId, url) {
  const botId = String(url.searchParams.get("botId") || "").trim();
  const contact = await env.DB.prepare(
    `SELECT * FROM contacts WHERE chat_id = ? AND bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
     ${botId ? "AND bot_id = ?" : ""} LIMIT 1`
  )
    .bind(...(botId ? [chatId, session.customerId, botId] : [chatId, session.customerId]))
    .first();
  if (!contact) throw new ApiError(404, "گفتگو پیدا نشد.");
  const { results } = await env.DB.prepare(
    "SELECT id, direction, text, status, rule_id, created_at FROM messages WHERE chat_id = ? AND bot_id = ? ORDER BY id DESC LIMIT 300"
  )
    .bind(chatId, contact.bot_id)
    .all();
  await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ? AND bot_id = ?")
    .bind(chatId, contact.bot_id)
    .run();
  return {
    contact: {
      chatId: contact.chat_id,
      botId: contact.bot_id,
      name: [contact.first_name, contact.last_name].filter(Boolean).join(" ") || `کاربر ${chatId}`,
      username: contact.username || "",
      blocked: Boolean(contact.blocked),
      business: Boolean(contact.business_connection_id),
      firstSeen: Number(contact.first_seen || 0),
      lastSeen: Number(contact.last_seen || 0),
      msgCount: Number(contact.msg_count || 0),
    },
    messages: (results || []).reverse(),
  };
}

async function portalReply(request, env, session, chatId) {
  const body = await readJson(request);
  const text = String(body?.text || "").trim().slice(0, 4000);
  if (!text) throw new ApiError(400, "متن پاسخ خالی است.");
  const contact = await env.DB.prepare(
    `SELECT c.*, b.token_enc FROM contacts c JOIN bots b ON b.id = c.bot_id
     WHERE c.chat_id = ? AND b.customer_id = ? LIMIT 1`
  )
    .bind(chatId, session.customerId)
    .first();
  if (!contact) throw new ApiError(404, "گفتگو پیدا نشد.");
  const businessConnectionId = contact.business_connection_id || null;
  if (businessConnectionId) {
    const connection = await getBusinessConnectionRow(env, businessConnectionId);
    if (!canReplyBusiness(connection)) {
      throw new ApiError(409, "اتصال Business این گفتگو فعال نیست یا اجازه پاسخ ندارد.");
    }
  }
  const token = await openToken(env, contact.token_enc);
  if (!token) throw new ApiError(409, "توکن ربات قابل خواندن نیست؛ ربات را دوباره اضافه کنید.");
  const result = await sendAndStore(env, chatId, text, "out", null, {
    businessConnectionId,
    botId: contact.bot_id,
    token,
  });
  await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ? AND bot_id = ?")
    .bind(chatId, contact.bot_id)
    .run();
  if (!result.ok) throw new ApiError(502, `ارسال نشد: ${String(result.description || result.status).slice(0, 200)}`);
  await logAudit(env, "portal.reply", `${session.customer.username} · chat=${chatId}`, clientIp(request));
  return { ok: true, status: result.status, simulated: Boolean(result.simulated) };
}

async function portalPickBot(env, session, wanted) {
  const id = String(wanted || "").trim();
  const row = id
    ? await env.DB.prepare("SELECT * FROM bots WHERE id = ? AND customer_id = ?")
        .bind(id, session.customerId)
        .first()
    : await env.DB.prepare("SELECT * FROM bots WHERE customer_id = ? ORDER BY created_at ASC LIMIT 1")
        .bind(session.customerId)
        .first();
  if (!row) throw new ApiError(404, "اول یک ربات اضافه کنید.");
  return row;
}

async function portalSettings(env, session, url) {
  const bot = await portalPickBot(env, session, url.searchParams.get("botId"));
  const settings = await getSettingsForBot(env, bot.id);
  return {
    bot: { id: bot.id, username: bot.username || "", label: bot.label || "" },
    settings: {
      secretary_enabled: settings.secretary_enabled === "1",
      away_message: settings.away_message || "",
      ack_message: settings.ack_message || "",
      greeting_message: settings.greeting_message || "",
      timezone: settings.timezone || "Asia/Tehran",
      notify_admin: settings.notify_admin === "1",
      admin_chat_id: settings.admin_chat_id || "",
      work_hours: settings.work_hours || "[]",
      bot_name: settings.bot_name || "",
      bot_about: settings.bot_about || "",
      bot_description: settings.bot_description || "",
    },
  };
}

async function portalSaveSettings(request, env, session) {
  const body = (await readJson(request)) || {};
  const bot = await portalPickBot(env, session, body.botId);
  const patch = sanitizeSettings(body.settings ?? body);
  const filtered = Object.fromEntries(
    Object.entries(patch).filter(([key]) => CUSTOMER_SETTING_KEYS.includes(key))
  );
  if (!Object.keys(filtered).length) throw new ApiError(400, "تغییری برای ذخیره ارسال نشد.");
  await saveBotSettings(env, bot.id, filtered);
  await logAudit(env, "portal.settings", `${session.customer.username} · ${bot.id}`, clientIp(request));
  const returnUrl = new URL(request.url);
  returnUrl.searchParams.set("botId", bot.id);
  return { ok: true, ...(await portalSettings(env, session, returnUrl)) };
}

async function portalRules(env, session, url) {
  const bot = await portalPickBot(
    env,
    session,
    url?.searchParams?.get("botId")
  );
  const { results } = await env.DB.prepare(
    "SELECT * FROM rules WHERE bot_id = ? ORDER BY priority ASC, id ASC"
  )
    .bind(bot.id)
    .all();
  return { bot: { id: bot.id, username: bot.username || "", label: bot.label || "" }, rules: results || [] };
}

async function portalRuleSave(request, env, session, id = 0) {
  const body = (await readJson(request)) || {};
  const bot = await portalPickBot(env, session, body.botId);
  const existing = id
    ? await env.DB.prepare("SELECT * FROM rules WHERE id = ? AND bot_id = ?")
        .bind(id, bot.id)
        .first()
    : null;
  if (id && !existing) throw new ApiError(404, "قاعده پیدا نشد.");
  const rule = sanitizeRule(body, existing || {});
  if (existing) {
    await env.DB.prepare(
      `UPDATE rules SET name = ?, keywords = ?, match_type = ?, reply = ?, enabled = ?, priority = ?,
         window_from = ?, window_to = ? WHERE id = ? AND bot_id = ?`
    )
      .bind(
        rule.name,
        rule.keywords,
        rule.match_type,
        rule.reply,
        rule.enabled,
        rule.priority,
        rule.window_from,
        rule.window_to,
        id,
        bot.id
      )
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO rules(name, keywords, match_type, reply, enabled, priority, window_from, window_to, hits, bot_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    )
      .bind(
        rule.name,
        rule.keywords,
        rule.match_type,
        rule.reply,
        rule.enabled,
        rule.priority,
        rule.window_from,
        rule.window_to,
        bot.id,
        Date.now()
      )
      .run();
  }
  await logAudit(env, id ? "portal.rule_update" : "portal.rule_create", `${session.customer.username} · ${bot.id}`, clientIp(request));
  const returnUrl = new URL(request.url);
  returnUrl.searchParams.set("botId", bot.id);
  return { ok: true, ...(await portalRules(env, session, returnUrl)), id: id || undefined };
}

async function portalRuleDelete(request, env, session, id) {
  const body = (await readJson(request).catch(() => ({}))) || {};
  const bot = await portalPickBot(env, session, body.botId || new URL(request.url).searchParams.get("botId"));
  await env.DB.prepare("DELETE FROM rules WHERE id = ? AND bot_id = ?").bind(id, bot.id).run();
  await logAudit(env, "portal.rule_delete", `${session.customer.username} · ${bot.id}`, clientIp(request));
  const returnUrl = new URL(request.url);
  returnUrl.searchParams.set("botId", bot.id);
  return { ok: true, ...(await portalRules(env, session, returnUrl)), id };
}

async function adminAudit(env, url) {
  const query = String(url?.searchParams.get("q") || "").trim().slice(0, 60);
  const action = String(url?.searchParams.get("action") || "").trim().slice(0, 60);
  const before = Number(url?.searchParams.get("before") || 0);
  const limit = Math.min(200, Math.max(20, Number(url?.searchParams.get("limit") || 100) || 100));
  const where = [];
  const binds = [];
  if (query) {
    where.push("(action LIKE ? OR detail LIKE ? OR ip LIKE ?)");
    binds.push(`%${query}%`, `%${query}%`, `%${query}%`);
  }
  if (action) {
    where.push("action = ?");
    binds.push(action);
  }
  if (before > 0) {
    where.push("id < ?");
    binds.push(before);
  }
  const sql = `SELECT id, action, detail, ip, created_at FROM audit ${
    where.length ? `WHERE ${where.join(" AND ")}` : ""
  } ORDER BY id DESC LIMIT ${limit}`;
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  const events = results || [];
  return {
    events,
    hasMore: events.length === limit,
    nextBefore: events.length ? events[events.length - 1].id : 0,
  };
}

// Downloads every conversation so the history survives leaving this deployment.
// CSV opens in Excel/Sheets, JSON is for scripts and backups.
async function adminExport(request, env, url) {
  const format = (url.searchParams.get("format") || "csv").toLowerCase();
  if (format !== "csv" && format !== "json") {
    throw new ApiError(400, "فرمت خروجی پشتیبانی نمی‌شود؛ csv یا json.");
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const contacts = await env.DB.prepare("SELECT * FROM contacts ORDER BY last_seen DESC").all();
  const messages = await env.DB.prepare(
    `SELECT id, chat_id, direction, text, status, rule_id, business_connection_id, bot_id, created_at
     FROM messages ORDER BY id ASC`
  ).all();
  const rows = contacts.results || [];
  const notes = messages.results || [];
  await logAudit(
    env,
    "export",
    `${format} contacts=${rows.length} messages=${notes.length}`,
    clientIp(request)
  );

  if (format === "json") {
    return new Response(
      JSON.stringify({ exportedAt: Date.now(), contacts: rows, messages: notes }, null, 2),
      {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="monchi-${stamp}.json"`,
          "cache-control": "no-store",
        },
      }
    );
  }

  const byChat = new Map(rows.map((row) => [String(row.chat_id), row]));
  const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = [
    ["chat_id", "name", "username", "direction", "text", "status", "business", "bot", "created_at"].join(","),
  ];
  for (const note of notes) {
    const contact = byChat.get(String(note.chat_id)) || {};
    lines.push(
      [
        note.chat_id,
        [contact.first_name, contact.last_name].filter(Boolean).join(" "),
        contact.username || "",
        note.direction,
        note.text,
        note.status || "",
        note.business_connection_id ? "yes" : "",
        note.bot_id || "main",
        new Date(Number(note.created_at)).toISOString(),
      ]
        .map(cell)
        .join(",")
    );
  }
  // The BOM keeps Excel from garbling Persian text.
  return new Response(`\ufeff${lines.join("\r\n")}\r\n`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="monchi-${stamp}.csv"`,
      "cache-control": "no-store",
    },
  });
}

async function adminBotConnect(request, env) {
  const origin = new URL(request.url).origin;
  assertPrimary(env, origin);
  const settings = await getSettings(env);
  const secret = settings.webhook_secret || randomHex(24);
  const webhookUrl = `${origin}/api/tg/${secret}`;

  await saveSettings(env, { webhook_secret: secret, public_origin: origin });
  const ip = clientIp(request);

  if (!String(env.TELEGRAM_BOT_TOKEN || "").trim()) {
    await logAudit(env, "bot.connect", "simulated (no token)", ip);
    return json({
      ok: true,
      simulated: true,
      webhookUrl,
      message:
        "توکن ربات تنظیم نشده است؛ مسیر وبهوک ثبت شد و پنل در حالت آزمایشی کار می‌کند.",
    });
  }

  const webhook = await tg(env, "setWebhook", {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ALLOWED_UPDATES,
    drop_pending_updates: false,
  });
  if (!webhook.ok) {
    return json({ ok: false, error: webhook.description || "setWebhook ناموفق بود." }, 502);
  }

  const me = await tg(env, "getMe", {});
  const username = me.ok ? me.result?.username || "" : "";
  if (username) await saveSettings(env, { bot_username: username });

  let commands = [];
  try {
    commands = JSON.parse((await getSettings(env)).bot_commands || "[]");
  } catch {
    commands = [];
  }
  if (commands.length) await tg(env, "setMyCommands", { commands });

  await logAudit(env, "bot.connect", username || "connected", ip);
  return json({ ok: true, simulated: false, username, webhookUrl });
}

async function adminBotProfile(request, env) {
  const body = await readJson(request);
  const patch = sanitizeSettings(body?.profile ?? body);
  const profileKeys = ["bot_name", "bot_about", "bot_description", "bot_commands", "timezone"];
  const filtered = Object.fromEntries(
    Object.entries(patch).filter(([key]) => profileKeys.includes(key))
  );
  if (!Object.keys(filtered).length) throw new ApiError(400, "تغییری برای پروفایل ارسال نشد.");
  const settings = await saveSettings(env, filtered);

  const results = [];
  const name = String(settings.bot_name || "").slice(0, 64);
  const description = String(settings.bot_description || "").slice(0, 512);
  const about = String(settings.bot_about || "").slice(0, 120);
  let commands = [];
  try {
    commands = JSON.parse(settings.bot_commands || "[]");
  } catch {
    commands = [];
  }

  const calls = [
    ["setMyName", { name }],
    ["setMyDescription", { description }],
    ["setMyShortDescription", { short_description: about }],
    ["setChatMenuButton", { menu_button: { type: "commands" } }],
  ];
  if (commands.length) calls.push(["setMyCommands", { commands }]);

  for (const [method, payload] of calls) {
    const result = await tg(env, method, payload);
    results.push({
      method,
      ok: !!result.ok,
      simulated: !!result.simulated,
      description: result.description || "",
    });
  }

  await logAudit(env, "bot.profile", Object.keys(filtered).join(", "), clientIp(request));
  const simulated = results.every((item) => item.simulated);
  return json({ ok: true, simulated, results });
}

/* ------------------------------------------------------------------ */
/* user bots: token → live webhook                                    */
/* ------------------------------------------------------------------ */

function botStatusLabel(row) {
  if (row.status === "online") return "آنلاین";
  if (row.status === "disabled") return "خاموش";
  return "خطا";
}

async function findBotByTarget(env, target) {
  const clean = String(target || "").trim().replace(/^@/, "");
  if (!clean) return null;
  return env.DB.prepare("SELECT * FROM bots WHERE id = ? OR username = ?")
    .bind(clean, clean)
    .first();
}

async function removeBotRow(env, row) {
  const token = await openToken(env, row.token_enc);
  if (token) await tg(env, "deleteWebhook", {}, token);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM rules WHERE bot_id = ?").bind(row.id),
    env.DB.prepare("DELETE FROM bot_settings WHERE bot_id = ?").bind(row.id),
  ]);
  await env.DB.prepare("DELETE FROM bots WHERE id = ?").bind(row.id).run();
}

async function assertNotMainAlias(env, row) {
  const mainUsername = String((await getSettings(env)).bot_username || "").toLowerCase();
  if (mainUsername && String(row.username || "").toLowerCase() === mainUsername) {
    throw new ApiError(
      409,
      "این ردیف همان ربات اصلی است؛ وبهوک و توکنش را از کارت ربات اصلی مدیریت کنید."
    );
  }
}

async function botSummaryForTelegram(env) {
  const { results } = await env.DB.prepare("SELECT * FROM bots ORDER BY created_at DESC").all();
  const rows = results || [];
  const settings = await getSettings(env);
  const tokenReady = Boolean(String(env.TELEGRAM_BOT_TOKEN || "").trim());
  const lines = [
    `• @${settings.bot_username || "ربات اصلی"} — ${tokenReady ? "توکن دارد" : "بدون توکن"} (اصلی)`,
  ];
  for (const row of rows) {
    lines.push(`• ${row.username ? `@${row.username}` : row.id} — ${botStatusLabel(row)}`);
  }
  return `🤖 ربات‌ها (${rows.length + 1})\n\n${lines.join("\n")}`;
}

async function connectBot(env, { id, hook, token, origin }) {
  const webhookUrl = `${origin}/api/tg/${hook}`;
  const webhook = await tg(
    env,
    "setWebhook",
    {
      url: webhookUrl,
      secret_token: hook,
      allowed_updates: ALLOWED_UPDATES,
      drop_pending_updates: false,
    },
    token
  );
  if (!webhook.ok) {
    await env.DB.prepare("UPDATE bots SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
      .bind(String(webhook.description || "setWebhook").slice(0, 300), Date.now(), id)
      .run();
    return { id, online: false, webhookUrl, error: webhook.description || "setWebhook ناموفق بود." };
  }
  const settings = await getSettingsForBot(env, id);
  let commands = [];
  try {
    commands = JSON.parse(settings.bot_commands || "[]");
  } catch {
    commands = [];
  }
  if (Array.isArray(commands) && commands.length) await tg(env, "setMyCommands", { commands }, token);
  await env.DB.prepare("UPDATE bots SET status = 'online', last_error = '', updated_at = ? WHERE id = ?")
    .bind(Date.now(), id)
    .run();
  return { id, online: true, webhookUrl };
}

async function provisionBot(env, { token, label, origin, customerId = 0 }) {
  const raw = String(token || "").trim();
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,80}$/.test(raw)) {
    throw new ApiError(400, "فرمت توکن درست نیست؛ چیزی مثل 123456789:AA… لازم است.");
  }
  const me = await tg(env, "getMe", {}, raw);
  if (!me.ok) {
    throw new ApiError(400, `توکن پذیرفته نشد: ${String(me.description || "getMe").slice(0, 200)}`);
  }
  const username = String(me.result?.username || "");
  const mainUsername = String((await getSettings(env)).bot_username || "").toLowerCase();
  if (mainUsername && username.toLowerCase() === mainUsername) {
    throw new ApiError(409, "این توکن همان ربات اصلی است؛ نیازی به افزودن دوباره ندارد.");
  }
  const id = `b${randomHex(6)}`;
  const hook = randomHex(24);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO bots(id, label, token_enc, username, status, last_error, hook_secret, customer_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'offline', '', ?, ?, ?, ?)`
  )
    .bind(
      id,
      String(label || "").slice(0, 60),
      await sealToken(env, raw),
      username,
      hook,
      Number(customerId) || 0,
      now,
      now
    )
    .run();
  const connected = await connectBot(env, { id, hook, token: raw, origin });
  return { ...connected, username };
}

async function collectBotHealth(env) {
  const { results } = await env.DB.prepare("SELECT * FROM bots ORDER BY created_at DESC").all();
  const mainUsername = String((await getSettings(env)).bot_username || "").toLowerCase();
  // Older data can contain a second row for the same Telegram bot as the main
  // token. It has no webhook of its own and must not look broken or be editable,
  // so it is hidden instead of reported as a separate unhealthy bot.
  const rows = (results || []).filter(
    (row) => !(mainUsername && String(row.username || "").toLowerCase() === mainUsername)
  );
  const bots = [];
  for (const row of rows) {
    const token = await openToken(env, row.token_enc);
    const health = token
      ? await webhookHealth(env, token, row.hook_secret)
      : {
          checked: false,
          configured: false,
          tokenInvalid: false,
          stale: false,
          issue: "token_unreadable",
          urlMatches: false,
          lastError: "توکن این ربات قابل خواندن نیست.",
          error: "",
          pending: 0,
        };
    bots.push({
      id: row.id,
      label: row.label || "",
      username: row.username || "",
      status: row.status || "offline",
      lastError: row.last_error || "",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      tokenReadable: Boolean(token),
      webhookChecked: health.checked,
      webhookStale: health.stale,
      webhookIssue: health.issue,
      tokenInvalid: Boolean(health.tokenInvalid),
      webhookError: health.error || "",
      webhookUrlMatches: health.urlMatches,
      webhookLastError: health.lastError,
      webhookPending: health.pending,
    });
  }
  return bots;
}

async function botList(env, origin = "") {
  const settings = await getSettings(env);
  const tokenConfigured = Boolean(String(env.TELEGRAM_BOT_TOKEN || "").trim());
  const hook = tokenConfigured
    ? await webhookHealth(env, env.TELEGRAM_BOT_TOKEN, settings.webhook_secret)
    : {
        checked: false,
        configured: false,
        tokenInvalid: false,
        stale: false,
        issue: "missing_token",
        error: "",
        lastError: "",
        urlMatches: false,
        pending: 0,
      };
  return {
    main: {
      username: settings.bot_username || "",
      tokenConfigured,
      // A stored webhook secret only means this panel once tried to connect. It
      // is not proof that Telegram accepted the token or keeps a webhook, so the
      // panel reports the live getWebhookInfo result instead.
      webhookConfigured: isPrimaryDeployment(env, origin) && hook.checked && hook.configured,
      webhookChecked: isPrimaryDeployment(env, origin) ? hook.checked : false,
      webhookStale: isPrimaryDeployment(env, origin) ? hook.stale : false,
      webhookIssue: isPrimaryDeployment(env, origin) ? hook.issue : "remote_primary",
      tokenInvalid: isPrimaryDeployment(env, origin) ? Boolean(hook.tokenInvalid) : false,
      webhookError: isPrimaryDeployment(env, origin) ? hook.error || "" : "",
      webhookLastError: isPrimaryDeployment(env, origin) ? hook.lastError || "" : "",
      webhookPending: isPrimaryDeployment(env, origin) ? hook.pending : 0,
      isPrimaryDeployment: isPrimaryDeployment(env, origin),
      primaryOrigin: primaryOrigin(env),
      webhookRemote: !isPrimaryDeployment(env, origin),
    },
    bots: await collectBotHealth(env),
  };
}

async function botAdd(request, env) {
  const body = await readJson(request);
  const origin = new URL(request.url).origin;
  assertPrimary(env, origin);
  const created = await provisionBot(env, {
    token: body?.token,
    label: body?.label,
    origin,
  });
  await saveSettings(env, { public_origin: origin });
  await logAudit(env, "bot.add", `${created.id} @${created.username || ""}`, clientIp(request));
  return { ok: true, ...created, ...(await botList(env, origin)) };
}

async function botAction(request, env, id, action) {
  assertPrimary(env, new URL(request.url).origin);
  const row = await env.DB.prepare("SELECT * FROM bots WHERE id = ?").bind(id).first();
  if (!row) throw new ApiError(404, "ربات پیدا نشد.");
  await assertNotMainAlias(env, row);
  const token = await openToken(env, row.token_enc);
  if (!token) throw new ApiError(409, "توکن این ربات قابل خواندن نیست؛ حذفش کنید و دوباره اضافه کنید.");
  const origin = new URL(request.url).origin;
  if (action === "disable") {
    await tg(env, "deleteWebhook", {}, token);
    await env.DB.prepare("UPDATE bots SET status = 'disabled', updated_at = ? WHERE id = ?")
      .bind(Date.now(), id)
      .run();
    await logAudit(env, "bot.disable", id, clientIp(request));
  } else {
    await connectBot(env, { id, hook: row.hook_secret, token, origin });
    await saveSettings(env, { public_origin: origin });
    await logAudit(env, "bot.connect", id, clientIp(request));
  }
  return { ok: true, ...(await botList(env, origin)) };
}

async function botRemove(request, env, id) {
  assertPrimary(env, new URL(request.url).origin);
  const row = await env.DB.prepare("SELECT * FROM bots WHERE id = ?").bind(id).first();
  if (!row) throw new ApiError(404, "ربات پیدا نشد.");
  await assertNotMainAlias(env, row);
  await removeBotRow(env, row);
  await logAudit(env, "bot.remove", `${id} @${row.username || ""}`, clientIp(request));
  return { ok: true, ...(await botList(env, new URL(request.url).origin)) };
}

/* ------------------------------------------------------------------ */
/* site owner panel                                                    */
/* ------------------------------------------------------------------ */

const SITE_TEXT_LIMITS = {
  site_title: 70,
  site_description: 180,
  site_brand: 30,
  site_hero_eyebrow: 90,
  site_hero_title: 120,
  site_hero_lead: 400,
  site_cta_label: 30,
  site_keywords: 200,
  site_contact_email: 120,
  site_contact_phone: 40,
  site_announcement: 160,
  site_maintenance_text: 300,
};
const SITE_LINK_KEYS = ["site_og_image", "site_announcement_link"];
const SITE_TOGGLES = ["site_maintenance", "site_announcement_enabled", "site_analytics"];
const LEAD_STATUSES = ["new", "contacted", "qualified", "won", "closed"];

function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );
}

function dayKey(ms, timeZone = "Asia/Tehran") {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function sitePublicSettings(settings) {
  const announcementEnabled =
    settings.site_announcement_enabled === "1" && Boolean(String(settings.site_announcement || "").trim());
  return {
    title: settings.site_title || DEFAULTS.site_title,
    description: settings.site_description || DEFAULTS.site_description,
    brand: settings.site_brand || "منشی",
    heroEyebrow: settings.site_hero_eyebrow,
    heroTitle: settings.site_hero_title,
    heroLead: settings.site_hero_lead,
    ctaLabel: settings.site_cta_label,
    accent: /^#[0-9a-f]{6}$/i.test(settings.site_accent || "") ? settings.site_accent : "#3f6b52",
    keywords: settings.site_keywords,
    ogImage: settings.site_og_image,
    contact: { email: settings.site_contact_email, phone: settings.site_contact_phone },
    announcement: announcementEnabled
      ? { text: settings.site_announcement, link: settings.site_announcement_link }
      : null,
    maintenance: settings.site_maintenance === "1",
    maintenanceText: settings.site_maintenance_text,
    analytics: settings.site_analytics === "1",
  };
}

function validSiteLink(value) {
  return /^(https?:\/\/|\/(?!\/))/i.test(value);
}

function sanitizeSiteSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "ورودی نامعتبر است.");
  }
  const out = {};
  for (const [key, max] of Object.entries(SITE_TEXT_LIMITS)) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string") throw new ApiError(400, `مقدار ${key} باید متن باشد.`);
    out[key] = input[key].trim().slice(0, max);
  }
  for (const key of SITE_LINK_KEYS) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string") throw new ApiError(400, `مقدار ${key} باید متن باشد.`);
    const value = input[key].trim().slice(0, 300);
    if (value && !validSiteLink(value)) {
      throw new ApiError(400, "لینک باید با https:// یا مسیر / شروع شود.");
    }
    out[key] = value;
  }
  if (input.site_accent !== undefined) {
    const value = String(input.site_accent || "").trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(value)) {
      throw new ApiError(400, "رنگ اصلی باید کد هگز شش‌رقمی باشد (مثل #3f6b52).");
    }
    out.site_accent = value.toLowerCase();
  }
  for (const key of SITE_TOGGLES) {
    if (input[key] === undefined) continue;
    out[key] = input[key] === "1" || input[key] === 1 || input[key] === true ? "1" : "0";
  }
  if (out.site_contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(out.site_contact_email)) {
    throw new ApiError(400, "ایمیل تماس معتبر نیست.");
  }
  return out;
}

async function siteVisitSeries(env, days, settings) {
  const tz = settings.timezone || "Asia/Tehran";
  const now = Date.now();
  const keys = [];
  for (let index = days - 1; index >= 0; index -= 1) keys.push(dayKey(now - index * 86400_000, tz));
  const { results } = await env.DB.prepare(
    "SELECT day, SUM(hits) AS hits FROM site_visits WHERE day >= ? GROUP BY day"
  )
    .bind(keys[0])
    .all();
  const map = new Map((results || []).map((row) => [row.day, Number(row.hits) || 0]));
  return keys.map((day) => ({ day, hits: map.get(day) || 0 }));
}

async function adminSite(env) {
  const settings = await getSettings(env);
  const now = Date.now();
  const daily = await siteVisitSeries(env, 14, settings);
  const weekStart = dayKey(now - 6 * 86400_000, settings.timezone || "Asia/Tehran");
  const { results: pathRows } = await env.DB.prepare(
    "SELECT path, SUM(hits) AS hits FROM site_visits WHERE day >= ? GROUP BY path ORDER BY hits DESC LIMIT 6"
  )
    .bind(weekStart)
    .all();
  const { results: refRows } = await env.DB.prepare(
    "SELECT referrer, SUM(hits) AS hits FROM site_visits WHERE day >= ? GROUP BY referrer ORDER BY hits DESC LIMIT 6"
  )
    .bind(weekStart)
    .all();
  const { results: leadCountRows } = await env.DB.prepare(
    "SELECT status, COUNT(*) AS c FROM leads GROUP BY status"
  ).all();
  const leadCounts = { all: 0, ...Object.fromEntries(LEAD_STATUSES.map((status) => [status, 0])) };
  for (const row of leadCountRows || []) {
    const count = Number(row.c) || 0;
    leadCounts.all += count;
    if (row.status in leadCounts) leadCounts[row.status] = count;
  }
  const leadsWeek = await env.DB.prepare("SELECT COUNT(*) AS c FROM leads WHERE created_at >= ?")
    .bind(now - 7 * 86400_000)
    .first();
  const visitsWeek = daily.slice(-7).reduce((sum, item) => sum + item.hits, 0);
  const { results: recentLeads } = await env.DB.prepare(
    "SELECT * FROM leads ORDER BY created_at DESC LIMIT 5"
  ).all();
  const site = {};
  for (const key of [...Object.keys(SITE_TEXT_LIMITS), ...SITE_LINK_KEYS, ...SITE_TOGGLES, "site_accent"]) {
    site[key] = settings[key] || "";
  }
  const totalVisits = await env.DB.prepare("SELECT SUM(hits) AS c FROM site_visits").first();
  return {
    site,
    stats: {
      visitsToday: daily[daily.length - 1]?.hits || 0,
      visitsWeek,
      visitsTotal: Number(totalVisits?.c || 0),
      leadsNew: leadCounts.new,
      leadsWeek: Number(leadsWeek?.c || 0),
      conversion: visitsWeek ? Math.round((Number(leadsWeek?.c || 0) / visitsWeek) * 1000) / 10 : 0,
    },
    daily,
    topPaths: (pathRows || []).map((row) => ({ path: row.path, hits: Number(row.hits) || 0 })),
    referrers: (refRows || []).map((row) => ({
      referrer: row.referrer || "",
      hits: Number(row.hits) || 0,
    })),
    leadCounts,
    recentLeads: recentLeads || [],
  };
}

async function adminSaveSite(request, env) {
  const body = await readJson(request);
  const patch = sanitizeSiteSettings(body?.site ?? body);
  if (!Object.keys(patch).length) throw new ApiError(400, "تغییری برای ذخیره پیدا نشد.");
  await saveSettings(env, patch);
  await logAudit(env, "site.update", Object.keys(patch).join(", "), clientIp(request));
  return { ok: true, ...(await adminSite(env)) };
}

async function adminLeads(env, url) {
  const status = String(url.searchParams.get("status") || "").trim();
  const query = String(url.searchParams.get("q") || "").trim().slice(0, 80);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 100), 1), 200);
  const clauses = [];
  const binds = [];
  if (LEAD_STATUSES.includes(status)) {
    clauses.push("status = ?");
    binds.push(status);
  }
  if (query) {
    const needle = `%${query.replace(/[%_]/g, "")}%`;
    clauses.push("(name LIKE ? OR contact LIKE ? OR message LIKE ? OR note LIKE ?)");
    binds.push(needle, needle, needle, needle);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const { results } = await env.DB.prepare(
    `SELECT * FROM leads ${where} ORDER BY created_at DESC LIMIT ?`
  )
    .bind(...binds, limit)
    .all();
  const { results: counts } = await env.DB.prepare(
    "SELECT status, COUNT(*) AS c FROM leads GROUP BY status"
  ).all();
  const leadCounts = { all: 0, ...Object.fromEntries(LEAD_STATUSES.map((item) => [item, 0])) };
  for (const row of counts || []) {
    leadCounts.all += Number(row.c) || 0;
    if (row.status in leadCounts) leadCounts[row.status] = Number(row.c) || 0;
  }
  return { leads: results || [], counts: leadCounts };
}

async function adminUpdateLead(request, env, id) {
  const lead = await env.DB.prepare("SELECT * FROM leads WHERE id = ?").bind(id).first();
  if (!lead) throw new ApiError(404, "سرنخ پیدا نشد.");
  const body = await readJson(request);
  const status = body?.status === undefined ? lead.status : String(body.status);
  if (!LEAD_STATUSES.includes(status)) throw new ApiError(400, "وضعیت سرنخ نامعتبر است.");
  const note =
    body?.note === undefined ? lead.note : String(body.note ?? "").trim().slice(0, 500);
  await env.DB.prepare("UPDATE leads SET status = ?, note = ?, updated_at = ? WHERE id = ?")
    .bind(status, note, Date.now(), id)
    .run();
  await logAudit(env, "site.lead_update", `id=${id} status=${status}`, clientIp(request));
  return { ok: true, ...(await adminLeads(env, new URL(request.url))) };
}

async function adminDeleteLead(request, env, id) {
  const lead = await env.DB.prepare("SELECT id FROM leads WHERE id = ?").bind(id).first();
  if (!lead) throw new ApiError(404, "سرنخ پیدا نشد.");
  await env.DB.prepare("DELETE FROM leads WHERE id = ?").bind(id).run();
  await logAudit(env, "site.lead_delete", `id=${id}`, clientIp(request));
  return { ok: true, ...(await adminLeads(env, new URL(request.url))) };
}

function csvCell(value) {
  const text = String(value ?? "");
  // Keep spreadsheet apps from treating user-supplied cells as formulas.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

async function adminLeadsExport(request, env) {
  const { results } = await env.DB.prepare("SELECT * FROM leads ORDER BY created_at DESC LIMIT 5000").all();
  const rows = [
    ["id", "name", "contact", "message", "status", "note", "source", "created_at"],
    ...(results || []).map((lead) => [
      lead.id,
      lead.name,
      lead.contact,
      lead.message,
      lead.status,
      lead.note,
      lead.source,
      new Date(lead.created_at).toISOString(),
    ]),
  ];
  const csv = "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  await logAudit(env, "site.leads_export", `${(results || []).length} rows`, clientIp(request));
  return new Response(csv, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="site-leads.csv"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function createSiteLead(request, env, url) {
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return json({ error: "forbidden_origin" }, 403);
  const body = await readJson(request);
  if (String(body?.website || "").trim()) return json({ ok: true }); // honeypot
  const name = String(body?.name || "").trim().slice(0, 80);
  const contact = String(body?.contact || "").trim().slice(0, 120);
  const message = String(body?.message || "").trim().slice(0, 1000);
  const source = String(body?.source || "site").trim().slice(0, 120) || "site";
  if (name.length < 2) throw new ApiError(400, "نام را کامل بنویسید.");
  if (contact.length < 3) throw new ApiError(400, "ایمیل یا شناسهٔ تلگرام را وارد کنید.");
  const gate = await bumpThrottle(env, `lead:${clientIp(request)}`, 6, 3600_000);
  if (!gate.allowed) {
    throw new ApiError(429, "تعداد پیام‌ها زیاد بود؛ کمی بعد دوباره تلاش کنید.");
  }
  const now = Date.now();
  const result = await env.DB.prepare(
    `INSERT INTO leads(name, contact, message, source, status, note, ip, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'new', '', ?, ?, ?)`
  )
    .bind(name, contact, message, source, clientIp(request), now, now)
    .run();
  const id = result.meta?.last_row_id;
  await logAudit(env, "site.lead", `id=${id} ${contact}`, clientIp(request));
  const settings = await getSettings(env);
  if (settings.notify_admin === "1" && settings.admin_chat_id) {
    try {
      await tg(
        env,
        "sendMessage",
        {
          chat_id: settings.admin_chat_id,
          text: `📬 سرنخ تازه از سایت\n\n${name}\n${contact}\n\n${message || "—"}`,
          link_preview_options: { is_disabled: true },
        },
        String(env.TELEGRAM_BOT_TOKEN || "").trim() || null
      );
    } catch {
      /* notification is best effort */
    }
  }
  return json({ ok: true, id });
}

async function trackSiteHit(request, env, url) {
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return new Response(null, { status: 204 });
  const gate = await bumpThrottle(env, `hit:${clientIp(request)}`, 240, 60_000);
  if (!gate.allowed) return new Response(null, { status: 204 });
  let body = {};
  try {
    body = (await request.json()) || {};
  } catch {
    return new Response(null, { status: 204 });
  }
  const settings = await getSettings(env);
  if (settings.site_analytics !== "1") return new Response(null, { status: 204 });
  let path = String(body.path || "/").split("?")[0].slice(0, 120);
  if (!path.startsWith("/")) path = "/";
  if (path.startsWith("/api/") || path.startsWith("/p/") || path.startsWith("/assets/")) {
    return new Response(null, { status: 204 });
  }
  let referrer = "";
  try {
    const parsed = new URL(String(body.referrer || ""));
    if (parsed.hostname && parsed.hostname !== url.hostname) referrer = parsed.hostname.slice(0, 120);
  } catch {
    referrer = "";
  }
  const day = dayKey(Date.now(), settings.timezone || "Asia/Tehran");
  await env.DB.prepare(
    `INSERT INTO site_visits(day, path, referrer, hits) VALUES (?, ?, ?, 1)
     ON CONFLICT(day, path, referrer) DO UPDATE SET hits = hits + 1`
  )
    .bind(day, path, referrer)
    .run();
  return new Response(null, { status: 204 });
}

function maintenancePage(settings) {
  const brand = escapeHtml(settings.site_brand || "منشی");
  const text = escapeHtml(settings.site_maintenance_text || "سایت موقتاً در دسترس نیست.");
  const contact = settings.site_contact_email
    ? `<a href="mailto:${escapeHtml(settings.site_contact_email)}">${escapeHtml(
        settings.site_contact_email
      )}</a>`
    : "";
  return `<!doctype html>
<html lang="fa" dir="rtl"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${brand} · در حال به‌روزرسانی</title>
<style>
  :root { color-scheme: light; }
  body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:Vazirmatn,Tahoma,system-ui,sans-serif;
    background:radial-gradient(700px 500px at 80% -10%,#d9ead9,transparent 60%),linear-gradient(155deg,#faf6ef,#eef5ed);color:#1f2c23}
  main{max-width:520px;padding:40px 28px;text-align:center}
  .mark{width:56px;height:56px;margin:0 auto 18px;border-radius:18px;display:grid;place-items:center;
    background:#3f6b52;color:#fff;font-weight:800;font-size:1.1rem;direction:ltr}
  h1{font-size:1.6rem;margin:0 0 10px}
  p{color:#4b5c4f;line-height:2;margin:0 0 8px}
  .contact{margin-top:18px;font-size:.9rem;color:#3f6b52}
  a{color:#3f6b52}
</style></head>
<body><main>
  <div class="mark">fxi</div>
  <h1>${brand} در حال به‌روزرسانی است</h1>
  <p>${text}</p>
  <p>به‌زودی برمی‌گردیم.</p>
  ${contact ? `<p class="contact">تماس: ${contact}</p>` : ""}
</main></body></html>`;
}

async function serveSitePage(request, env, origin) {
  await ensureSchema(env);
  const settings = await getSettings(env);
  if (settings.site_maintenance === "1") {
    return new Response(maintenancePage(settings), {
      status: 503,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "300",
        "x-robots-tag": "noindex",
      },
    });
  }
  const site = sitePublicSettings(settings);
  const assetUrl = new URL(request.url);
  assetUrl.pathname = "/index.html";
  assetUrl.search = "";
  const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
  if (!asset.ok) return asset;
  let html = await asset.text();
  const title = escapeHtml(site.title);
  const description = escapeHtml(site.description);
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`);
  html = html.replace(
    /<meta\s+name="description"[\s\S]*?\/>/,
    `<meta name="description" content="${description}" />`
  );
  const head = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${escapeHtml(site.brand)}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${escapeHtml(`${origin}/`)}" />`,
    `<meta name="twitter:card" content="${site.ogImage ? "summary_large_image" : "summary"}" />`,
    site.ogImage ? `<meta property="og:image" content="${escapeHtml(site.ogImage)}" />` : "",
    site.keywords ? `<meta name="keywords" content="${escapeHtml(site.keywords)}" />` : "",
    `<style>:root{--sage:${escapeHtml(site.accent)};}</style>`,
  ]
    .filter(Boolean)
    .join("\n    ");
  html = html.replace("</head>", `    ${head}\n  </head>`);
  if (site.announcement) {
    const link = site.announcement.link
      ? `<a class="site-notice-link" href="${escapeHtml(site.announcement.link)}"${
          site.announcement.link.startsWith("http") ? ' target="_blank" rel="noopener"' : ""
        }>بیشتر بدانید ←</a>`
      : "";
    const notice = `<div class="site-notice" id="siteNotice" role="status"><div class="container"><span>${escapeHtml(
      site.announcement.text
    )}</span>${link}</div></div>`;
    html = html.replace(/<body([^>]*)>/, `<body$1>\n    ${notice}`);
  }
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=0, must-revalidate",
      "x-content-type-options": "nosniff",
    },
  });
}

async function serveRobots(origin) {
  const body = `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /p/\nDisallow: /u/\nDisallow: /admin\n\nSitemap: ${origin}/sitemap.xml\n`;
  return new Response(body, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" },
  });
}

async function serveSitemap(env, origin) {
  await ensureSchema(env);
  const settings = await getSettings(env);
  const lastmod = new Date().toISOString().slice(0, 10);
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${escapeHtml(`${origin}/`)}</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq><priority>1.0</priority></url>
</urlset>`;
  return new Response(body, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": settings.site_maintenance === "1" ? "no-store" : "public, max-age=300",
    },
  });
}

async function handleAdminApi(request, env, url, session = null) {
  const method = request.method.toUpperCase();
  const path = url.pathname;
  const isAdmin = session?.role === "admin";
  let match;

  if (path === "/api/admin/overview" && method === "GET") return json(await adminOverview(env, url.origin));
  if (path === "/api/admin/settings" && method === "GET") return json(await adminSettings(env));
  if (path === "/api/admin/settings" && method === "PUT") return json(await adminSaveSettings(request, env));
  if (path === "/api/admin/rules" && method === "GET") return json(await adminRules(env));
  if (path === "/api/admin/rules" && method === "POST") return json(await adminCreateRule(request, env));
  if ((match = path.match(/^\/api\/admin\/rules\/(\d+)$/))) {
    const id = Number(match[1]);
    if (method === "PUT") return json(await adminUpdateRule(request, env, id));
    if (method === "DELETE") return json(await adminDeleteRule(request, env, id));
  }
  if (path === "/api/admin/conversations" && method === "GET") return json(await adminConversations(env, url));
  if ((match = path.match(/^\/api\/admin\/conversations\/(-?\d+)\/messages$/)) && method === "GET") {
    return json(await adminMessages(env, Number(match[1])));
  }
  if ((match = path.match(/^\/api\/admin\/conversations\/(-?\d+)\/reply$/)) && method === "POST") {
    return json(await adminReply(request, env, Number(match[1])));
  }
  if ((match = path.match(/^\/api\/admin\/conversations\/(-?\d+)\/read$/)) && method === "POST") {
    await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ?").bind(Number(match[1])).run();
    return json({ ok: true });
  }
  if ((match = path.match(/^\/api\/admin\/contacts\/(-?\d+)\/block$/)) && method === "POST") {
    return json(await adminBlock(request, env, Number(match[1])));
  }
  if ((match = path.match(/^\/api\/admin\/contacts\/(-?\d+)\/meta$/)) && method === "POST") {
    return json(await adminContactMeta(request, env, Number(match[1])));
  }
  if (path === "/api/admin/contacts" && method === "GET") return json(await adminContacts(env, url));
  if (path === "/api/admin/broadcast" && method === "POST") return json(await adminBroadcast(request, env));
  if (path === "/api/admin/broadcasts" && method === "GET") return json(await adminBroadcasts(env));
  if ((match = path.match(/^\/api\/admin\/broadcasts\/(\d+)\/cancel$/)) && method === "POST") {
    return json(await adminCancelBroadcast(request, env, Number(match[1])));
  }
  if (path === "/api/admin/templates" && method === "GET") return json(await adminTemplates(env));
  if (path === "/api/admin/templates" && method === "POST") {
    return json(await adminCreateTemplate(request, env));
  }
  if ((match = path.match(/^\/api\/admin\/templates\/(\d+)$/))) {
    const id = Number(match[1]);
    if (method === "PUT") return json(await adminUpdateTemplate(request, env, id));
    if (method === "DELETE") return json(await adminDeleteTemplate(request, env, id));
  }
  if (path === "/api/admin/users") {
    if (!isAdmin) throw new ApiError(403, "مدیریت کاربران فقط برای نقش مدیر مجاز است.");
    if (method === "GET") return json(await adminUsers(env));
    if (method === "POST") return json(await adminSaveUser(request, env));
  }
  if ((match = path.match(/^\/api\/admin\/users\/([A-Za-z0-9_.-]{2,40})$/))) {
    if (!isAdmin) throw new ApiError(403, "مدیریت کاربران فقط برای نقش مدیر مجاز است.");
    if (method === "DELETE") return json(await adminDeleteUser(request, env, match[1], session));
  }
  if (path === "/api/admin/customers") {
    if (!isAdmin) throw new ApiError(403, "مدیریت مشتریان فقط برای نقش مدیر مجاز است.");
    if (method === "GET") return json(await adminCustomers(env));
    if (method === "POST") return json(await adminSaveCustomer(request, env));
  }
  if ((match = path.match(/^\/api\/admin\/customers\/(\d+)$/))) {
    if (!isAdmin) throw new ApiError(403, "مدیریت مشتریان فقط برای نقش مدیر مجاز است.");
    if (method === "DELETE") return json(await adminDeleteCustomer(request, env, Number(match[1])));
  }
  if (path === "/api/admin/site" || path === "/api/admin/site/stats") {
    if (!isAdmin) throw new ApiError(403, "مدیریت سایت فقط برای مدیر سایت مجاز است.");
    if (method === "GET") return json(await adminSite(env));
    if (path === "/api/admin/site" && method === "PUT") return json(await adminSaveSite(request, env));
  }
  if (path === "/api/admin/leads") {
    if (!isAdmin) throw new ApiError(403, "مدیریت سرنخ‌ها فقط برای مدیر سایت مجاز است.");
    if (method === "GET") return json(await adminLeads(env, url));
  }
  if (path === "/api/admin/leads/export" && method === "GET") {
    if (!isAdmin) throw new ApiError(403, "خروجی سرنخ‌ها فقط برای مدیر سایت مجاز است.");
    return adminLeadsExport(request, env);
  }
  if ((match = path.match(/^\/api\/admin\/leads\/(\d+)$/))) {
    if (!isAdmin) throw new ApiError(403, "مدیریت سرنخ‌ها فقط برای مدیر سایت مجاز است.");
    const leadId = Number(match[1]);
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      return json(await adminUpdateLead(request, env, leadId));
    }
    if (method === "DELETE") return json(await adminDeleteLead(request, env, leadId));
  }
  if (path === "/api/admin/audit" && method === "GET") return json(await adminAudit(env, url));
  if (path === "/api/admin/export" && method === "GET") return adminExport(request, env, url);
  if (path === "/api/admin/bot/connect" && method === "POST") return adminBotConnect(request, env);
  if (path === "/api/admin/bot/profile" && method === "POST") return adminBotProfile(request, env);
  if (path === "/api/admin/business" && method === "GET") return json(await adminBusiness(env));
  if (path === "/api/admin/business/refresh" && method === "POST") {
    return json(await refreshBusinessConnections(env));
  }
  if (path === "/api/admin/bots" && method === "GET") return json(await botList(env, url.origin));
  if (path === "/api/admin/bots" && method === "POST") return json(await botAdd(request, env));
  if ((match = path.match(/^\/api\/admin\/bots\/([A-Za-z0-9_-]{3,40})\/(connect|disable)$/))) {
    if (method === "POST") return json(await botAction(request, env, match[1], match[2]));
  }
  if ((match = path.match(/^\/api\/admin\/bots\/([A-Za-z0-9_-]{3,40})$/))) {
    if (method === "DELETE") return json(await botRemove(request, env, match[1]));
  }

  throw new ApiError(404, "مسیر پیدا نشد.");
}

async function handlePortalApi(request, env, url, session) {
  const method = request.method.toUpperCase();
  const path = url.pathname;
  let match;
  if (path === "/api/portal/overview" && method === "GET") return json(await portalOverview(env, session, url.origin));
  if (path === "/api/portal/bots") {
    if (method === "GET") return json({ bots: await customerBotHealth(env, session.customerId, url.origin) });
    if (method === "POST") return json(await portalBotAdd(request, env, session));
  }
  if ((match = path.match(/^\/api\/portal\/bots\/([A-Za-z0-9_-]{3,40})\/(connect|disable)$/))) {
    if (method === "POST") return json(await portalBotAction(request, env, session, match[1], match[2]));
  }
  if ((match = path.match(/^\/api\/portal\/bots\/([A-Za-z0-9_-]{3,40})$/))) {
    if (method === "DELETE") return json(await portalBotRemove(request, env, session, match[1]));
  }
  if (path === "/api/portal/settings") {
    if (method === "GET") return json(await portalSettings(env, session, url));
    if (method === "PUT") return json(await portalSaveSettings(request, env, session));
  }
  if (path === "/api/portal/rules") {
    if (method === "GET") return json(await portalRules(env, session, url));
    if (method === "POST") return json(await portalRuleSave(request, env, session));
  }
  if ((match = path.match(/^\/api\/portal\/rules\/(\d+)$/))) {
    if (method === "PUT") return json(await portalRuleSave(request, env, session, Number(match[1])));
    if (method === "DELETE") return json(await portalRuleDelete(request, env, session, Number(match[1])));
  }
  if (path === "/api/portal/conversations" && method === "GET") {
    return json(await portalConversations(env, session, url));
  }
  if ((match = path.match(/^\/api\/portal\/conversations\/(-?\d+)\/messages$/)) && method === "GET") {
    return json(await portalMessages(env, session, Number(match[1]), url));
  }
  if ((match = path.match(/^\/api\/portal\/conversations\/(-?\d+)\/reply$/)) && method === "POST") {
    return json(await portalReply(request, env, session, Number(match[1])));
  }
  throw new ApiError(404, "مسیر پیدا نشد.");
}

/* ------------------------------------------------------------------ */
/* public API + webhook                                                */
/* ------------------------------------------------------------------ */

async function handleWebhook(request, env, secret) {
  const settings = await getSettings(env);
  let botId = "main";
  let token = null;
  const isMain = Boolean(settings.webhook_secret) && safeEqual(secret, settings.webhook_secret);
  if (!isMain) {
    const row = await env.DB.prepare("SELECT id, token_enc FROM bots WHERE hook_secret = ?")
      .bind(secret)
      .first();
    if (!row) return new Response("Not found", { status: 404 });
    token = await openToken(env, row.token_enc);
    if (!token) return new Response("Not found", { status: 404 });
    botId = row.id;
    await env.DB.prepare("UPDATE bots SET updated_at = ? WHERE id = ?")
      .bind(Date.now(), botId)
      .run();
  }
  // Telegram always echoes setWebhook's secret_token in this header, so a request
  // without it cannot be a real update: reject instead of accepting silently.
  const headerSecret = request.headers.get("x-telegram-bot-api-secret-token");
  if (!headerSecret || !safeEqual(headerSecret, secret)) {
    return new Response("Unauthorized", { status: 401 });
  }
  let update;
  try {
    update = await request.json();
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }
  try {
    await handleTelegramUpdate(env, update, { botId, token, origin: new URL(request.url).origin });
  } catch (error) {
    await logAudit(env, "webhook.error", String(error?.message || error), "telegram");
  }
  return json({ ok: true });
}

async function handleApi(request, env, url, ctx) {
  await ensureSchema(env);
  const method = request.method.toUpperCase();
  const path = url.pathname;

  if (path === "/api/public/config" && method === "GET") {
    const settings = await getSettings(env);
    const tokenConfigured = Boolean(String(env.TELEGRAM_BOT_TOKEN || "").trim());
    const business = await env.DB.prepare(
      "SELECT 1 AS ok FROM business_connections WHERE is_enabled = 1 LIMIT 1"
    ).first();
    const botsOnline = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM bots WHERE status = 'online'"
    ).first();
    return json(
      {
        brand: settings.site_brand || "منشی",
        botUsername: settings.bot_username || "",
        tokenConfigured,
        businessConnected: tokenConfigured && Boolean(business),
        botsOnline: Number(botsOnline?.c || 0),
        secretary: settings.secretary_enabled === "1",
        demoMode: String(env.DEMO_MODE || "").trim() === "1",
        site: sitePublicSettings(settings),
      },
      200,
      // The landing strip only needs to be roughly live; a short edge cache
      // keeps anonymous visits from hitting D1 on every page view.
      { "cache-control": "public, max-age=15, stale-while-revalidate=30" }
    );
  }

  if (path === "/api/site/hit" && method === "POST") return trackSiteHit(request, env, url);
  if (path === "/api/site/lead" && method === "POST") return createSiteLead(request, env, url);

  if (path === "/api/auth/login" && method === "POST") return handleLogin(request, env, url);
  if (path === "/api/auth/session" && method === "GET") return handleSession(request, env);
  if (path === "/api/portal/login" && method === "POST") return handlePortalLogin(request, env, url);
  if (path === "/api/portal/session" && method === "GET") return handlePortalSession(request, env);
  if (path === "/api/portal/logout" && method === "POST") {
    return json({ ok: true }, 200, {
      "set-cookie": `${PORTAL_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    });
  }
  if (path === "/api/auth/logout" && method === "POST") {
    if (await isAuthed(request, env)) {
      await saveSettings(env, { session_epoch: randomHex(12) });
      await logAudit(env, "auth.logout", "خروج از پنل", clientIp(request));
    }
    return json({ ok: true }, 200, {
      "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    });
  }

  const webhookMatch = path.match(/^\/api\/tg\/([A-Za-z0-9_-]{8,128})$/);
  if (webhookMatch && method === "POST") return handleWebhook(request, env, webhookMatch[1]);

  if (path.startsWith("/api/portal/")) {
    const session = await portalAuthed(request, env);
    if (!session) {
      return json({ error: "unauthorized", message: "ابتدا وارد پنل مشتری شوید." }, 401);
    }
    if (method !== "GET" && method !== "HEAD") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) return json({ error: "forbidden_origin" }, 403);
    }
    return handlePortalApi(request, env, url, session);
  }

  if (path.startsWith("/api/admin/")) {
    const session = await isAuthed(request, env);
    if (!session) {
      return json({ error: "unauthorized", message: "ابتدا وارد شوید." }, 401);
    }
    if (method !== "GET" && method !== "HEAD") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) {
        return json({ error: "forbidden_origin" }, 403);
      }
      if (!isWriteAllowed(session)) {
        return json(
          { error: "read_only", message: "این حساب فقط اجازهٔ مشاهده دارد؛ برای تغییر با مدیر تماس بگیرید." },
          403
        );
      }
    }
    // Keep due sends moving on hosts without a cron trigger (Sites preview).
    // Backgrounded where the runtime supports it so a panel GET stays fast.
    const sweep = processDueBroadcastsLazily(env).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(sweep);
    else await sweep;
    return handleAdminApi(request, env, url, session);
  }

  return json({ error: "not_found" }, 404);
}



async function servePanel(request, env) {
  const assetUrl = new URL(request.url);
  assetUrl.pathname = "/admin.html";
  assetUrl.search = "";
  const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
  if (!asset.ok) {
    return new Response("پنل ساخته نشده است. ابتدا build بگیرید.", { status: 503 });
  }
  const headers = new Headers(asset.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store, max-age=0");
  headers.set("x-robots-tag", "noindex, nofollow, noarchive");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-frame-options", "DENY");
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", PANEL_CSP);
  return new Response(asset.body, { status: 200, headers });
}

async function servePortal(request, env) {
  const assetUrl = new URL(request.url);
  assetUrl.pathname = "/customer.html";
  assetUrl.search = "";
  const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
  if (!asset.ok) {
    return new Response("پنل مشتری ساخته نشده است. ابتدا build بگیرید.", { status: 503 });
  }
  const headers = new Headers(asset.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store, max-age=0");
  headers.set("x-robots-tag", "noindex, nofollow, noarchive");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-frame-options", "DENY");
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", PANEL_CSP);
  return new Response(asset.body, { status: 200, headers });
}

// Hashed build output can be cached forever; fonts for a week; documents must
// revalidate so a new deploy is picked up immediately.
const IMMUTABLE_ASSET = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/;

function withAssetCache(path, response) {
  if (!response || !response.ok) return response;
  const headers = new Headers(response.headers);
  if (IMMUTABLE_ASSET.test(path)) {
    headers.set("cache-control", "public, max-age=31536000, immutable");
  } else if (path.startsWith("/fonts/")) {
    headers.set("cache-control", "public, max-age=604800");
  } else if (path === "/" || path.endsWith(".html")) {
    headers.set("cache-control", "public, max-age=0, must-revalidate");
  } else {
    return response;
  }
  return new Response(response.body, { status: response.status, headers });
}

export default {
  // Cloudflare Cron Trigger (see wrangler.jsonc). Freebuff Sites has no cron, so
  // the dashboard also refreshes a stale connection lazily in adminOverview.
  async scheduled(event, env) {
    try {
      await ensureSchema(env);
      await processPendingBroadcasts(env);
      await refreshBusinessConnections(env, { notify: true });
      await saveSettings(env, { business_checked_at: String(Date.now()) });
    } catch (error) {
      await logAudit(env, "business.check_failed", String(error?.message || error), "cron");
    }
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path.startsWith("/api/")) {
        return await handleApi(request, env, url, ctx);
      }

      const panelSecret = (env.PANEL_SECRET || "").trim();
      if (panelSecret) {
        const panelPath = `/p/${panelSecret}`;
        if (path === panelPath || path === `${panelPath}/`) {
          return await servePanel(request, env);
        }
        const portalPath = `/u/${panelSecret}`;
        if (path === portalPath || path === `${portalPath}/`) {
          return await servePortal(request, env);
        }
        if (path === "/p" || path.startsWith("/p/")) {
          return new Response("Not found", { status: 404 });
        }
        if (path === "/u" || path.startsWith("/u/")) {
          return new Response("Not found", { status: 404 });
        }
      }

      if (
        path === "/admin.html" ||
        path === "/admin" ||
        path === "/panel" ||
        path === "/customer.html" ||
        path === "/customer"
      ) {
        return new Response("Not found", { status: 404 });
      }

      if (path === "/robots.txt" && (request.method === "GET" || request.method === "HEAD")) {
        return await serveRobots(url.origin);
      }
      if (path === "/sitemap.xml" && (request.method === "GET" || request.method === "HEAD")) {
        return await serveSitemap(env, url.origin);
      }
      if ((path === "/" || path === "/index.html") && (request.method === "GET" || request.method === "HEAD")) {
        return await serveSitePage(request, env, url.origin);
      }

      return withAssetCache(path, await env.ASSETS.fetch(request));
    } catch (error) {
      if (error instanceof ApiError) {
        return json({ error: "request_failed", message: error.message }, error.status);
      }
      console.error("worker error:", error?.stack || error?.message || error);
      return json(
        { error: "server_error", message: "خطای داخلی سرور. دوباره تلاش کنید." },
        500
      );
    }
  },
};
