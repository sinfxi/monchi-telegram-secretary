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
 *   ENGINE_TOKEN          secret shared with the local self-bot engine
 */

import { ensureSelfBotSchema, handleSelfBotRequest } from "./selfbot.js";
import { conciseText, isProtectedReply } from "./src/server/concise.js";
import { synthesizeOffline } from "./src/offlineTts.js";
import { cloneVoiceSelfHosted, synthesizeSelfHosted, selfHostedAvailable } from "./src/selfHostedClone.js";
import { convertVideoSelfHosted, selfHostedVideoAvailable } from "./src/selfHostedVideo.js";
import { generateSecret, otpauthUrl, verifyTotp } from "./src/totp.js";
import {
  CUSTOMER_PLANS,
  PLAN_MONTH_DAYS,
  RENEW_MONTHS,
  SALE_PLANS,
  monthKey,
  monthStart,
  planOf,
  planPriceOf,
  planQuote,
  planQuotes,
  saleAmount,
} from "./src/server/plans.js";
import {
  DEFAULT_WORK_HOURS,
  clockToMinutes,
  extractMedia,
  extractText,
  isWithinWorkHours,
  localTimeParts,
  renderTemplate,
  ruleKeywordScore,
} from "./src/server/text.js";
import {
  b64url,
  botTokenKey,
  botTokenMaterials,
  decoder,
  encoder,
  openToken,
  randomHex,
  safeEqual,
  sealToken,
  unb64url,
} from "./src/server/crypto.js";

const SESSION_MAX_AGE = 12 * 60 * 60; // seconds
const SESSION_COOKIE = "monchi_session";
const PORTAL_MAX_AGE = 7 * 24 * 60 * 60; // seconds
const PORTAL_COOKIE = "monchi_portal";
const CUSTOMER_STATUSES = ["active", "suspended", "expired"];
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
  "my_chat_member",
  "channel_post",
];

// The whole "receipt received" bot message. The owner can change it from the
// panel; {id} is replaced with the receipt number.
const RECEIPT_NOTE =
  "✅ رسید شما ثبت شد و برای مدیر ارسال شد.\n" +
  "کد پیگیری: #{id}\n" +
  "بعد از بررسی، نتیجه را همین‌جا اطلاع می‌دهیم.";
// The first version of this setting held only the last line. An empty value or
// that old line means "use the full default message".
const RECEIPT_NOTE_OLD = "بعد از بررسی، نتیجه را همین‌جا اطلاع می‌دهیم.";
// The message a buyer gets when the receipt could not reach the owner.
// {id} is the receipt number, {reason} says why it failed.
const RECEIPT_FAIL_NOTE =
  "✅ رسید شما ثبت شد، اما برای مدیر ارسال نشد{reason}.\n" +
  "کد پیگیری: #{id}";
function receiptTemplateOf(settings) {
  const raw = String(settings?.billing_receipt ?? "").trim();
  if (!raw || raw === RECEIPT_NOTE_OLD) return RECEIPT_NOTE;
  return raw;
}
function receiptFailTemplateOf(settings) {
  return String(settings?.billing_receipt_fail ?? "").trim() || RECEIPT_FAIL_NOTE;
}

const DEFAULTS = {
  secretary_enabled: "1",
  away_message:
    "سلام 👋 الان در دسترس نیستم.\nپیامتون ثبت شد و در اولین فرصت خودم پاسخ می‌دم.",
  ack_message: "پیامتون دریافت شد ✅\nبه‌زودی پاسخ می‌دم.",
  greeting_message:
    "سلام {name} 👋\nمن دستیار پاسخگویی هستم. هر سوالی داری همین‌جا بنویس؛ پیامت ثبت می‌شه و در اسرع وقت جواب می‌گیری.",
  // Wording for messages the bot cannot read (photo, voice, file, sticker...).
  // Empty means "stay silent", so nothing changes until the owner writes one.
  media_photo_message: "",
  media_video_message: "",
  media_voice_message: "",
  media_document_message: "",
  media_sticker_message: "",
  media_location_message: "",
  media_other_message: "",
  // "1" keeps media replies inside work hours only.
  media_reply_work_hours_only: "0",
  // Headline of the notice the owner gets when a message disappears.
  deleted_notice_text: "🗑 پیام حذف‌شده",
  // One ready answer per line; the panel shows them as chips in the composer.
  quick_replies: "",
  // One button per line: "label | https://link". Empty turns buttons off.
  reply_buttons: "",
  // Headline of the notice the owner gets when a message is edited.
  // Off by default: only a deleted message goes to the owner.
  edited_notice_text: "✏️ پیام ویرایش‌شده",
  feature_edited_notify: "0",
  timezone: "Asia/Tehran",
  // 0 keeps the owner's phone quiet; a deleted message still arrives below.
  notify_admin: "0",
  admin_chat_id: "",
  // Who the secretary answers: "all" (everyone except blocked contacts) or
  // "approved" (only contacts the owner approved in the panel or with /approve).
  reply_scope: "all",
  work_hours: JSON.stringify(DEFAULT_WORK_HOURS),
  bot_name: "منشی",
  bot_about: "منشی هوشمند پاسخگویی و مدیریت پیام‌ها",
  bot_description:
    "ربات منشی: پاسخ خودکار، ساعات کاری، قواعد پاسخ کلیدواژه‌ای و پنل مدیریت خصوصی.",
  bot_commands: JSON.stringify([
    { command: "start", description: "شروع و منوی اصلی" },
    { command: "help", description: "راهنمای کامل قابلیت‌ها" },
    { command: "id", description: "شناسهٔ تلگرام من" },
    { command: "subscribe", description: "تمدید اشتراک با f-coin" },
    { command: "redeem", description: "استفاده از کد هدیه" },
    { command: "fcoin", description: "موجودی f-coin" },
  ]),
  bot_menu_button: "commands",
  away_until: "0",
  webhook_secret: "",
  // Bot capability toggles (managed from the admin panel).
  feature_bio_clock: "0",
  bio_clock_last_run: "0",
  feature_welcome: "1",
  feature_auto_reply: "1",
  feature_work_hours: "1",
  feature_notify: "1",
  feature_commands: "1",
  feature_first_chat_ad: "0",
  // UX: shorter answers and a typing bubble keep the chat calm and fast.
  concise_mode: "1",
  typing_indicator: "1",
  admin_inbox_forward: "0",
  first_chat_ad_text: "سلام 👋 اگر می‌خواهی ربات منشی را رایگان امتحان کنی، همین‌جا شروع کن: https://fxi-nwpyz4.freebuff.site",
  main_bot_token: "",
  // Fallback handle for the site links and the panel until the token's own
  // getMe answer replaces it on connect.
  bot_username: "fxibot1_bot",
  session_epoch: "initial",
  // Bumped by the admin cache button; every isolate compares it before serving
  // a memoised value, so one clear reaches all of them within a few seconds.
  cache_epoch: "",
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
  portal_notice: "",
  site_announcement: "",
  site_announcement_link: "",
  site_announcement_enabled: "0",
  site_maintenance: "0",
  site_maintenance_text: "سایت موقتاً در حال به‌روزرسانی است. لطفاً کمی بعد سر بزنید.",
  // Homepage slider slides stored as a JSON array (owner panel → مدیریت سایت).
  // Empty means "use the built-in starter slides".
  site_slides: "",
  // Server control (admin panel → وضعیت سرور). Maintenance pauses message
  // processing and background jobs; outbound pause only stops the retry queue.
  server_maintenance: "0",
  server_pause_outbound: "0",
  server_cron_at: "0",
  server_cron_last_ms: "0",
  server_cron_error: "",
  // Last tick that ran the heavy background jobs (health, billing, backup...).
  server_heavy_at: "0",
  site_analytics: "1",
  // Billing and subscription lifecycle. The owner edits these from the panel;
  // they are never exposed as secrets because they are meant to be paid to.
  billing_card: "",
  billing_holder: "",
  billing_note: "پس از واریز، کد پیگیری یا ۴ رقم آخر کارت را اینجا ثبت کنید تا فاکتور تأیید شود.",
  billing_support: "@IM_sinafxi",
  billing_receipt: RECEIPT_NOTE,
  billing_receipt_fail: RECEIPT_FAIL_NOTE,
  trial_days: "30",
  referral_bonus_days: "30",
  billing_checked_at: "0",
  // The owner sets every plan price and discount from the panel. An empty
  // price means "use the catalogue default in src/server/plans.js".
  plan_price_starter: "",
  plan_price_pro: "",
  plan_price_business: "",
  plan_price_agency: "",
  plan_discount_starter: "0",
  plan_discount_pro: "0",
  plan_discount_business: "0",
  plan_discount_agency: "0",
  // Hard subscription gate: no active plan means no automated answer at all,
  // even when the account is wired to Telegram Business / Chat Automation.
  subscription_enforcement: "1",
  subscription_notice: "1",
  feature_tts: "1",
  feature_video_note: "1",
  tts_voice: "en-US-AvaMultilingualNeural",
  tts_speed: "0",
  tts_pitch: "0",
  tts_gender: "female",
  voice_clone_url: "",
  voice_clone_key: "",
  video_convert_url: "",
  video_convert_key: "",
  tts_style: "friendly",
  // Chat hygiene: leave groups/channels the bot has not seen a message in for
  // a while. "preview" only reports, "auto" runs once a day from the jobs.
  cleanup_enabled: "0",
  cleanup_mode: "preview",
  cleanup_scope: "both",
  cleanup_days: "30",
  cleanup_last_run: "0",
  // Engagement helpers.
  feature_cooldown: "1",
  reply_cooldown_sec: "15",
  feature_auto_tag: "1",
  auto_tag_rules: "",
  feature_lead_capture: "1",
  feature_urgent: "1",
  urgent_keywords: "شکایت, فوری, تخلف, بازگشت وجه, urgent",
  // Keyword auto-delete: every group/channel message (and Business chat
  // message) that contains one of these words is removed as soon as it lands,
  // whether the sender is online or not.
  feature_keyword_delete: "1",
  delete_keywords: "",
  feature_deleted_notify: "1",
  feature_followup: "0",
  followup_hours: "24",
  followup_text: "سلام 👋 پیام شما را دیدم. اگر هنوز پاسخ می‌خواهید، همین‌جا بنویسید.",
  feature_holidays: "0",
  holiday_dates: "",
  notify_quiet_hours: "0",
  quiet_from: "23:00",
  quiet_to: "08:00",
  feature_digest: "0",
  digest_hour: "21",
  digest_last_run: "0",
  feature_checked_at: "0",
  // AI assistant: any conversation no keyword rule covers is answered by a
  // chat model. The key stays in Secrets (AI_API_KEY / OPENAI_API_KEY).
  ai_enabled: "0",
  ai_model: "gpt-4o-mini",
  ai_system_prompt:
    "تو دستیار پاسخگویی فارسی‌زبان هستی. کوتاه، محترمانه و دقیق جواب بده و از خودت اطلاعات نساز؛ اگر چیزی را نمی‌دانی بگو در اولین فرصت خودم پاسخ می‌دهم.",
  ai_max_chars: "600",
  ai_history: "6",
};

// Ready-made Persian rule packs so a new customer sees the bot work in the
// first minute instead of writing every answer from scratch.
const RULE_PACKS = {
  clinic: {
    title: "کلینیک و مطب",
    rules: [
      { name: "ساعت کاری", keywords: "ساعت, ساعت کاری, باز هستید, تعطیل", reply: "ساعات کاری ما: شنبه تا چهارشنبه ۹ تا ۱۷ و پنجشنبه ۹ تا ۱۳. برای مراجعه، لطفاً از قبل هماهنگ کنید." },
      { name: "آدرس", keywords: "آدرس, کجا, نشانی, موقعیت", reply: "آدرس مطب را اینجا بنویسید و در صورت نیاز لینک موقعیت را بفرستید." },
      { name: "نوبت", keywords: "نوبت, وقت, رزرو, appointment", reply: "برای گرفتن نوبت، نام و شماره تماس خودتان را بفرستید؛ همکاران ما در اولین فرصت هماهنگ می‌کنند." },
      { name: "تعرفه", keywords: "قیمت, تعرفه, هزینه, ویزیت", reply: "تعرفهٔ ویزیت را اینجا بنویسید. برای خدمات تخصصی، بعد از بررسی وضعیت، هزینهٔ دقیق اعلام می‌شود." },
      { name: "بیمه", keywords: "بیمه, دفترچه, تکمیلی", reply: "برای اطلاع از پوشش بیمه‌ای، نوع بیمهٔ خود را بنویسید تا راهنمایی کنیم." },
    ],
  },
  shop: {
    title: "فروشگاه",
    rules: [
      { name: "ارسال", keywords: "ارسال, پست, تیپاکس, چند روز", reply: "سفارش‌ها هر روز کاری ارسال می‌شوند؛ زمان تحویل بین ۲ تا ۴ روز کاری است." },
      { name: "پرداخت", keywords: "پرداخت, کارت به کارت, درگاه, علی الحساب", reply: "پرداخت پس از تأیید سفارش انجام می‌شود؛ لینک یا شمارهٔ کارت توسط همکاران ارسال می‌شود." },
      { name: "موجودی", keywords: "موجود, موجودی, رنگ, سایز", reply: "برای بررسی موجودی، نام محصول و رنگ/سایز مورد نظر را بفرستید." },
      { name: "مرجوعی", keywords: "مرجوع, بازگشت, تعویض, خراب", reply: "تا ۷ روز پس از دریافت، در صورت سالم بودن بسته‌بندی امکان تعویض وجود دارد. عکس محصول را بفرستید." },
      { name: "تخفیف", keywords: "تخفیف, کد, کوپن, حراج", reply: "تخفیف‌های فعال در کانال ما اعلام می‌شود؛ کد تخفیف را همین‌جا بفرستید تا بررسی شود." },
    ],
  },
  education: {
    title: "آموزشگاه",
    rules: [
      { name: "دوره‌ها", keywords: "دوره, کلاس, آموزش, ثبت نام", reply: "دوره‌های فعال و شروع ترم را اینجا بنویسید؛ برای مشاورهٔ رایگان نام و شماره بفرستید." },
      { name: "شهریه", keywords: "شهریه, قیمت, هزینه, اقساط", reply: "شهریه هر دوره را اینجا بنویسید. امکان پرداخت اقساطی هم وجود دارد." },
      { name: "مدرک", keywords: "مدرک, گواهی, Certificate", reply: "در پایان دوره، گواهی معتبر پایان دوره صادر می‌شود." },
      { name: "کلاس آنلاین", keywords: "آنلاین, حضوری, ضبط", reply: "کلاس‌ها هم حضوری و هم آنلاین برگزار می‌شوند و فایل ضبط‌شده در اختیار شما قرار می‌گیرد." },
      { name: "مشاوره", keywords: "مشاوره, تعیین سطح, مشاور", reply: "برای مشاوره و تعیین سطح، نام، سن و هدف خود را بنویسید تا همکاران تماس بگیرند." },
    ],
  },
  services: {
    title: "خدمات و تعمیرات",
    rules: [
      { name: "هزینه", keywords: "هزینه, قیمت, نرخ, چند", reply: "هزینه بعد از بررسی و بازدید مشخص می‌شود؛ بازدید اولیه رایگان است." },
      { name: "زمان انجام", keywords: "چقدر طول, زمان, کی آماده, تحویل", reply: "زمان انجام کار معمولاً ۱ تا ۳ روز کاری است و پس از بررسی دقیق اعلام می‌شود." },
      { name: "گارانتی", keywords: "گارانتی, ضمانت, تعهد", reply: "خدمات انجام‌شده تا ۳ ماه گارانتی دارند؛ در صورت مشکل همان‌جا پیام بدهید." },
      { name: "مراجعه", keywords: "مراجعه, آدرس, کجا, حضور", reply: "آدرس کارگاه/دفتر را اینجا بنویسید و برای هماهنگی زمان، نام و شماره بفرستید." },
      { name: "فوری", keywords: "فوری, اضطراری, امروز", reply: "برای کار فوری، شماره تماس خود را بفرستید؛ در سریع‌ترین زمان هماهنگ می‌کنیم." },
    ],
  },
};

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS contacts (
    chat_id INTEGER NOT NULL,
    bot_id TEXT NOT NULL DEFAULT 'main',
    business_connection_id TEXT NOT NULL DEFAULT '',
    username TEXT,
    first_name TEXT,
    last_name TEXT,
    msg_count INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    last_away_at INTEGER NOT NULL DEFAULT 0,
    last_ack_at INTEGER NOT NULL DEFAULT 0,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    avatar_file_id TEXT NOT NULL DEFAULT '',
    avatar_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, bot_id, business_connection_id)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    direction TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT,
    rule_id INTEGER,
    business_connection_id TEXT,
    bot_id TEXT NOT NULL DEFAULT 'main',
    media_type TEXT NOT NULL DEFAULT 'text',
    media_file_id TEXT,
    media_mime TEXT,
    media_name TEXT,
    tg_message_id INTEGER,
    created_at INTEGER NOT NULL
  )`,
  // A chat that pressed the voice button waits for its text here. The row is
  // deleted on the first plain message, so the wait lasts one message only.
  `CREATE TABLE IF NOT EXISTS voice_wait (
    chat_id TEXT NOT NULL,
    bot_id TEXT NOT NULL DEFAULT 'main',
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, bot_id)
  )`,
  `CREATE TABLE IF NOT EXISTS business_connections (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    user_chat_id INTEGER,
    user_name TEXT,
    username TEXT,
    bot_id TEXT NOT NULL DEFAULT 'main',
    customer_id INTEGER NOT NULL DEFAULT 0,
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
    connect_code TEXT NOT NULL DEFAULT '',
    owner_telegram_id INTEGER NOT NULL DEFAULT 0,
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
  `CREATE TABLE IF NOT EXISTS main_bot_users (
    chat_id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    settings_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL DEFAULT '',
    token_enc TEXT NOT NULL,
    base_url TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 100,
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    last_checked_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    months INTEGER NOT NULL DEFAULT 1,
    amount INTEGER NOT NULL DEFAULT 0,
    discount_code TEXT NOT NULL DEFAULT '',
    discount_amount INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    method TEXT NOT NULL DEFAULT 'card',
    reference TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    paid_at INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id TEXT NOT NULL DEFAULT 'main',
    chat_id INTEGER NOT NULL,
    telegram_user_id INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    plan TEXT NOT NULL DEFAULT 'pro',
    months INTEGER NOT NULL DEFAULT 1,
    amount INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft',
    receipt_file_id TEXT NOT NULL DEFAULT '',
    receipt_type TEXT NOT NULL DEFAULT '',
    customer_id INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_chat ON sales(chat_id, status)`,
  `CREATE TABLE IF NOT EXISTS receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id TEXT NOT NULL DEFAULT 'main',
    chat_id INTEGER NOT NULL,
    telegram_user_id INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    file_id TEXT NOT NULL,
    file_type TEXT NOT NULL DEFAULT 'photo',
    caption TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'chat',
    business_connection_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    admin_note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    reviewed_at INTEGER NOT NULL DEFAULT 0,
    reviewed_by TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS idx_receipts_status ON receipts(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_receipts_chat ON receipts(chat_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS customer_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'agent',
    pass_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_login INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS notice_log (
    customer_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    period_key TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY (customer_id, kind, period_key)
  )`,
  `CREATE TABLE IF NOT EXISTS referrals (
    referrer_chat_id INTEGER NOT NULL,
    referred_chat_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (referrer_chat_id, referred_chat_id)
  )`,
  `CREATE TABLE IF NOT EXISTS gift_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    amount INTEGER NOT NULL DEFAULT 0,
    used_by TEXT,
    used_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS coin_balances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    reason TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS blocked_chats (
    chat_id TEXT PRIMARY KEY,
    blocked_by TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS welcome_messages (
    chat_id INTEGER PRIMARY KEY,
    text TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS discounts (
    code TEXT PRIMARY KEY,
    percent INTEGER NOT NULL DEFAULT 10,
    max_uses INTEGER NOT NULL DEFAULT 0,
    uses INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id TEXT NOT NULL DEFAULT 'main',
    chat_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'group',
    username TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    auto_leave INTEGER NOT NULL DEFAULT 1,
    last_activity_at INTEGER NOT NULL,
    added_at INTEGER NOT NULL,
    left_at INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_chats_unique ON bot_chats(bot_id, chat_id)`,
  `CREATE INDEX IF NOT EXISTS idx_bot_chats_stale ON bot_chats(bot_id, status, last_activity_at)`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_customer_users_tenant ON customer_users(customer_id)`,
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
  `CREATE INDEX IF NOT EXISTS idx_messages_dir_created ON messages(direction, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_bot_created ON messages(bot_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_action ON audit(action, id)`,
  `CREATE INDEX IF NOT EXISTS idx_processed_created ON processed_updates(created_at)`,
  `CREATE TABLE IF NOT EXISTS outbound_retry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id TEXT NOT NULL DEFAULT 'main',
    method TEXT NOT NULL,
    payload TEXT NOT NULL,
    chat_id INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    last_error TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_outbound_due ON outbound_retry(state, next_attempt_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_hook ON bots(hook_secret)`,
  `CREATE TABLE IF NOT EXISTS voice_clones (
    chat_id TEXT NOT NULL,
    bot_id TEXT NOT NULL DEFAULT 'main',
    clone_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'en',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, bot_id)
  )`,
  `CREATE TABLE IF NOT EXISTS voice_usage (
    chat_id TEXT NOT NULL,
    bot_id TEXT NOT NULL DEFAULT 'main',
    robot_used INTEGER NOT NULL DEFAULT 0,
    own_used INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, bot_id)
  )`,
  `CREATE TABLE IF NOT EXISTS conversions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    chat_id TEXT NOT NULL DEFAULT '',
    bot_id TEXT NOT NULL DEFAULT 'main',
    detail TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_conversions_created ON conversions(created_at)`,
];

let schemaReady = null;

const SCHEMA_VERSION = "2026-12-19-v1";

async function ensureSchema(env) {
  if (!env.DB) throw new ApiError(500, "اتصال دیتابیس (D1) تنظیم نشده است.");
  if (!schemaReady) {
    schemaReady = (async () => {
      // A cold isolate used to replay every schema, PRAGMA and settings seed
      // statement. When the stored version matches this build, one row read
      // is enough. Bump SCHEMA_VERSION whenever the schema below changes.
      try {
        const row = await env.DB.prepare(
          "SELECT value FROM settings WHERE key = 'schema_version'"
        ).first();
        if (String(row?.value || "") === SCHEMA_VERSION) return;
      } catch {
        /* first boot: the settings table does not exist yet */
      }
      await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
      // A gift_codes table made by an older build has no id and no used_by, so
      // the panel list and /start gift links fail on it. Repair it once here.
      await ensureGiftCodeShape(env);
      await ensureCoinBalanceShape(env);
      await ensureWelcomeMessageShape(env);
      await ensureContactShape(env);
      // One PRAGMA per table instead of one per column: a cold isolate repairs
      // the schema in a couple of round-trips, not thirty.
      await ensureColumns(env, {
        contacts: [
          ["business_connection_id", "TEXT"],
          ["last_media_at", "INTEGER"],
          ["bot_id", "TEXT NOT NULL DEFAULT 'main'"],
          ["tags", "TEXT NOT NULL DEFAULT ''"],
          ["note", "TEXT NOT NULL DEFAULT ''"],
          ["last_followup_at", "INTEGER NOT NULL DEFAULT 0"],
        ],
        messages: [
          ["business_connection_id", "TEXT"],
          ["media_type", "TEXT NOT NULL DEFAULT 'text'"],
          ["media_file_id", "TEXT"],
          ["media_mime", "TEXT"],
          ["media_name", "TEXT"],
          ["tg_message_id", "INTEGER"],
          ["deleted_by_bot", "INTEGER NOT NULL DEFAULT 0"],
          ["bot_id", "TEXT NOT NULL DEFAULT 'main'"],
        ],
        business_connections: [
          ["bot_id", "TEXT NOT NULL DEFAULT 'main'"],
          ["customer_id", "INTEGER NOT NULL DEFAULT 0"],
          ["last_checked_at", "INTEGER NOT NULL DEFAULT 0"],
          ["check_error", "TEXT NOT NULL DEFAULT ''"],
        ],
        bots: [
          ["customer_id", "INTEGER NOT NULL DEFAULT 0"],
          ["health_alerted_at", "INTEGER NOT NULL DEFAULT 0"],
          ["connect_code", "TEXT NOT NULL DEFAULT ''"],
          ["owner_telegram_id", "INTEGER NOT NULL DEFAULT 0"],
        ],
        customers: [
          ["telegram_chat_id", "TEXT NOT NULL DEFAULT ''"],
          ["reset_code", "TEXT NOT NULL DEFAULT ''"],
          ["reset_expires", "INTEGER NOT NULL DEFAULT 0"],
          ["notify_telegram", "INTEGER NOT NULL DEFAULT 0"],
          ["referral_code", "TEXT NOT NULL DEFAULT ''"],
          ["referred_by", "INTEGER NOT NULL DEFAULT 0"],
          ["referral_rewarded", "INTEGER NOT NULL DEFAULT 0"],
          ["message_limit", "INTEGER NOT NULL DEFAULT 0"],
          ["parent_id", "INTEGER NOT NULL DEFAULT 0"],
        ],
        customer_users: [["session_epoch", "INTEGER NOT NULL DEFAULT 0"]],
        rules: [
          ["bot_id", "TEXT NOT NULL DEFAULT 'main'"],
          ["window_from", "TEXT NOT NULL DEFAULT ''"],
          ["window_to", "TEXT NOT NULL DEFAULT ''"],
          ["regex_flags", "TEXT NOT NULL DEFAULT 'i'"],
        ],
        audit: [["admin_user", "TEXT NOT NULL DEFAULT 'admin'"]],
        broadcasts: [["attempts", "INTEGER NOT NULL DEFAULT 0"]],
      });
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
      // Who may be answered is stored on the contact itself. Set while a
      // Telegram profile fetch is still in flight, so the panel can show a
      // placeholder name as "pending" instead of a real one. A gift code may
      // carry subscription days (and the plan they land on) instead of F-coin.
      await ensureColumns(env, {
        contacts: [
          ["approved", "INTEGER NOT NULL DEFAULT 0"],
          ["profile_pending", "INTEGER NOT NULL DEFAULT 0"],
          ["avatar_file_id", "TEXT NOT NULL DEFAULT ''"],
          ["avatar_at", "INTEGER NOT NULL DEFAULT 0"],
        ],
        gift_codes: [
          ["days", "INTEGER NOT NULL DEFAULT 0"],
          ["plan", "TEXT NOT NULL DEFAULT 'pro'"],
        ],
      });
      // The free signup used to be 7 days; it is one month now. A stored
      // shorter value is raised once, then the panel keeps control (1–30 days).
      const migrated = await env.DB.prepare(
        "SELECT value FROM settings WHERE key = 'free_month_migrated'"
      ).first();
      if (!migrated) {
        await env.DB.prepare(
          "UPDATE settings SET value = '30', updated_at = ? WHERE key = 'trial_days' AND CAST(value AS INTEGER) < 30"
        )
          .bind(Date.now())
          .run();
        await env.DB.prepare(
          "INSERT OR IGNORE INTO settings(key, value, updated_at) VALUES ('free_month_migrated', '1', ?)"
        )
          .bind(Date.now())
          .run();
      }
      await env.DB.prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES ('schema_version', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
        .bind(SCHEMA_VERSION, Date.now())
        .run();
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

// Same check for a group of columns: every table's PRAGMA runs in parallel and
// all missing columns are added in one batch. Used by ensureSchema on cold start.

async function ensureContactShape(env) {
  const { results } = await env.DB.prepare("PRAGMA table_info(contacts)").all();
  const columns = new Set((results || []).map((row) => row.name));
  if (!columns.size) return;
  const pkCols = (results || []).filter((row) => Number(row.pk || 0) > 0).map((row) => row.name);
  if (pkCols.includes("bot_id") && pkCols.includes("business_connection_id")) return;
  const legacy = `contacts_legacy_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  try {
    await env.DB.prepare(`ALTER TABLE contacts RENAME TO ${legacy}`).run();
  } catch {
    /* already renamed by an earlier run */
  }
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS contacts (
      chat_id INTEGER NOT NULL,
      bot_id TEXT NOT NULL DEFAULT 'main',
      business_connection_id TEXT NOT NULL DEFAULT '',
      username TEXT,
      first_name TEXT,
      last_name TEXT,
      msg_count INTEGER NOT NULL DEFAULT 0,
      unread INTEGER NOT NULL DEFAULT 0,
      blocked INTEGER NOT NULL DEFAULT 0,
      last_away_at INTEGER NOT NULL DEFAULT 0,
      last_ack_at INTEGER NOT NULL DEFAULT 0,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      avatar_file_id TEXT NOT NULL DEFAULT '',
      avatar_at INTEGER NOT NULL DEFAULT 0,
      tags TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      last_media_at INTEGER NOT NULL DEFAULT 0,
      last_followup_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (chat_id, bot_id, business_connection_id)
    ) WITHOUT ROWID`
  ).run();
  const has = (name) => columns.has(name);
  const pick = (name, fallback) => (has(name) ? name : fallback);
  const botExpr = has("bot_id") ? "COALESCE(NULLIF(bot_id, ''), 'main')" : "'main'";
  const businessExpr = has("business_connection_id") ? "COALESCE(business_connection_id, '')" : "''";
  const msgExpr = has("msg_count") ? "COALESCE(msg_count, 0)" : "0";
  const unreadExpr = has("unread") ? "COALESCE(unread, 0)" : "0";
  const blockedExpr = has("blocked") ? "COALESCE(blocked, 0)" : "0";
  const awayExpr = has("last_away_at") ? "COALESCE(last_away_at, 0)" : "0";
  const ackExpr = has("last_ack_at") ? "COALESCE(last_ack_at, 0)" : "0";
  const firstSeenExpr = has("first_seen") ? "COALESCE(first_seen, 0)" : "0";
  const lastSeenExpr = has("last_seen") ? "COALESCE(last_seen, 0)" : "0";
  const avatarFileExpr = has("avatar_file_id") ? "COALESCE(avatar_file_id, '')" : "''";
  const avatarAtExpr = has("avatar_at") ? "COALESCE(avatar_at, 0)" : "0";
  const tagsExpr = has("tags") ? "COALESCE(tags, '')" : "''";
  const noteExpr = has("note") ? "COALESCE(note, '')" : "''";
  const mediaExpr = has("last_media_at") ? "COALESCE(last_media_at, 0)" : "0";
  const followupExpr = has("last_followup_at") ? "COALESCE(last_followup_at, 0)" : "0";
  try {
    await env.DB.prepare(
      `INSERT INTO contacts(
         chat_id, bot_id, business_connection_id, username, first_name, last_name,
         msg_count, unread, blocked, last_away_at, last_ack_at, first_seen, last_seen,
         avatar_file_id, avatar_at, tags, note, last_media_at, last_followup_at
       )
       SELECT chat_id,
              ${botExpr},
              ${businessExpr},
              ${pick("username", "NULL")},
              ${pick("first_name", "NULL")},
              ${pick("last_name", "NULL")},
              ${msgExpr},
              ${unreadExpr},
              ${blockedExpr},
              ${awayExpr},
              ${ackExpr},
              ${firstSeenExpr},
              ${lastSeenExpr},
              ${avatarFileExpr},
              ${avatarAtExpr},
              ${tagsExpr},
              ${noteExpr},
              ${mediaExpr},
              ${followupExpr}
       FROM ${legacy}`
    ).run();
  } catch (e) {
    console.error("ensureContactShape insert failed:", e?.message || e);
  }
}

async function ensureColumns(env, specs) {
  const tables = Object.keys(specs);
  const infos = await Promise.all(
    tables.map((table) => env.DB.prepare(`PRAGMA table_info(${table})`).all())
  );
  const alters = [];
  tables.forEach((table, index) => {
    const existing = new Set((infos[index]?.results || []).map((row) => row.name));
    for (const [column, type] of specs[table]) {
      // Table and column names come only from the fixed maps above, never input.
      if (!/^[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(column)) continue;
      if (!/^(TEXT|INTEGER|REAL)(\s+(NOT NULL\s+)?DEFAULT\s+('([^']*)'|-?\d+))?$/.test(type)) continue;
      if (!existing.has(column)) {
        alters.push(env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`));
      }
    }
  });
  if (alters.length) await env.DB.batch(alters);
}

async function ensureGiftCodeShape(env) {
  const { results } = await env.DB.prepare("PRAGMA table_info(gift_codes)").all();
  const columns = new Set((results || []).map((row) => row.name));
  if (columns.has("id") && columns.has("used_by")) return;
  // Keep the old table under a dated name instead of dropping it.
  const legacy = `gift_codes_legacy_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  const pick = (name, fallback) => (columns.has(name) ? name : fallback);
  const usedExpr = columns.has("used_by")
    ? "used_by"
    : columns.has("uses")
      ? "CASE WHEN COALESCE(uses, 0) > 0 THEN 'legacy' ELSE NULL END"
      : "NULL";
  try {
    await env.DB.prepare(`ALTER TABLE gift_codes RENAME TO ${legacy}`).run();
  } catch {
    /* already renamed by an earlier run */
  }
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS gift_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      days INTEGER NOT NULL DEFAULT 0,
      plan TEXT NOT NULL DEFAULT 'pro',
      used_by TEXT,
      used_at INTEGER,
      created_at INTEGER NOT NULL
    )`
  ).run();
  try {
    await env.DB.prepare(
      `INSERT INTO gift_codes(code, amount, days, plan, used_by, used_at, created_at)
       SELECT code, COALESCE(amount, 0), COALESCE(${pick("days", "0")}, 0), COALESCE(${pick("plan", "'pro'")}, 'pro'),
              ${usedExpr}, ${pick("used_at", "NULL")}, COALESCE(created_at, 0)
       FROM ${legacy}`
    ).run();
  } catch {
    /* the old table had no rows worth moving */
  }
}

// An older build made these two tables with another shape, so /fcoin, /subscribe,
// the coin gift codes, the portal billing tab and /welcome all failed on them.
// Keep the old table under a dated name instead of dropping it, then make the
// shape that the code uses.
async function ensureCoinBalanceShape(env) {
  const { results } = await env.DB.prepare("PRAGMA table_info(coin_balances)").all();
  const columns = new Set((results || []).map((row) => row.name));
  if (columns.has("chat_id") && columns.has("amount")) return;
  const legacy = `coin_balances_legacy_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  const ownerExpr = columns.has("chat_id") ? "chat_id" : columns.has("owner") ? "owner" : "NULL";
  const balanceExpr = columns.has("amount") ? "amount" : columns.has("balance") ? "balance" : "0";
  const createdExpr = columns.has("created_at")
    ? "created_at"
    : columns.has("updated_at")
      ? "updated_at"
      : "0";
  try {
    await env.DB.prepare(`ALTER TABLE coin_balances RENAME TO ${legacy}`).run();
  } catch {
    /* already renamed by an earlier run */
  }
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS coin_balances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      reason TEXT,
      created_at INTEGER NOT NULL
    )`
  ).run();
  try {
    await env.DB.prepare(
      `INSERT INTO coin_balances(chat_id, amount, reason, created_at)
       SELECT CAST(${ownerExpr} AS INTEGER), CAST(${balanceExpr} AS INTEGER), 'legacy',
              COALESCE(${createdExpr}, 0)
       FROM ${legacy}
       WHERE CAST(${ownerExpr} AS INTEGER) > 0 AND CAST(${balanceExpr} AS INTEGER) > 0`
    ).run();
  } catch {
    /* the old table had no rows worth moving */
  }
}

async function ensureWelcomeMessageShape(env) {
  const { results } = await env.DB.prepare("PRAGMA table_info(welcome_messages)").all();
  const columns = new Set((results || []).map((row) => row.name));
  if (columns.has("chat_id")) return;
  const legacy = `welcome_messages_legacy_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  try {
    await env.DB.prepare(`ALTER TABLE welcome_messages RENAME TO ${legacy}`).run();
  } catch {
    /* already renamed by an earlier run */
  }
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS welcome_messages (
      chat_id INTEGER PRIMARY KEY,
      text TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`
  ).run();
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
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

async function createPortalSession(env, customer, operator = null) {
  const payload = b64url(
    encoder.encode(
      JSON.stringify({
        exp: Date.now() + PORTAL_MAX_AGE * 1000,
        n: randomHex(8),
        c: Number(customer.id),
        u: operator ? operator.username : customer.username,
        e: Number(customer.session_epoch || 0),
        r: "customer",
        o: operator ? Number(operator.id) : 0,
        oe: operator ? Number(operator.session_epoch || 0) : 0,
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
    // A suspended account loses access at once. An expired one may still sign in
    // so it can pay and renew from the portal instead of contacting support.
    if (!customer || customer.status === "suspended") return null;
    if (Number(data.e) !== Number(customer.session_epoch || 0)) return null;
    let operator = {
      id: 0,
      username: customer.username,
      name: customer.name || customer.username,
      role: "owner",
    };
    if (Number(data.o) > 0) {
      const row = await env.DB.prepare(
        "SELECT * FROM customer_users WHERE id = ? AND customer_id = ?"
      )
        .bind(Number(data.o), Number(customer.id))
        .first();
      if (!row) return null;
      if (Number(data.oe ?? 0) !== Number(row.session_epoch || 0)) return null;
      operator = {
        id: Number(row.id),
        username: row.username,
        name: row.name || row.username,
        role: row.role === "viewer" ? "viewer" : "agent",
      };
    }
    const expired =
      Number(customer.expires_at || 0) > 0 && Number(customer.expires_at) < Date.now();
    return {
      customerId: Number(customer.id),
      username: operator.username,
      role: operator.role,
      operator,
      customer,
      expired,
    };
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
    request.headers.get("cf-connecting-ip")?.trim() ||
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

// The landing-page status strip is polled by every visitor, yet its answer is
// identical for all of them. Cloudflare's Cache API keeps it at the edge; on
// runtimes without it (the local preview) this is a transparent no-op.
function edgeCacheStore() {
  try {
    return typeof caches !== "undefined" && caches.default ? caches.default : null;
  } catch {
    return null;
  }
}

// Per-isolate memo of the anonymous JSON. It is the layer that always works,
// while the platform Cache API is only an added hop that may refuse these URLs.
const edgeJsonMemo = new Map();
const EDGE_JSON_MAX_ENTRIES = 32;

async function edgeCachedJson(env, request, ctx, ttlSeconds, build) {
  const url = new URL(request.url);
  const ttlMs = ttlSeconds * 1000;
  const now = Date.now();
  const epoch = await getCacheEpoch(env);
  const memo = edgeJsonMemo.get(url.pathname);
  if (memo && memo.epoch === epoch && now - memo.at < ttlMs) return memo.response.clone();

  // The Cache API is best effort: on hosts that reject it, the request must
  // still be answered from the database instead of failing.
  const store = edgeCacheStore();
  const key = store ? new Request(`${url.origin}${url.pathname}`, { method: "GET" }) : null;
  if (store) {
    try {
      const hit = await store.match(key);
      if (hit) {
        // A response stamped with an older epoch is from before the last clear.
        if ((hit.headers.get("x-cache-epoch") || "") === epoch) return hit;
        await store.delete(key);
      }
    } catch {
      /* fall through to a fresh answer */
    }
  }

  const response = json(await build(), 200, {
    "cache-control": `public, max-age=${ttlSeconds}, stale-while-revalidate=${ttlSeconds * 2}`,
    "x-cache-epoch": epoch,
  });
  if (edgeJsonMemo.size > EDGE_JSON_MAX_ENTRIES) edgeJsonMemo.clear();
  edgeJsonMemo.set(url.pathname, { at: now, epoch, response: response.clone() });
  if (store) {
    try {
      const put = store.put(key, response.clone());
      if (ctx?.waitUntil) ctx.waitUntil(Promise.resolve(put).catch(() => {}));
    } catch {
      /* caching is optional */
    }
  }
  return response;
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

const SETTINGS_CACHE_TTL_MS = 5000;
let settingsCache = null;
// Health guardian (cron + /healthz): how long to wait before re-alerting about
// an already-unhealthy bot, and how many pending webhook updates count as a
// backlog worth paging the admin about.
const HEALTH_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
// Cron runs every minute, but jobs that scan or write many rows run every five
// minutes to keep D1 reads inside the free tier. A small margin keeps the
// cadence at five minutes even when a tick starts a few seconds late.
const HEAVY_JOB_INTERVAL_MS = 4.5 * 60 * 1000;
const HEALTH_PENDING_BACKLOG_THRESHOLD = 25;
const HEALTH_REPAIR_COOLDOWN_MS = 5 * 60 * 1000;
// Per-bot overrides and the resolved main token change rarely; short caches keep
// those D1 reads off the per-message path and every save clears them.
const BOT_SETTINGS_CACHE_TTL_MS = 5000;
let botSettingsCache = new Map();
const BOT_TOKEN_CACHE_TTL_MS = 30000;
let botTokenCache = null;
// The clear button stores a new epoch in D1. Each isolate re-reads it at most
// every few seconds and drops any memo stamped with an older value, so one
// clear reaches every isolate without a D1 read on every cached request.
const CACHE_EPOCH_TTL_MS = 3000;
let cacheEpoch = null;
// The admin server page reports how long this worker isolate has been alive.
const BOOTED_AT = Date.now();

async function getCacheEpoch(env) {
  const now = Date.now();
  if (cacheEpoch && cacheEpoch.db === env.DB && now - cacheEpoch.at < CACHE_EPOCH_TTL_MS) {
    return cacheEpoch.value;
  }
  let value = "";
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'cache_epoch'").first();
    value = String(row?.value || "");
  } catch {
    value = "";
  }
  cacheEpoch = { db: env.DB, at: now, value };
  return value;
}

async function resolveMainBotToken(env) {
  const now = Date.now();
  const cachedToken = botTokenCache;
  if (cachedToken && cachedToken.db === env.DB && now - cachedToken.at < BOT_TOKEN_CACHE_TTL_MS) {
    if (cachedToken.epoch === (await getCacheEpoch(env))) return cachedToken.value;
  }
  let token = "";
  try {
    const settings = await getSettingsCached(env);
    token = String(settings.main_bot_token || "").trim();
  } catch {}
  if (!token) token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  botTokenCache = { db: env.DB, at: now, value: token, epoch: await getCacheEpoch(env) };
  return token;
}

// A single panel request reads the settings a dozen times (overview, billing
// jobs, feature jobs, health). Each read was a full table scan. A very short
// memo collapses them, and saveSettings clears it, so a saved value is never
// older than the request that wrote it. The caller gets a copy: some helpers
// set a field on the object they receive.
const SETTINGS_MEMO_MS = 100;
let settingsMemo = { db: null, at: 0, value: null };

function clearSettingsMemo() {
  settingsMemo = { db: null, at: 0, value: null };
}

async function getSettings(env) {
  const now = Date.now();
  const memo = settingsMemo;
  if (memo.db === env.DB && memo.value && now - memo.at < SETTINGS_MEMO_MS) {
    return { ...memo.value };
  }
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
  const settings = { ...DEFAULTS };
  for (const row of results || []) settings[row.key] = row.value;
  settingsMemo = { db: env.DB, at: now, value: settings };
  return { ...settings };
}

// Anonymous traffic reads the same handful of switches far more often than
// anyone edits them. This copy keeps one D1 round-trip out of every landing
// view, sitemap and analytics hit, and every write through saveSettings clears
// it, so the panel is never served a stale value after a change.
async function getSettingsCached(env) {
  const now = Date.now();
  const cachedSettings = settingsCache;
  if (cachedSettings && cachedSettings.db === env.DB && now - cachedSettings.at < SETTINGS_CACHE_TTL_MS) {
    if (cachedSettings.epoch === (await getCacheEpoch(env))) {
      // Feed the short memo too, so helpers that call getSettings in the same
      // request reuse the cached copy instead of scanning the table again.
      settingsMemo = { db: env.DB, at: now, value: cachedSettings.value };
      return { ...cachedSettings.value };
    }
  }
  const settings = await getSettings(env);
  settingsCache = { db: env.DB, at: now, value: settings, epoch: await getCacheEpoch(env) };
  return { ...settings };
}

async function saveSettings(env, patch, { reread = true } = {}) {
  const now = Date.now();
  const statements = Object.entries(patch).map(([key, value]) =>
    env.DB.prepare(
      `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).bind(key, String(value), now)
  );
  if (statements.length) await env.DB.batch(statements);
  clearSettingsMemo();
  settingsCache = null;
  botSettingsCache.clear();
  botTokenCache = null;
  // Public JSON is memoised per isolate; a saved setting must show up instantly.
  edgeJsonMemo.clear();
  // Cron writers do not use the returned settings and a full settings read is
  // the most expensive D1 query in a tick, so they skip it.
  if (!reread) return {};
  return getSettings(env);
}

// One place to drop every in-isolate memo the bot keeps. Saving a setting
// clears the ones it affects; the admin button clears all of them at once.
async function clearRuntimeCaches(env) {
  const next = randomHex(16);
  try {
    await saveSettings(env, { cache_epoch: next });
  } catch {
    /* a failed write must not stop the local clear */
  }
  settingsCache = null;
  botSettingsCache.clear();
  botTokenCache = null;
  edgeJsonMemo.clear();
  cacheEpoch = { db: env.DB, at: Date.now(), value: next };
  return next;
}

function runtimeCacheStats() {
  return {
    settings: settingsCache ? 1 : 0,
    botSettings: botSettingsCache.size,
    botToken: botTokenCache ? 1 : 0,
    publicJson: edgeJsonMemo.size,
    epoch: cacheEpoch?.value || "",
  };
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
  "concise_mode",
  "typing_indicator",
  "billing_receipt",
  "billing_receipt_fail",
];

async function getSettingsForBot(env, botId = "main") {
  const settings = await getSettingsCached(env);
  if (!botId || botId === "main") return settings;
  const now = Date.now();
  const cached = botSettingsCache.get(botId);
  let overrides;
  if (
    cached &&
    cached.db === env.DB &&
    now - cached.at < BOT_SETTINGS_CACHE_TTL_MS &&
    cached.epoch === (await getCacheEpoch(env))
  ) {
    overrides = cached.value;
  } else {
    const { results } = await env.DB.prepare(
      "SELECT key, value FROM bot_settings WHERE bot_id = ?"
    )
      .bind(botId)
      .all();
    overrides = {};
    for (const row of results || []) {
      if (CUSTOMER_SETTING_KEYS.includes(row.key)) overrides[row.key] = row.value;
    }
    botSettingsCache.set(botId, { db: env.DB, at: now, value: overrides, epoch: await getCacheEpoch(env) });
  }
  return { ...settings, ...overrides, admin_chat_id: "", webhook_secret: "" };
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
  botSettingsCache.delete(botId);
  return getSettingsForBot(env, botId);
}

async function logAudit(env, action, detail, ip = "", actor = "admin") {
  try {
    await env.DB.prepare(
      "INSERT INTO audit(action, detail, ip, admin_user, created_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind(action, String(detail || "").slice(0, 500), ip, String(actor || "admin").slice(0, 40), Date.now())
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

async function tg(env, method, payload, tokenOverride = null, timeoutMs = 10000) {
  const resolved = tokenOverride ? String(tokenOverride).trim() : await resolveMainBotToken(env);
  const token = resolved;
  if (!token) {
    return { ok: false, simulated: true, description: "TELEGRAM_BOT_TOKEN تنظیم نشده است." };
  }
  // Telegram answers 429 with a retry_after and 5xx when it hiccups. One short
  // retry hides that from the customer, while a rejected token (401) or a
  // missing chat (400) fails at once instead of sending twice.
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let failure = null;
  // A caller that needs a quick answer (resolving a username while an admin
  // waits on the panel) passes a short timeout; such a probe is not retried,
  // because a second timeout would only double the wait.
  const attempts = timeoutMs < 10000 ? 1 : 2;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await wait(Math.min(3000, failure?.retryAfter || 400));
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload || {}),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (data && data.ok) return { ok: true, result: data.result };
      failure = {
        ok: false,
        status: response.status,
        code: data?.error_code || response.status,
        retryAfter: Number(data?.parameters?.retry_after || 0) * 1000,
        description: data?.description || `خطای تلگرام (${response.status})`,
      };
      if (response.status !== 429 && response.status < 500) break;
    } catch (error) {
      failure = {
        ok: false,
        status: 0,
        code: 0,
        retryAfter: 0,
        description: `عدم دسترسی به تلگرام: ${error.message || error}`,
      };
    }
  }
  const { retryAfter, ...result } = failure || { ok: false, description: "خطای تلگرام" };
  return { ...result, ok: false, retry_after: Number(retryAfter || 0) };
}

/* Outbound replay: Telegram answers 429 when it throttles a bot, 5xx when it
   hiccups, and nothing at all when the network drops. tg() already retries once
   inside the request; when that also fails the message used to be lost for
   good. A transient failure is now stored and replayed on a growing backoff,
   and only after the last attempt does it become a dead letter in the audit
   log, so the admin can still see that it happened. */
const OUTBOUND_MAX_ATTEMPTS = 5;
// 30s, 2m, 10m, 2h between the five attempts. The last wait is long so a
// Telegram outage does not burn every attempt in half an hour.
const OUTBOUND_BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 2 * 60 * 60_000];
// A 429 can ask for an hour; waiting longer than that is the same as losing it.
const OUTBOUND_MAX_BACKOFF_MS = 60 * 60_000;
// A row claimed by a Worker that died mid-send is reclaimed after this long.
const OUTBOUND_STALE_MS = 10 * 60_000;
const OUTBOUND_RETENTION_MS = 7 * 24 * 60 * 60_000;
const OUTBOUND_BATCH_SIZE = 20;
// Only a message that was never delivered is worth replaying; an edit or a
// keyboard update would land on a state the reader has already moved past.
const OUTBOUND_REPLAY_METHODS = new Set(["sendMessage", "copyMessage"]);

function outboundBackoffMs(attempts) {
  const index = Math.min(Math.max(Number(attempts || 1) - 1, 0), OUTBOUND_BACKOFF_MS.length - 1);
  return OUTBOUND_BACKOFF_MS[index];
}

// A rejected token (401), a blocked bot (403) or a missing chat (400) fails the
// same way forever, so replaying it would only fill the queue with dead rows.
function outboundRetryable(response) {
  if (!response || response.ok || response.simulated) return false;
  const status = Number(response.status || 0);
  return status === 0 || status === 429 || status >= 500;
}

async function queueOutboundRetry(
  env,
  method,
  payload,
  { botId = "main", description = "", retryAfter = 0 } = {}
) {
  if (!OUTBOUND_REPLAY_METHODS.has(method) || !env?.DB) return false;
  try {
    const now = Date.now();
    const delay = Math.min(Number(retryAfter || 0) || OUTBOUND_BACKOFF_MS[0], OUTBOUND_MAX_BACKOFF_MS);
    await env.DB.prepare(
      `INSERT INTO outbound_retry(
         bot_id, method, payload, chat_id, attempts, next_attempt_at, last_error, state, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 0, ?, ?, 'pending', ?, ?)`
    )
      .bind(
        String(botId || "main"),
        method,
        JSON.stringify(payload || {}).slice(0, 8000),
        Number(payload?.chat_id || 0),
        now + delay,
        String(description || "").slice(0, 200),
        now,
        now
      )
      .run();
    return true;
  } catch {
    // The queue must never turn a delivery failure into an exception.
    return false;
  }
}

// The outbound door: a transient failure is queued for the cron to replay,
// while a permanent one is reported to the caller exactly as before.
async function tgWithRetry(env, method, payload, tokenOverride = null, { botId = "main" } = {}) {
  const response = await tg(env, method, payload, tokenOverride);
  if (outboundRetryable(response)) {
    await queueOutboundRetry(env, method, payload, {
      botId,
      description: response.description,
      retryAfter: Number(response.retry_after || 0),
    });
  }
  return response;
}

async function processOutboundRetries(env, limit = OUTBOUND_BATCH_SIZE) {
  const now = Date.now();
  const staleCutoff = now - OUTBOUND_STALE_MS;
  // A Worker can die between claiming a row and finishing the send. Left alone
  // that row would wait forever, because nothing selects 'sending' again.
  await env.DB.prepare(
    "UPDATE outbound_retry SET state = 'pending', next_attempt_at = ?, updated_at = ? WHERE state = 'sending' AND attempts < ? AND updated_at <= ?"
  )
    .bind(now, now, OUTBOUND_MAX_ATTEMPTS, staleCutoff)
    .run();
  const interruptedRows = await env.DB.prepare(
    "UPDATE outbound_retry SET state = 'dead', last_error = ?, updated_at = ? WHERE state = 'sending' AND attempts >= ? AND updated_at <= ?"
  )
    .bind("replay interrupted after the last attempt", now, OUTBOUND_MAX_ATTEMPTS, staleCutoff)
    .run();
  const interrupted = Number(interruptedRows.meta?.changes || 0);
  if (interrupted > 0) {
    await notifyOwner(
      env,
      `⚠️ ${interrupted} پیام در حال ارسال رها شده بود و به dead-letter رفت.\n\nبازپخش وسط کار قطع شده بود؛ از پنل → کارت سلامت بررسی کنید.`
    );
  }

  const { results } = await env.DB.prepare(
    "SELECT id, bot_id, method, payload, chat_id, attempts FROM outbound_retry WHERE state = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at ASC LIMIT ?"
  )
    .bind(now, limit)
    .all();

  let sent = 0;
  let rescheduled = 0;
  let dead = 0;
  for (const row of results || []) {
    // Claim first, so a second cron tick can never replay the same message.
    const claim = await env.DB.prepare(
      "UPDATE outbound_retry SET state = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND state = 'pending'"
    )
      .bind(Date.now(), row.id)
      .run();
    if (!claim.meta?.changes) continue;

    const attempts = Number(row.attempts || 0) + 1;
    let payload = null;
    try {
      payload = JSON.parse(row.payload || "{}");
    } catch {
      payload = null;
    }
    const extraBot = row.bot_id && row.bot_id !== "main";
    const token = extraBot ? await botToken(env, row.bot_id) : null;
    // Without its own token an extra bot would replay through the main bot and
    // reach the wrong chat, so that is a permanent failure, not a retry.
    const response = !payload
      ? { ok: false, status: 400, description: "محتوای ذخیره‌شدهٔ پیام معتبر نیست." }
      : extraBot && !token
        ? { ok: false, status: 400, description: "توکن ربات پیدا نشد." }
        : await tg(env, row.method, payload, token);
    const stamp = Date.now();

    if (response.ok) {
      await env.DB.prepare("UPDATE outbound_retry SET state = 'sent', last_error = '', updated_at = ? WHERE id = ?")
        .bind(stamp, row.id)
        .run();
      sent += 1;
    } else if (outboundRetryable(response) && attempts < OUTBOUND_MAX_ATTEMPTS) {
      const reason = String(response.description || "خطای تلگرام").slice(0, 200);
      await env.DB.prepare(
        "UPDATE outbound_retry SET state = 'pending', next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?"
      )
        .bind(stamp + outboundBackoffMs(attempts), reason, stamp, row.id)
        .run();
      rescheduled += 1;
    } else {
      const reason = String(response.description || "خطای تلگرام").slice(0, 200);
      await env.DB.prepare("UPDATE outbound_retry SET state = 'dead', last_error = ?, updated_at = ? WHERE id = ?")
        .bind(reason, stamp, row.id)
        .run();
      dead += 1;
      await logAudit(
        env,
        "outbound.dead",
        `id=${row.id} method=${row.method} attempts=${attempts} ${reason}`,
        "cron"
      );
      // The queue will not try this message again, so the owner has to learn
      // about it without opening the panel.
      await notifyOwner(
        env,
        `⚠️ پیام به dead-letter رسید\n\nمقصد: ${row.chat_id || "—"}\nمتد: ${row.method} · تلاش: ${attempts}\nخطا: ${reason}\n\nاز پنل → کارت سلامت می‌توانید دوباره بازپخش یا پاکش کنید.`
      );
    }
  }

  // Delivered and dead rows are only history; nobody reads them after a week.
  await env.DB.prepare("DELETE FROM outbound_retry WHERE state IN ('sent', 'dead') AND updated_at < ?")
    .bind(now - OUTBOUND_RETENTION_MS)
    .run();
  return { sent, rescheduled, dead };
}

// A dead letter is a message Telegram never accepted. Requeueing resets the
// attempt counter so the five backoff steps are available once more; clearing
// drops the rows and leaves the audit entry as the record that they existed.
async function adminRequeueDeadLetters(request, env) {
  const now = Date.now();
  const result = await env.DB.prepare(
    "UPDATE outbound_retry SET state = 'pending', attempts = 0, next_attempt_at = ?, updated_at = ? WHERE state = 'dead'"
  )
    .bind(now, now)
    .run();
  const requeued = Number(result.meta?.changes || 0);
  await logAudit(env, "outbound.requeue", `${requeued} dead letters`, clientIp(request));
  return { ok: true, requeued, nextAttemptAt: now };
}

async function adminClearDeadLetters(request, env) {
  const result = await env.DB.prepare("DELETE FROM outbound_retry WHERE state = 'dead'").run();
  const cleared = Number(result.meta?.changes || 0);
  await logAudit(env, "outbound.clear", `${cleared} dead letters`, clientIp(request));
  return { ok: true, cleared };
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

async function sendAndStore(
  env,
  chatId,
  text,
  direction,
  ruleId = null,
  { businessConnectionId = null, botId = "main", token = null, replyToMessageId = null, replyMarkup = null, parseMode = null } = {}
) {
  const body = String(text || "").slice(0, 4000);
  if (!body) return { ok: false, status: "empty" };
  const payload = {
    chat_id: chatId,
    text: body,
    link_preview_options: { is_disabled: true },
  };
  if (parseMode) payload.parse_mode = parseMode;
  if (businessConnectionId) payload.business_connection_id = businessConnectionId;
  // Reply to the user's message so the answer appears as a reply in the chat.
  if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;
  if (replyMarkup) payload.reply_markup = replyMarkup;
  const response = await tgWithRetry(env, "sendMessage", payload, token, { botId });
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

async function notifyAdmin(env, settings, from, chatId, text, { business = null, message = null, botId = "main", token = null } = {}) {
  // Quiet hours keep the owner's phone silent at night; the daily digest covers it.
  if (inQuietHours(settings)) return;
  const adminId = Number(settings.admin_chat_id || 0);
  if (
    !adminId ||
    settings.feature_notify !== "1" ||
    (settings.notify_admin !== "1" && settings.admin_inbox_forward !== "1")
  )
    return;
  const who = [from?.first_name, from?.last_name].filter(Boolean).join(" ") || "کاربر";
  const username = from?.username ? `@${from.username}` : "بدون یوزرنیم";
  const source = business ? `\n💼 حساب: ${business.user_name || business.username || "Business"}` : "";
  const media = message ? extractMedia(message) : { type: "text", fileId: null };
  const shown = media.fileId && /^📷 عکس$/.test(String(text)) ? "" : String(text).slice(0, 900);
  const title = media.type === "photo" && isReceiptMessage(message) ? "🧾 عکس رسید واریز" : "📩 پیام جدید";
  const head =
    `${title}${source}\n\n` +
    `👤 ${who} (${username})\n` +
    `🆔 ${chatId}`;
  const body = shown ? `${head}\n\n${shown}` : head;
  const sendToken = token || (botId === "main" ? null : await botToken(env, botId));
  // A payment receipt reaches the owner as the picture itself, with the
  // customer's name on it, so it is clear who paid and what the receipt is.
  const captionable = ["photo", "document", "video", "animation", "audio"].includes(media.type);
  if (media.fileId && message && (captionable || media.type === "sticker" || media.type === "voice" || media.type === "video_note")) {
    const copied = await tgWithRetry(
      env,
      "copyMessage",
      {
        chat_id: adminId,
        from_chat_id: chatId,
        message_id: message.message_id,
        ...(captionable ? { caption: body.slice(0, 1024) } : {}),
      },
      sendToken,
      { botId }
    );
    if (copied.ok) {
      if (!captionable) {
        await tgWithRetry(
          env,
          "sendMessage",
          { chat_id: adminId, text: body.slice(0, 4000), link_preview_options: { is_disabled: true } },
          sendToken,
          { botId }
        );
      }
      return;
    }
  }
  await tgWithRetry(
    env,
    "sendMessage",
    {
      chat_id: adminId,
      text: body.slice(0, 4000),
      link_preview_options: { is_disabled: true },
    },
    sendToken,
    { botId }
  );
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

async function saveBusinessConnection(env, connection, botId = "main", ownerCustomerId = 0) {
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
       id, bot_id, customer_id, user_id, user_chat_id, user_name, username, is_enabled, can_reply, rights_json, connected_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       bot_id = CASE WHEN excluded.bot_id = 'main' THEN business_connections.bot_id ELSE excluded.bot_id END,
       customer_id = CASE WHEN excluded.customer_id > 0 THEN excluded.customer_id ELSE business_connections.customer_id END,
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
      Number(ownerCustomerId || 0),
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

async function connectionOwnerCustomerId(env, connection, botId = "main") {
  if (botId !== "main") {
    const bot = await env.DB.prepare("SELECT customer_id FROM bots WHERE id = ?")
      .bind(botId)
      .first();
    return Number(bot?.customer_id || 0);
  }
  const uid = Number(connection?.user?.id || connection?.user_id || 0);
  if (!uid) return 0;
  const customer = await env.DB.prepare(
    "SELECT id FROM customers WHERE CAST(telegram_chat_id AS TEXT) = ? AND telegram_chat_id != '' ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, id ASC LIMIT 1"
  )
    .bind(String(uid))
    .first();
  return Number(customer?.id || 0);
}

async function handleBusinessConnection(env, connection, botId = "main") {
  if (!connection?.id) return;
  let ownerCustomerId = 0;
  if (botId !== "main") {
    const bot = await env.DB.prepare("SELECT id, customer_id, owner_telegram_id FROM bots WHERE id = ?")
      .bind(botId)
      .first();
    if (!bot) return;
    const connUser = Number(connection.user?.id || 0);
    const owner = Number(bot.owner_telegram_id || 0);
    // Only the Telegram account the panel linked to this bot may connect it.
    if (owner <= 0 || !connUser || connUser !== owner) {
      await logAudit(env, "business.rejected", `bot=${botId} user=${connUser}`, "telegram");
      return;
    }
    ownerCustomerId = Number(bot.customer_id || 0);
  } else {
    ownerCustomerId = await connectionOwnerCustomerId(env, connection, botId);
  }
  const existing = await getBusinessConnectionRow(env, connection.id);
  const saved = await saveBusinessConnection(env, connection, botId, ownerCustomerId);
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
       chat_id, bot_id, business_connection_id, username, first_name, last_name,
       msg_count, unread, first_seen, last_seen
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id, bot_id, business_connection_id) DO UPDATE SET
       username = COALESCE(excluded.username, contacts.username),
       first_name = COALESCE(excluded.first_name, contacts.first_name),
       last_name = COALESCE(excluded.last_name, contacts.last_name),
       last_seen = excluded.last_seen,
       msg_count = contacts.msg_count + excluded.msg_count,
       unread = contacts.unread + excluded.unread
     RETURNING *`
  )
    .bind(
      chatId,
      botId,
      String(businessConnectionId || ""),
      profile?.username || null,
      profile?.first_name || null,
      profile?.last_name || null,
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
  { ruleId = null, businessConnectionId = null, botId = "main", mediaType = "text", mediaFileId = null, mediaMime = null, mediaName = null, tgMessageId = null } = {}
) {
  return env.DB.prepare(
    `INSERT INTO messages(chat_id, direction, text, status, rule_id, business_connection_id, bot_id, media_type, media_file_id, media_mime, media_name, tg_message_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(chatId, direction, text, status, ruleId, businessConnectionId, botId, mediaType || "text", mediaFileId, mediaMime, mediaName, tgMessageId, Date.now())
    .run();
}

/* ------------------------------------------------------------------ */
/* AI replies                                                          */
/* ------------------------------------------------------------------ */

const AI_TIMEOUT_MS = 20000;

function aiApiKey(env) {
  return String(env?.AI_API_KEY || env?.OPENAI_API_KEY || "").trim();
}

// Any OpenAI-compatible endpoint works; point AI_BASE_URL at another provider
// (OpenRouter, Groq, a self-hosted gateway) without touching the code. A token
// saved in the panel may carry its own base URL and model.
function aiCompletionUrl(env, baseUrl = "") {
  const base = String(baseUrl || env?.AI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
  return `${base}/chat/completions`;
}

function aiEndpoint(env) {
  return aiCompletionUrl(env);
}

/* Panel-saved AI keys are sealed with AES-GCM before they touch D1; only a
   masked hint ever goes back to the browser. TOKEN_KEY is preferred, and the
   legacy panel-secret material keeps rows readable if the key rotates. */
function aiTokenMaterials(env) {
  const materials = [];
  const dedicated = String(env.TOKEN_KEY || "").trim();
  if (dedicated) materials.push(`ai|token|${dedicated}`);
  materials.push(`ai|${env.SESSION_SECRET || env.ADMIN_PASSWORD || "dev"}|${env.PANEL_SECRET || "panel"}`);
  return materials;
}

async function sealAiToken(env, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await botTokenKey(aiTokenMaterials(env)[0]),
    encoder.encode(String(token))
  );
  return `${b64url(iv)}.${b64url(new Uint8Array(cipher))}`;
}

async function openAiToken(env, sealed) {
  const [ivPart, dataPart] = String(sealed || "").split(".");
  if (!ivPart || !dataPart) return "";
  for (const material of aiTokenMaterials(env)) {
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

function aiMaskSecret(value) {
  const token = String(value || "");
  if (!token) return "";
  if (token.length <= 10) return `${token.slice(0, 2)}…${token.slice(-2)}`;
  return `${token.slice(0, 5)}…${token.slice(-4)}`;
}

async function aiEnabledTokenCount(env) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS c FROM ai_tokens WHERE enabled = 1").first();
  return Number(row?.c || 0);
}

// Panel keys are tried in priority order; the environment key is the last
// resort, so a bad saved key never silences a working secret.
async function aiTokenCandidates(env, settings) {
  const fallbackModel = String(settings.ai_model || env.AI_MODEL || "gpt-4o-mini").trim() || "gpt-4o-mini";
  const candidates = [];
  const { results } = await env.DB.prepare(
    "SELECT id, label, token_enc, base_url, model, priority FROM ai_tokens WHERE enabled = 1 ORDER BY priority ASC, id ASC LIMIT 20"
  ).all();
  for (const row of results || []) {
    const key = await openAiToken(env, row.token_enc);
    if (!key) continue;
    candidates.push({
      id: Number(row.id),
      label: row.label || `توکن ${row.id}`,
      key,
      baseUrl: row.base_url || "",
      model: String(row.model || "").trim() || fallbackModel,
      priority: Number(row.priority || 0),
    });
  }
  const envKey = aiApiKey(env);
  if (envKey) {
    candidates.push({ id: 0, label: "کلید محیطی", key: envKey, baseUrl: "", model: fallbackModel, priority: 10_000 });
  }
  return candidates;
}

async function aiCanAnswer(env, settings, text) {
  if (String(settings.ai_enabled) !== "1") return false;
  if (String(settings.secretary_enabled) !== "1") return false;
  if (String(settings.feature_auto_reply) !== "1") return false;
  const body = String(text || "").trim();
  if (!body || body.startsWith("/")) return false;
  // aiAnswer() reads the key list once and returns "" when none of them work
  // (the caller then falls back to the secretary wording), so no separate
  // COUNT round-trip is needed here.
  return true;
}

async function aiChatHistory(env, chatId, botId, limit) {
  if (limit <= 0) return [];
  const { results } = await env.DB.prepare(
    "SELECT direction, text FROM messages WHERE chat_id = ? AND bot_id = ? AND text <> '' ORDER BY rowid DESC LIMIT ?"
  )
    .bind(chatId, String(botId || "main"), limit + 1)
    .all();
  const rows = (results || []).reverse();
  // The current inbound message is already stored; it goes in as the user turn.
  rows.pop();
  return rows.map((row) => ({
    role: row.direction === "in" ? "user" : "assistant",
    content: String(row.text || "").slice(0, 1500),
  }));
}

function aiSystemMessage(settings, contact, business) {
  const contactName =
    [contact?.first_name, contact?.last_name].filter(Boolean).join(" ") ||
    contact?.username ||
    "";
  const owner = [business?.user_name, business?.username ? `@${business.username}` : ""]
    .filter(Boolean)
    .join(" ");
  const persona = String(settings.ai_system_prompt || "").trim();
  return [
    persona || "تو دستیار پاسخگویی فارسی‌زبان هستی. کوتاه، محترمانه و دقیق جواب بده.",
    "پاسخ را فارسی و بدون مقدمهٔ اضافه بنویس.",
    contactName ? `نام مخاطب: ${contactName}` : "",
    owner ? `این گفتگو در حساب تلگرام ${owner} است.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// Every enabled key is tried in order; a provider error or an empty answer
// moves on to the next one. Returns "" only when every key failed, so the
// caller can fall back to the secretary's own message instead of going silent.
async function aiAnswer(env, settings, { text, contact, chatId, botId, business = null }) {
  const limit = Math.min(3800, Math.max(50, Number(settings.ai_max_chars) || 600));
  const historyLimit = Math.min(20, Math.max(0, Number(settings.ai_history) || 0));
  // Key list and chat history are independent reads: fetch them together.
  const [candidates, history] = await Promise.all([
    aiTokenCandidates(env, settings),
    aiChatHistory(env, chatId, botId, historyLimit),
  ]);
  if (!candidates.length) return "";
  const mark = async (id, ok, detail = "") => {
    if (!id) return;
    const now = Date.now();
    await env.DB.prepare(
      "UPDATE ai_tokens SET status = ?, last_error = ?, last_checked_at = ?, updated_at = ? WHERE id = ?"
    )
      .bind(ok ? "ok" : "fail", String(detail || "").slice(0, 200), now, now, id)
      .run();
  };
  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
    try {
      const response = await fetch(aiCompletionUrl(env, candidate.baseUrl), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${candidate.key}` },
        body: JSON.stringify({
          model: candidate.model,
          temperature: 0.6,
          max_tokens: 700,
          messages: [
            { role: "system", content: aiSystemMessage(settings, contact, business) },
            ...history,
            { role: "user", content: String(text || "").slice(0, 3000) },
          ],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        await mark(candidate.id, false, `status=${response.status}`);
        await logAudit(
          env,
          "ai.error",
          `token=${candidate.id || "env"} status=${response.status} chat=${chatId}`,
          "ai"
        );
        continue;
      }
      const data = await response.json().catch(() => null);
      const content = String(data?.choices?.[0]?.message?.content || "")
        .replace(/^\s*(assistant|پاسخ)\s*[:：]\s*/i, "")
        .trim();
      if (!content) {
        await mark(candidate.id, false, "empty");
        await logAudit(
          env,
          "ai.empty",
          `token=${candidate.id || "env"} chat=${chatId} model=${candidate.model}`,
          "ai"
        );
        continue;
      }
      if (candidate.id) await mark(candidate.id, true);
      return content.slice(0, limit);
    } catch (error) {
      await mark(candidate.id, false, error?.name || "error");
      await logAudit(
        env,
        "ai.error",
        `${error?.name || "error"} token=${candidate.id || "env"} chat=${chatId}`,
        "ai"
      );
    } finally {
      clearTimeout(timer);
    }
  }
  return "";
}

// Which editable text belongs to a non-text message. Anything unusual falls
// back to the generic wording, so a new Telegram type is never silent.
const MEDIA_TEXT_KEYS = {
  photo: "media_photo_message",
  video: "media_video_message",
  video_note: "media_video_message",
  animation: "media_video_message",
  voice: "media_voice_message",
  audio: "media_voice_message",
  document: "media_document_message",
  sticker: "media_sticker_message",
  location: "media_location_message",
};

// The whole decision in one place, so a test can check every gate without a
// Telegram round-trip: wording saved, auto reply on, work hours allowed, and
// no second answer to the same contact within six hours.
const MEDIA_REPLY_GAP_MS = 6 * 3600_000;

// Inline buttons under an automatic answer. Each line is "label | https://link".
// A line with no label or with a link Telegram would reject is dropped, so the
// owner can type freely without breaking every reply.
const REPLY_BUTTONS_MAX = 6;

function replyButtonsFrom(settings) {
  const raw = String(settings?.reply_buttons || "");
  const rows = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cut = trimmed.lastIndexOf("|");
    if (cut < 1) continue;
    const label = trimmed.slice(0, cut).trim().slice(0, 40);
    const url = trimmed.slice(cut + 1).trim();
    if (!label || url.length > 300 || !/^(https?:\/\/|tg:\/\/)/i.test(url)) continue;
    rows.push([{ text: label, url }]);
    if (rows.length >= REPLY_BUTTONS_MAX) break;
  }
  return rows.length ? { inline_keyboard: rows } : null;
}

// The owner asked what happens when a message changes after it was sent.
function editedNoticePlan(settings, edited) {
  if (!edited) return null;
  if (String(settings?.feature_edited_notify ?? "0") !== "1") return null;
  const adminId = Number(settings?.admin_chat_id || 0);
  if (!adminId) return null;
  const chat = edited.chat || {};
  const label =
    [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.title || String(chat.id || "");
  const body = String(edited.text || edited.caption || "").trim().slice(0, 900);
  const head = String(settings?.edited_notice_text || "").trim() || "✏️ پیام ویرایش‌شده";
  const text = `${head}${label ? "\n👤 " + label : ""}${body ? "\n\n" + body : ""}`.slice(0, 1024);
  return { adminId, text };
}

function mediaReplyPlan(settings, message, contact, now = Date.now()) {
  const text = mediaReplyFor(settings, message);
  if (!text) return "";
  if (settings?.feature_auto_reply !== "1") return "";
  if (
    settings?.media_reply_work_hours_only === "1" &&
    !isWithinWorkHours(settings.work_hours, settings.timezone, now)
  ) {
    return "";
  }
  if (now - Number(contact?.last_media_at || 0) <= MEDIA_REPLY_GAP_MS) return "";
  return text;
}

function mediaReplyFor(settings, message) {
  const media = extractMedia(message || {});
  const hasLocation = Boolean(message?.location || message?.venue);
  const hasOther = Boolean(message?.contact || message?.poll || message?.dice);
  // A message with no file, no place and no card is plain text: nothing here.
  if (!media?.fileId && !hasLocation && !hasOther) return "";
  const key = hasLocation
    ? "media_location_message"
    : MEDIA_TEXT_KEYS[media?.type] || "media_other_message";
  return String(settings?.[key] || "").trim();
}

async function autoRespond(
  env,
  settings,
  { chatId, from, text, contact, businessConnectionId = null, business = null, botId = "main", token = null, message = null, mainUserHint = undefined }
) {
  const now = Date.now();
  // Every automated answer passes the subscription gate first. An account with
  // no customer row is locked as well, so connecting the bot to Telegram
  // Business / Chat Automation does not grant free replies.
  // The subscription gate and the rule list do not depend on each other, so
  // both D1 reads start together instead of back to back.
  const rulesQuery = env.DB.prepare(
    "SELECT id, keywords, match_type, reply, window_from, window_to FROM rules WHERE enabled = 1 AND bot_id = ? ORDER BY priority ASC, id ASC"
  )
    .bind(botId)
    .all();
  const [gate, initialRules] = await Promise.all([
    subscriptionGate(env, settings, {
      botId,
      chatId,
      businessUserId: business?.user_id || business?.user_chat_id || 0,
      mainUserHint,
    }),
    rulesQuery,
  ]);
  if (gate.locked) {
    await notifyLocked(env, settings, gate, { chatId, botId, token, businessConnectionId, message });
    await notifyAdmin(env, settings, from, chatId, text, { business, message, botId, token });
    return;
  }
  if (gate.customer) {
    const plan = planOf(gate.customer.plan);
    const limit = Number(gate.customer.message_limit || 0) || plan.messageLimit || 0;
    if (limit > 0 && (await usageForCustomer(env, gate.customer.id)) >= limit) {
      const bucket = Math.floor(now / (12 * 3600_000));
      if (await onceNotice(env, gate.customer.id, "quota", String(bucket))) {
        await notifyCustomer(
          env,
          gate.customer,
          "⚠️ سقف پاسخ خودکار این ماه پر شد. پاسخ دستی از پنل همچنان کار می‌کند."
        );
      }
      await notifyAdmin(env, settings, from, chatId, text, { business, message, botId, token });
      return;
    }
  }
  let rules = initialRules;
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
  // Every rule is scored, then the lowest priority wins. Inside one priority
  // the rule that matched more keywords wins, so a broad «قیمت» rule cannot
  // steal the answer a «قیمت» + «حرفه‌ای» rule was written for.
  const hit =
    (rules.results || [])
      .map((rule) => ({
        rule,
        score: ruleKeywordScore(text, rule, settings.timezone || "Asia/Tehran"),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => {
        const priorityA = Number(a.rule.priority || 0);
        const priorityB = Number(b.rule.priority || 0);
        if (priorityA !== priorityB) return priorityA - priorityB;
        return b.score - a.score;
      })[0]?.rule || null;
  // A repeated answer to the same contact inside the cooldown window is
  // dropped, without blocking a different answer or the admin notice.
  const isFirstContact = Number(contact?.msg_count || 0) <= 1;
  const adText = settings.feature_first_chat_ad === "1" ? String(settings.first_chat_ad_text || "").trim() : "";
  const withAd = (body) => (isFirstContact && adText ? `${body}\n\n${adText}` : body);
  const send = async (body, direction, ruleId = null) => {
    const finalBody = withAd(settings.concise_mode === "1" ? conciseText(body) : body);
    if (
      settings.feature_cooldown === "1" &&
      (await isDuplicateReply(env, chatId, botId, finalBody, settings, now))
    ) {
      return { ok: false, status: "cooldown" };
    }
    // The typing bubble runs alongside the send so it never delays the answer.
    const typing =
      settings.typing_indicator === "1"
        ? tg(env, "sendChatAction", { chat_id: chatId, action: "typing" }, token)
        : null;
    const sent = await sendAndStore(env, chatId, finalBody, direction, ruleId, {
      businessConnectionId,
      botId,
      token,
      replyToMessageId: message?.message_id || null,
      // Buttons ride on automatic answers only; a manual reply stays plain.
      replyMarkup: direction === "auto" ? replyButtonsFrom(settings) : null,
    });
    if (typing) await typing;
    return sent;
  };

  // The secretary's own away/ack wording, used when the model is off, has
  // nothing to say, or the provider fails.
  const secretaryFallback = async () => {
    if (settings.secretary_enabled !== "1" || settings.feature_auto_reply !== "1") return;
    const away = Number(settings.away_until || 0) > now;
    const open = isWithinWorkHours(settings.work_hours, settings.timezone, now);
    const holiday = holidayToday(settings, now);
    if ((away || holiday || !open) && settings.feature_work_hours === "1") {
      if (now - Number(contact.last_away_at || 0) > 6 * 3600_000) {
        await send(settings.away_message, "auto");
        await env.DB.prepare("UPDATE contacts SET last_away_at = ? WHERE chat_id = ? AND bot_id = ? AND business_connection_id = ?")
          .bind(now, chatId, contact.bot_id, String(contact.business_connection_id || ""))
          .run();
      }
    } else if (now - Number(contact.last_ack_at || 0) > 12 * 3600_000) {
      await send(settings.ack_message, "auto");
      await env.DB.prepare("UPDATE contacts SET last_ack_at = ? WHERE chat_id = ?")
        .bind(now, chatId)
        .run();
    }
  };

  // A photo, voice note or file cannot be matched by a keyword. If the owner
  // saved wording for that type, it is the answer; otherwise the normal flow
  // carries on. One reply per contact per six hours keeps it calm.
  // A caption does not cancel this: a photo of a receipt with "پرداخت کردم"
  // is still a photo the owner wanted a wording for.
  const mediaReply = mediaReplyPlan(settings, message, contact, now);
  if (mediaReply) {
    await send(mediaReply, "auto");
    await Promise.all([
      env.DB.prepare("UPDATE contacts SET last_media_at = ? WHERE chat_id = ? AND bot_id = ? AND business_connection_id = ?").bind(now, chatId, contact.bot_id, String(contact.business_connection_id || "")).run(),
      notifyAdmin(env, settings, from, chatId, text, { business, message, botId, token }),
    ]);
    return;
  }

  // Bookkeeping writes do not need to finish before the admin notice; they
  // share one parallel round-trip at the end.
  const followUps = [];
  if (hit) {
    const sent = await send(hit.reply, "auto", hit.id);
    if (sent.ok) {
      followUps.push(env.DB.prepare("UPDATE rules SET hits = hits + 1 WHERE id = ?").bind(hit.id).run());
    }
  } else if (await aiCanAnswer(env, settings, text)) {
    // Every conversation the rules do not cover is answered by the model.
    const answer = await aiAnswer(env, settings, { text, contact, chatId, botId, business });
    const sent = answer ? await send(answer, "auto") : { ok: false };
    if (sent.ok) {
      followUps.push(
        logAudit(env, "ai.reply", `chat=${chatId} model=${settings.ai_model || "default"}`, "ai")
      );
    } else {
      await secretaryFallback();
    }
  } else {
    await secretaryFallback();
  }

  await Promise.all([
    notifyAdmin(env, settings, from, chatId, text, { business, message, botId, token }),
    ...followUps,
  ]);
}

async function handleBusinessMessage(env, message, settings, { botId = "main", token = null } = {}) {
  const connectionId = String(message.business_connection_id || "").trim();
  const chatId = message.chat?.id;
  if (!connectionId || !chatId || message.from?.is_bot) return;
  // A Business update belongs to the bot it was delivered to, so replies for an
  // extra bot must use that bot's token; the main bot keeps using the env token.
  // The bot token and the stored connection are independent reads; fetch both
  // in one round-trip.
  const [sendToken, initialConnection] = await Promise.all([
    token || botToken(env, botId),
    getBusinessConnectionRow(env, connectionId),
  ]);

  let connection = initialConnection;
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

  const media = extractMedia(message);
  const storedFields = {
    businessConnectionId: connectionId,
    botId,
    mediaType: media.type,
    mediaFileId: media.fileId,
    mediaMime: media.mime,
    mediaName: media.name,
  };
  // Contact upsert and message insert are independent: one parallel round-trip
  // instead of two before the reply can start.
  const [contact] = await Promise.all([
    upsertContact(env, chatId, profile, !outgoing, connectionId, botId),
    outgoing
      ? insertMessage(env, chatId, "out", text, "received", {
          ...storedFields,
          tgMessageId: message.message_id,
        })
      : insertMessage(env, chatId, "in", text, "received", storedFields),
  ]);
  if (outgoing) return;
  if (!repliesAllowed(settings, contact)) return;

  // A keyword match removes the client's message on the owner's behalf, even
  // while the client is still online in Telegram. Nothing else happens for it:
  // a deleted message must not get an auto-reply or a receipt card.
  const businessDeleted = await keywordDeleteMessage(env, message, settings, {
    botId,
    token: sendToken,
    businessConnectionId: connectionId,
  });
  if (businessDeleted) return;

  // A customer photo/PDF in a Business chat is a receipt: store it and send it
  // to the owner with approve/reject buttons, even when manual replies are off.
  if (message.photo || message.document) {
    const receipt = await createReceipt(env, message, {
      botId,
      token: sendToken,
      settings,
      source: "business",
      businessConnectionId: connectionId,
      allowWithoutHint: true,
    });
    if (receipt) return;
  }

  await engageContact(env, settings, { chatId, from, text, botId, contact });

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
    message,
  });
}

async function handleDeletedBusinessMessages(env, deleted, settings, { botId = "main", token = null } = {}) {
  if (!deleted) return;
  if (String(settings?.feature_deleted_notify ?? "1") !== "1") return;
  const messageIds = Array.isArray(deleted.message_ids) ? deleted.message_ids : [];
  if (!messageIds.length) return;

  const adminId = Number(settings.admin_chat_id || 0);
  if (!adminId) return;

  const sendToken = token || (botId === "main" ? null : await botToken(env, botId));
  const chat = deleted.chat || {};
  const chatLabel = [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.title || String(chat.id || "");

  for (const msgId of messageIds) {
    let row = null;
    try {
      row = await env.DB.prepare(
        "SELECT * FROM messages WHERE tg_message_id = ? AND bot_id = ?"
      )
        .bind(Number(msgId), String(botId || "main"))
        .first();
    } catch {
      row = null;
    }
    if (row && Number(row.deleted_by_bot || 0) === 1) continue;
    if (!row) {
      await tg(
        env,
        "sendMessage",
        {
          chat_id: adminId,
          text: `${String(settings.deleted_notice_text || "").trim() || "🗑 پیام حذف‌شده"} (شناسه ${msgId})\nگفتگو: ${chatLabel}`,
          link_preview_options: { is_disabled: true },
        },
        sendToken
      );
      continue;
    }

    const text = String(row.text || "").slice(0, 900);
    const mediaType = String(row.media_type || "text");
    const fileId = row.media_file_id;
    const noticeHead = String(settings.deleted_notice_text || "").trim() || "🗑 پیام حذف‌شده";
    const caption = `${noticeHead}\n${chatLabel ? "👤 " + chatLabel + "\n" : ""}${text ? "\n" + text : ""}`.slice(0, 1024);

    const sendMedia = async (method, field) => {
      if (!fileId) return false;
      const res = await tg(
        env,
        method,
        { chat_id: adminId, [field]: fileId, caption: caption.slice(0, 1024) },
        sendToken
      );
      return !!res.ok;
    };

    let sent = false;
    if (mediaType === "photo") sent = await sendMedia("sendPhoto", "photo");
    else if (mediaType === "sticker") sent = await sendMedia("sendSticker", "sticker");
    else if (mediaType === "animation") sent = await sendMedia("sendAnimation", "animation");
    else if (mediaType === "video") sent = await sendMedia("sendVideo", "video");
    else if (mediaType === "video_note") sent = await sendMedia("sendVideoNote", "video_note");
    else if (mediaType === "document") sent = await sendMedia("sendDocument", "document");
    else if (mediaType === "audio") sent = await sendMedia("sendAudio", "audio");
    else if (mediaType === "voice") sent = await sendMedia("sendVoice", "voice");

    if (!sent) {
      await tg(
        env,
        "sendMessage",
        {
          chat_id: adminId,
          text: caption || `🗑 پیام حذف‌شده (شناسه ${msgId})`,
          link_preview_options: { is_disabled: true },
        },
        sendToken
      );
    }
  }
}

async function adminBusiness(env) {
  const { results } = await env.DB.prepare(
    `SELECT bc.*, c.name AS owner_name, c.username AS owner_username
     FROM business_connections bc
     LEFT JOIN customers c ON c.id = bc.customer_id
     ORDER BY bc.is_enabled DESC, bc.updated_at DESC`
  ).all();
  const settings = await getSettings(env);
  const { results: botRows } = await env.DB.prepare("SELECT id, username, label FROM bots").all();
  const botNames = new Map(
    (botRows || []).map((row) => [row.id, row.username ? `@${row.username}` : row.label || row.id])
  );
  const mainName = settings.bot_username ? `@${settings.bot_username}` : "ربات اصلی";
  return {
    tokenConfigured: Boolean(await resolveMainBotToken(env)) || (botRows || []).length > 0,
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
        ownerId: Number(row.customer_id || 0),
        ownerName: row.owner_name || "",
        ownerUsername: row.owner_username || "",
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

  // Each connection is an independent Telegram call. Check them together so
  // the sweep lasts one round-trip instead of one per account.
  const outcomes = await Promise.all(
    rows.map(async (row) => {
      try {
        const botId = String(row.bot_id || "main");
        const token = await botToken(env, botId);
        if (botId === "main" && !(await resolveMainBotToken(env))) {
          return { error: { id: row.id, error: "TELEGRAM_BOT_TOKEN تنظیم نشده است." } };
        }
        if (botId !== "main" && !token) {
          return { error: { id: row.id, error: "توکن این ربات قابل خواندن نیست." } };
        }
        const fetched = await tg(
          env,
          "getBusinessConnection",
          { business_connection_id: row.id },
          token
        );
        if (!fetched.ok || !fetched.result) {
          const message = String(fetched.description || "بررسی ناموفق بود.").slice(0, 300);
          await env.DB.prepare(
            "UPDATE business_connections SET last_checked_at = ?, check_error = ? WHERE id = ?"
          )
            .bind(Date.now(), message, row.id)
            .run();
          return { error: { id: row.id, error: message } };
        }

        const before = {
          enabled: Number(row.is_enabled) === 1,
          canReply: Number(row.can_reply) === 1,
        };
        const fetchedRights = fetched.result.rights || {};
        const enabledNow = fetched.result.is_enabled !== false;
        const canReplyNow = fetchedRights.can_reply === true || fetched.result.can_reply === true;
        // The sweep always refreshes the check time. The full upsert (and its
        // follow-up read) runs only when a flag really changed.
        if (before.enabled === enabledNow && before.canReply === canReplyNow) {
          // A legacy main-bot row may have no owner yet; link it once.
          if (Number(row.customer_id || 0) === 0) {
            const ownerId = await connectionOwnerCustomerId(env, fetched.result, botId);
            if (ownerId) {
              await saveBusinessConnection(env, { ...fetched.result, id: row.id }, botId, ownerId);
            }
          }
          await env.DB.prepare(
            "UPDATE business_connections SET last_checked_at = ?, check_error = '' WHERE id = ?"
          )
            .bind(Date.now(), row.id)
            .run();
          return {};
        }
        const ownerCustomerId = await connectionOwnerCustomerId(env, fetched.result, botId);
        const saved = await saveBusinessConnection(env, { ...fetched.result, id: row.id }, botId, ownerCustomerId);
        const after = {
          enabled: Number(saved?.is_enabled) === 1,
          canReply: Number(saved?.can_reply) === 1,
        };
        await env.DB.prepare(
          "UPDATE business_connections SET last_checked_at = ?, check_error = '' WHERE id = ?"
        )
          .bind(Date.now(), row.id)
          .run();
        if (before.enabled === after.enabled && before.canReply === after.canReply) return {};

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
        return { changed: 1 };
      } catch (error) {
        return { error: { id: row.id, error: String(error?.message || error).slice(0, 300) } };
      }
    })
  );
  for (const outcome of outcomes) {
    if (outcome.error) errors.push(outcome.error);
    else changed += Number(outcome.changed || 0);
  }

  // The cron tick stores business_checked_at itself; direct callers (panel
  // refresh) store it here.
  if (!notify) await saveSettings(env, { business_checked_at: String(Date.now()) }, { reread: false });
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
    case "/panel":
    case "/menu":
      await tg(env, "sendMessage", { chat_id: chatId, text: "🪟 پنل مدیریت", reply_markup: adminPanelKeyboard() }, ctx.token || null);
      return;
    case "/help":
      reply = botHelpText(settings, { chatId, voice: settings.feature_tts === "1" });
      break;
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
    case "/scope": {
      const value = text.split(/\s+/).slice(1).join(" ").trim().toLowerCase();
      if (!["all", "approved"].includes(value)) {
        reply = "استفاده: /scope all یا /scope approved — با approved فقط مخاطبین تأییدشده پاسخ می‌گیرند.";
        break;
      }
      await saveForBot({ reply_scope: value });
      await logAudit(env, "bot.command", `/scope ${value}`, "telegram");
      reply =
        value === "approved"
          ? "✅ از این به بعد فقط مخاطبین تأییدشده پاسخ می‌گیرند."
          : "✅ از این به بعد همه پاسخ می‌گیرند (به‌جز مسدودها).";
      break;
    }
    case "/block":
    case "/unblock":
    case "/approve":
    case "/unapprove": {
      const target = text.split(/\s+/).slice(1).join(" ").trim().replace(/^@/, "");
      if (!/^-?\d{3,20}$/.test(target)) {
        reply = `استفاده: ${command} <chat_id>`;
        break;
      }
      const targetId = Number(target);
      const exists = await env.DB.prepare("SELECT chat_id FROM contacts WHERE chat_id = ? AND bot_id = ?")
        .bind(targetId, botId)
        .first();
      // Blocking an unknown id is useful (a stranger writing to you); the other
      // commands only apply to contacts that already exist.
      if (!exists && command !== "/block") {
        reply = "این مخاطب در لیست نیست.";
        break;
      }
      if (!exists) await upsertContact(env, targetId, { first_name: `کاربر ${targetId}` }, false, null, botId);
      const column = command === "/block" || command === "/unblock" ? "blocked" : "approved";
      const value = command === "/block" || command === "/approve" ? 1 : 0;
      await env.DB.prepare(`UPDATE contacts SET ${column} = ? WHERE chat_id = ? AND bot_id = ? AND business_connection_id = ''`).bind(value, targetId, botId).run();
      await logAudit(env, "bot.command", `${command} ${targetId}`, "telegram");
      reply = {
        "/block": `⛔️ ${target} مسدود شد؛ دیگر پاسخ نمی‌گیرد.`,
        "/unblock": `✅ ${target} آزاد شد و دوباره پاسخ می‌گیرد.`,
        "/approve": `✅ ${target} تأیید شد و پاسخ می‌گیرد.`,
        "/unapprove": `⛔️ تأیید ${target} برداشته شد.`,
      }[command];
      break;
    }
    case "/inbox": {
      const { results } = await env.DB.prepare(
        `SELECT m.chat_id, m.text, m.media_type, m.created_at,
                COALESCE(NULLIF(c.first_name, ''), NULLIF(c.username, ''), 'کاربر') AS who
           FROM messages m LEFT JOIN contacts c ON c.chat_id = m.chat_id AND c.bot_id = m.bot_id AND COALESCE(c.business_connection_id, '') = COALESCE(m.business_connection_id, '') AND COALESCE(c.business_connection_id, '') = COALESCE(m.business_connection_id, '')
          WHERE m.direction = 'in' AND m.bot_id = ?
          ORDER BY m.id DESC LIMIT 10`
      )
        .bind(botId)
        .all();
      const rows = results || [];
      reply = rows.length
        ? "📥 آخرین پیام‌های کاربران:\n\n" +
          rows
            .reverse()
            .map((row) => {
              const when = new Date(Number(row.created_at) || 0).toISOString().slice(5, 16).replace("T", " ");
              const body =
                String(row.text || "").trim() ||
                (row.media_type && row.media_type !== "text" ? `[${row.media_type}]` : "—");
              return `• ${row.who} (${row.chat_id}) · ${when}\n  ${body.slice(0, 90)}`;
            })
            .join("\n\n")
        : "📭 هنوز پیامی از کاربران ثبت نشده.";
      break;
    }
    case "/stats":
      reply = await statsForTelegram(env, settings, botId);
      break;
    case "/sales": {
      if (botId !== "main") {
        reply = "فروش اشتراک فقط روی ربات اصلی انجام می‌شود.";
        break;
      }
      const pending = await adminSales(env);
      reply = pending.sales.length
        ? "🧾 درخواست‌های منتظر تصمیم:\n\n" +
          pending.sales
            .map(
              (sale) =>
                `#${sale.id} · ${sale.name || sale.username || sale.chatId}\n${sale.planTitle} · ${sale.months} ماه · ${sale.amount.toLocaleString("fa-IR")} ت`
            )
            .join("\n\n") +
          "\n\nتصمیم را از دکمه‌های همان رسید بزن؛ یا در پنل → مشتریان → درخواست‌های اشتراک."
        : "درخواستی در انتظار نیست.\nوقتی کسی رسید بفرستد، همین‌جا و در پنل می‌بینی.";
      break;
    }
    case "/panel": {
      const origin = ctx.origin || settings.public_origin || "";
      const secret = (env.PANEL_SECRET || "").trim();
      const site = siteUrlFrom(settings, origin);
      reply =
        origin && secret
          ? `🔐 ${botId === "main" ? "پنل مدیریت" : "پنل مشتری"}:\n${origin}/${botId === "main" ? "p" : "u"}/${encodeURIComponent(secret)}`
          : "آدرس عمومی پنل مشخص نیست؛ یک بار در پنل روی «اتصال ربات» بزنید.";
      if (site) reply += `\n🌐 سایت: ${site}`;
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
    case "/cleanup": {
      const arg = text.slice(command.length).trim().toLowerCase();
      const settingsForCleanup = await getSettings(env);
      const days = Number(arg.replace(/[^\d]/g, "")) || Number(settingsForCleanup.cleanup_days || 30);
      const run = /run|پاک|حذف|اجرا/.test(arg);
      const result = await runChatCleanup(env, {
        botId: "main",
        days,
        scope: settingsForCleanup.cleanup_scope || "both",
        mode: run ? "run" : "preview",
      });
      reply = result.candidates.length
        ? (run
            ? `🧹 ${result.left.length} چت پاک‌سازی شد.\n\n`
            : `🔍 چت‌های بی‌استفاده (بیش از ${days} روز):\n\n`) +
          result.candidates
            .slice(0, 20)
            .map((item) => `• ${item.title || item.chatId} · ${item.daysIdle} روز`)
            .join("\n") +
          (run ? "" : "\n\nبرای اجرا: /cleanup run")
        : "چت بی‌استفاده‌ای پیدا نشد.";
      break;
    }
    case "/digest":
      reply = await statsForTelegram(env, settings, botId);
      break;
    default:
      reply =
        "دستورهای مدیریتی:\n\n" +
        "/stats — آمار منشی\n" +
        "/sales — درخواست‌های اشتراک\n" +
        "/on — روشن کردن منشی\n" +
        "/off — خاموش کردن منشی\n" +
        "/away — حالت سکوت ۴ ساعته\n" +
        "/back — پایان سکوت\n" +
        "/digest — گزارش روزانهٔ منشی\n" +
        "/cleanup — چت‌های بی‌استفاده\n" +
        "/panel — لینک پنل خصوصی\n" +
        "/bots — فهرست ربات‌ها\n" +
        "/newbot <token> — ساخت ربات جدید\n" +
        "/delbot <@user|id> — حذف ربات\n" +
        "/id — نمایش شناسه گفتگو\n\n" +
        "رک بگم: تا «شناسه مدیر» را در پنل ثبت نکنی، این ربات دستورها را نمی‌شناسد و رسیدها هم به تو نمی‌رسند. اول /id بزن، عدد را در پنل → تنظیمات منشی → شناسه مدیر بگذار.";
  }
  await tg(env, "sendMessage", {
    chat_id: chatId,
    text: reply,
    link_preview_options: { is_disabled: true },
    reply_to_message_id: message?.message_id || undefined,
  }, ctx.token || (await botToken(env, botId)));
}

/* ------------------------------------------------------------------ */
/* in-bot subscription store (plan → receipt → owner approval)          */
/* ------------------------------------------------------------------ */

function supportLink(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://t.me/${raw.replace(/^@/, "")}`;
}

// The public address of this deployment. It is saved on the last webhook
// connect, so bot messages and the panels point at the same site the customer
// will open instead of guessing from the request host.
function siteUrlFrom(settings, origin = "") {
  return String(settings?.public_origin || origin || "").replace(/\/+$/, "");
}

function adminPanelKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "📊 آمار", callback_data: "panel:stats" }, { text: "✅ روشن", callback_data: "panel:on" }],
      [{ text: "⛔ خاموش", callback_data: "panel:off" }, { text: "🌙 سکوت ۴h", callback_data: "panel:away" }],
      [{ text: "☀️ برگشت", callback_data: "panel:back" }, { text: "🆔 آیدی", callback_data: "panel:id" }],
      [{ text: "📥 صندوق", callback_data: "panel:inbox" }, { text: "🧾 فروش", callback_data: "panel:sales" }],
      [{ text: "🧠 قابلیت‌ها", callback_data: "panel:features" }],
    ],
  };
}

function saleMenuKeyboard(settings) {
  const rows = [
    [{ text: "🛒 خرید اشتراک", callback_data: "sale:plans" }],
    [
      { text: "💳 تعرفه‌ها و روش پرداخت", callback_data: "sale:plans" },
      { text: "🧾 فرستادن رسید", callback_data: "sale:receipt" },
    ],
    [{ text: "🧠 امکانات و قابلیت‌ها", callback_data: "sale:features" }],
    [{ text: "🪟 پنل شیشه‌ای", callback_data: "sale:glass" }],
    [{ text: "👤 حساب خریداری شده", callback_data: "sale:account" }],
  ];
  const support = supportLink(settings.billing_support);
  if (support) rows.push([{ text: "💬 پشتیبانی", url: support }]);
  const site = siteUrlFrom(settings);
  if (site) rows.push([{ text: "🌐 سایت منشی", url: site }]);
  return { inline_keyboard: rows };
}

/* ------------------------------------------------------------------ */
/* command menu and help                                               */
/* ------------------------------------------------------------------ */

/* Every command `handleAdminMessage` really answers, with a short label. */
/* One icon per command, for the help text and the Telegram menu. */
const COMMAND_EMOJI = {
  start: "🚀",
  help: "❓",
  voice: "🎙",
  id: "🆔",
  subscribe: "💳",
  redeem: "🎁",
  fcoin: "🪙",
  panel: "🪟",
  stats: "📊",
  sales: "🧾",
  on: "✅",
  off: "⛔",
  away: "🌙",
  back: "☀️",
  scope: "🎯",
  approve: "👍",
  unapprove: "👎",
  block: "🚫",
  unblock: "♻️",
  inbox: "📥",
  digest: "📨",
  cleanup: "🧹",
  bots: "🤖",
  newbot: "➕",
  delbot: "🗑",
};

const ADMIN_COMMANDS = [
  { command: "panel", description: "🪟 پنل مدیریت و دکمه‌ها" },
  { command: "stats", description: "📊 آمار منشی" },
  { command: "sales", description: "🧾 درخواست‌های اشتراک" },
  { command: "on", description: "✅ روشن کردن منشی" },
  { command: "off", description: "⛔ خاموش کردن منشی" },
  { command: "away", description: "🌙 حالت سکوت ۴ ساعته" },
  { command: "back", description: "☀️ پایان سکوت" },
  { command: "scope", description: "🎯 همه یا فقط تأییدشده‌ها" },
  { command: "approve", description: "👍 تأیید مخاطب: /approve <id>" },
  { command: "unapprove", description: "👎 لغو تأیید: /unapprove <id>" },
  { command: "block", description: "🚫 مسدود کردن مخاطب: /block <id>" },
  { command: "unblock", description: "♻️ رفع مسدودی: /unblock <id>" },
  { command: "inbox", description: "📥 آخرین پیام‌های کاربران" },
  { command: "digest", description: "📨 گزارش روزانهٔ منشی" },
  { command: "cleanup", description: "🧹 پاک‌سازی چت‌های بی‌کار" },
  { command: "bots", description: "🤖 فهرست ربات‌ها" },
  { command: "newbot", description: "➕ ساخت ربات: /newbot <token>" },
  { command: "delbot", description: "🗑 حذف ربات: /delbot <id>" },
  { command: "id", description: "🆔 شناسهٔ این گفتگو" },
];

/* The list a normal user sees: what the bot answers in a private chat. */
function userCommands(settings) {
  const list = [
    { command: "start", description: "🚀 شروع و منوی اصلی" },
    { command: "help", description: "❓ راهنمای کامل قابلیت‌ها" },
  ];
  if (settings?.feature_tts === "1") list.push({ command: "voice", description: "🎙 تبدیل متن به صدا" });
  list.push(
    { command: "id", description: "🆔 شناسهٔ تلگرام من" },
    { command: "subscribe", description: "💳 تمدید اشتراک با f-coin" },
    { command: "redeem", description: "🎁 استفاده از کد هدیه" },
    { command: "fcoin", description: "🪙 موجودی f-coin" }
  );
  return list;
}

/* Three commands per row keep the help short and readable. */
function commandLines(commands) {
  const parts = commands.map((item) => `${COMMAND_EMOJI[item.command] || "▫️"} /${item.command}`);
  const rows = [];
  for (let i = 0; i < parts.length; i += 3) rows.push(parts.slice(i, i + 3).join(" · "));
  return rows.join("\n");
}

/* A list the owner typed in the panel, and the shipped one, are different
 * things: only the second follows the switches. */
const LEGACY_BOT_COMMANDS = JSON.stringify([
  { command: "start", description: "شروع و خوش‌آمدگویی" },
  { command: "help", description: "راهنمای استفاده" },
]);

function menuCommandsFor(settings) {
  let stored = [];
  try {
    stored = JSON.parse(settings?.bot_commands || "[]");
  } catch {
    stored = [];
  }
  const raw = JSON.stringify(stored);
  if (Array.isArray(stored) && stored.length && raw !== DEFAULTS.bot_commands && raw !== LEGACY_BOT_COMMANDS) {
    return stored;
  }
  return userCommands(settings);
}

/* Push the menu to Telegram: the user list for everyone, the admin list for
 * the owner's chat only. */
async function syncBotCommands(env, settings, token) {
  if (!settings) return { ok: false, skipped: true, summary: "تنظیمات پیدا نشد" };
  if (settings.feature_commands !== "1") return { ok: false, skipped: true, summary: "دستورها خاموش است" };
  if (!token) return { ok: false, skipped: true, summary: "توکن ربات ثبت نشده" };
  const users = menuCommandsFor(settings);
  const parts = [];
  const run = async (commands, scope) => {
    const payload = scope ? { commands, scope } : { commands };
    const result = await tg(env, "setMyCommands", payload, token);
    parts.push(`${scope ? "admin" : "all"}:${commands.length}${result.ok ? "" : " (خطا)"}`);
    return result;
  };
  const main = await run(users, null);
  let adminOk = true;
  const adminId = Number(String(settings.admin_chat_id || "").trim()) || 0;
  if (adminId > 0) adminOk = !!(await run(ADMIN_COMMANDS, { type: "chat", chat_id: adminId })).ok;
  return {
    ok: !!main.ok && adminOk,
    simulated: !!main.simulated,
    commandCount: users.length,
    summary: parts.join(" · "),
  };
}

/* One help text for every branch, so a feature that is on is also listed. */
function botHelpText(settings, { chatId = 0, voice = false, site = "", sales = false } = {}) {
  const isAdmin = String(chatId) === String(settings.admin_chat_id || "");
  const lines = ["🤖 منشی — راهنمای کوتاه", "", "🎛 دستورهای تو"];
  lines.push(commandLines(userCommands(settings)));
  if (isAdmin) {
    lines.push("", "🛡 دستورهای مدیر");
    lines.push(commandLines(ADMIN_COMMANDS));
  }
  if (sales) lines.push("", "🛒 خرید و تمدید از دکمه‌های همین منو انجام می‌شود.");
  if (site) lines.push("🌐 " + site);
  return lines.join("\n");
}

async function sendCustomerAccount(env, chatId, token, settings, customer, botId = "main") {
  const panelPath = (env.PANEL_SECRET || "").trim()
    ? (String(settings.public_origin || "").replace(/\/+$/, "") + "/u/" + encodeURIComponent(env.PANEL_SECRET.trim()))
    : "";
  const text =
    "👤 حساب خریداری شده\n\n" +
    "نام کاربری: " + customer.username + "\n" +
    "پلن: " + customer.plan + "\n" +
    "اعتبار تا: " + new Date(Number(customer.expires_at || 0)).toISOString().slice(0, 10) + "\n\n" +
    (panelPath ? ("🔐 پنل: " + panelPath + "\n") : "") +
    "برای تغییر رمز/نام کاربری از دکمهٔ زیر استفاده کن یا وارد پنل شو.";
  await sendAndStore(env, chatId, text, "out", null, {
    botId,
    token,
    replyMarkup: {
      inline_keyboard: [
        [{ text: "🟢 به‌روزرسانی رمز و نام کاربری", callback_data: "sale:resetcreds" }],
        [{ text: "🔁 به‌روزرسانی ربات (دستی)", callback_data: "sale:refresh" }],
        [{ text: "‹ برگشت", callback_data: "sale:menu" }],
      ],
    },
  });
}


async function sendSaleMenu(env, chatId, token, settings, extra = "") {
  const intro =
    "سلام 👋\n" +
    "من منشی‌ام؛ دستیار پاسخگویی تلگرام. کارم اینه که وقتی نیستی، مشتری‌ات بی‌جواب نمونه.\n\n" +
    "اگر می‌خوای اشتراک بگیری، از دکمهٔ پایین شروع کن. " +
    (Boolean(String(settings?.admin_chat_id || "").trim())
      ? "رسیدت را که فرستادی، خودم می‌برم برای مدیر و بعد از تأیید، پنل و رباتت فعال می‌شه."
      : "رسیدت را که فرستادی، ثبت می‌شه؛ اما ارسال به مدیر هنوز فعال نیست.") +
    "\n\n🎛 /help راهنما · 🆔 /id شناسهٔ من" +
    (settings?.feature_tts === "1" ? " · 🎙 /voice" : "");
  await tg(
    env,
    "sendMessage",
    {
      chat_id: chatId,
      text: `${extra}${extra ? "\n\n" : ""}${intro}`,
      reply_markup: saleMenuKeyboard(settings),
      link_preview_options: { is_disabled: true },
    },
    token
  );
}

async function salePlansText(env) {
  const settings = await getSettings(env);
  const lines = ["💳 تعرفه‌ها\n"];
  for (const plan of planQuotes(SALE_PLANS, settings)) {
    const price = !plan.price
      ? "رایگان"
      : plan.discount
        ? `${plan.price.toLocaleString("fa-IR")} تومان / ماه — ${plan.discount.toLocaleString("fa-IR")}٪ تخفیف (قیمت اصلی ${plan.basePrice.toLocaleString("fa-IR")})`
        : `${plan.price.toLocaleString("fa-IR")} تومان / ماه`;
    lines.push(
      `• ${plan.title} — ${price}\n` +
        `   ${plan.botLimit} ربات · ${plan.messageLimit.toLocaleString("fa-IR")} پاسخ خودکار · ${plan.operators} اپراتور`
    );
  }
  lines.push("\nپرداخت کارت‌به‌کارت است. بعد از واریز، عکس رسید را همین‌جا بفرست.");
  if (settings.billing_card) {
    lines.push(
      `\n💳 کارت: ${settings.billing_card}${settings.billing_holder ? `\nبه نام: ${settings.billing_holder}` : ""}`
    );
  } else {
    lines.push("\nشمارهٔ کارت هنوز ثبت نشده؛ برای دریافتش به پشتیبانی پیام بده.");
  }
  return lines.join("\n");
}

function salePlanKeyboard(settings = {}) {
  return {
    inline_keyboard: [
      ...planQuotes(SALE_PLANS, settings).map((plan) => [
        {
          text: `${plan.title} · ${plan.price ? `${plan.price.toLocaleString("fa-IR")} ت` : "رایگان"}`,
          callback_data: `sale:plan:${plan.id}`,
        },
      ]),
      [{ text: "‹ برگشت", callback_data: "sale:menu" }],
    ],
  };
}

function saleMonthKeyboard(planId, settings = {}) {
  const plan = planQuote(planId, settings);
  const buttons = RENEW_MONTHS.map((months) => ({
    text: `${months} ماه · ${(plan.price * months).toLocaleString("fa-IR")} ت`,
    callback_data: `sale:months:${planId}:${months}`,
  }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push([{ text: "‹ برگشت", callback_data: "sale:plans" }]);
  return { inline_keyboard: rows };
}

async function isSalesBot(env, botId) {
  if (!botId || botId === "main") return true;
  const row = await env.DB.prepare("SELECT customer_id FROM bots WHERE id = ?").bind(botId).first();
  return Number(row?.customer_id || 0) === 0;
}

async function handleSaleCallback(env, query, ctx) {
  const data = String(query.data || "");
  if (!data.startsWith("sale:")) return false;
  const botId = ctx.botId || "main";
  const token = ctx.token || (await botToken(env, botId));
  const chatId = query.message?.chat?.id;
  if (!chatId) return true;
  const settings = await getSettingsForBot(env, botId);
  const adminId = Number(settings.admin_chat_id || 0);
  const isAdmin = adminId > 0 && Number(query.from?.id) === adminId;
  const answer = (text, alert = false) =>
    tg(env, "answerCallbackQuery", { callback_query_id: query.id, text, show_alert: alert }, token);

  if (data.startsWith("sale:ok:") || data.startsWith("sale:no:")) {
    if (!isAdmin) {
      await answer("این دکمه فقط برای مدیر است.", true);
      return true;
    }
    const id = Number(data.split(":")[2]);
    const sale = await env.DB.prepare("SELECT * FROM sales WHERE id = ?").bind(id).first();
    if (!sale) {
      await answer("درخواست پیدا نشد.");
      return true;
    }
    if (sale.status === "approved") {
      await answer("قبلاً تأیید شده.");
      return true;
    }
    if (data.startsWith("sale:no:")) {
      await env.DB.prepare("UPDATE sales SET status = 'rejected', updated_at = ? WHERE id = ?")
        .bind(Date.now(), id)
        .run();
      await tg(
        env,
        "sendMessage",
        {
          chat_id: sale.chat_id,
          text: "❌ رسیدت تأیید نشد.\nدلیلش را از پشتیبانی بپرس یا رسید درست را دوباره بفرست.",
        },
        token
      );
      await tg(
        env,
        "editMessageText",
        {
          chat_id: chatId,
          message_id: query.message.message_id,
          text: `❌ درخواست #${id} رد شد.`,
        },
        token
      );
      await answer("رد شد و به مشتری اطلاع داده شد.");
      return true;
    }
    try {
      const result = await approveSale(env, sale, ctx.origin || "");
      await tg(
        env,
        "editMessageText",
        {
          chat_id: chatId,
          message_id: query.message.message_id,
          text: `✅ درخواست #${id} تأیید شد.\nمشتری: ${result.customer.name}\nکاربری: @${result.customer.username}`,
        },
        token
      );
      await answer("تأیید شد؛ پنل و ربات برای مشتری ارسال شد.");
    } catch (error) {
      await answer(String(error?.message || "خطا در تأیید").slice(0, 180), true);
    }
    return true;
  }

  if (data === "sale:menu") {
    await tg(
      env,
      "editMessageText",
      {
        chat_id: chatId,
        message_id: query.message.message_id,
        text: "چی می‌خوای؟",
        reply_markup: saleMenuKeyboard(settings),
      },
      token
    );
    await answer("");
    return true;
  }
  if (data === "sale:features") {
    await tg(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text: botHelpText(settings, { chatId, voice: settings.feature_tts === "1", site: siteUrlFrom(settings), sales: true }),
        link_preview_options: { is_disabled: true },
      },
      token
    );
    await answer("");
    return true;
  }
  if (data === "sale:glass") {
    const customer = await customerForTelegramUser(env, query.from?.id || chatId);
    const panelPath = (env.PANEL_SECRET || "").trim()
      ? (String(settings.public_origin || "").replace(/\/+$/, "") + "/u/" + encodeURIComponent(env.PANEL_SECRET.trim()))
      : "";
    const text =
      "🪟 پنل شیشه‌ای\n\n" +
      "• 🔐 ورود به حساب کاربر: نام کاربری و رمز خود را از اینجا بگیرید.\n" +
      "• 🧠 قابلیت‌ها: فهرست قابلیت‌های رایگان و پولی، با امکان تنظیم.\n" +
      "• 👤 مدیریت حساب کاربری: مشخصات، پلن، تمدید و تغییر رمز.\n\n" +
      (panelPath ? ("🔗 پنل وب: " + panelPath + "\n") : "") +
      (customer ? ("👤 حساب: " + customer.username + " | پلن: " + customer.plan) : "حسابی هنوز فعال نیست.");
    await tg(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔐 ورود / اعتبارنامه", callback_data: "sale:account" }],
            [{ text: "🧠 قابلیت‌ها", callback_data: "sale:features" }],
            [{ text: "👤 مدیریت حساب", callback_data: "sale:account" }],
            [{ text: "‹ برگشت", callback_data: "sale:menu" }],
          ],
        },
      },
      token
    );
    await answer("");
    return true;
  }
  if (data === "sale:account") {
    const customer = await customerForTelegramUser(env, query.from?.id || chatId);
    if (!customer || String(customer.status || "") !== "active") {
      await tg(env, "sendMessage", { chat_id: chatId, text: "شما هنوز حساب فعالی ندارید. از «خرید اشتراک» شروع کنید.", reply_markup: saleMenuKeyboard(settings) }, token);
      await answer("");
      return true;
    }
    await sendCustomerAccount(env, chatId, token, settings, customer, "main");

    await answer("");
    return true;
  }
  if (data === "sale:resetcreds") {
    const customer = await customerForTelegramUser(env, query.from?.id || chatId);
    if (!customer) { await answer("حسابی پیدا نشد.", true); return true; }
    const newPassword = "M-" + Math.random().toString(36).slice(2, 10);
    await env.DB.prepare("UPDATE customers SET pass_hash = ?, session_epoch = COALESCE(session_epoch, 0) + 1 WHERE id = ?").bind(await hashPassword(newPassword), customer.id).run();
    await tg(env, "sendMessage", { chat_id: chatId, text: "✅ اعتبارنامهٔ جدید:\n👤 " + customer.username + "\n🔑 " + newPassword + "\n\nپس از ورود، رمز را از پنل عوض کن." }, token);
    await answer("رمز جدید ارسال شد.");
    return true;
  }
  if (data === "sale:refresh") {
    const customer = await customerForTelegramUser(env, query.from?.id || chatId);
    if (!customer) { await answer("حسابی پیدا نشد.", true); return true; }
    await tg(env, "sendMessage", { chat_id: chatId, text: "🔁 تنظیمات ربات از پنل تازه شد. (به‌روزرسانی خودکار هم هر دقیقه انجام می‌شود.)", reply_markup: saleMenuKeyboard(settings) }, token);
    await answer("به‌روزرسانی انجام شد.");
    return true;
  }
  if (data === "sale:plans") {
    await tg(
      env,
      "sendMessage",
      { chat_id: chatId, text: await salePlansText(env), reply_markup: salePlanKeyboard(settings) },
      token
    );
    await answer("");
    return true;
  }
  if (data.startsWith("sale:plan:")) {
    const planId = data.split(":")[2];
    if (!SALE_PLANS.includes(planId)) {
      await answer("این پلن موجود نیست.", true);
      return true;
    }
    const plan = planOf(planId);
    await tg(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text: `پلن «${plan.title}» — چند ماه؟`,
        reply_markup: saleMonthKeyboard(planId, settings),
      },
      token
    );
    await answer("");
    return true;
  }
  if (data.startsWith("sale:months:")) {
    const [, , planId, rawMonths] = data.split(":");
    const months = Number(rawMonths) || 1;
    if (!SALE_PLANS.includes(planId) || !RENEW_MONTHS.includes(months)) {
      await answer("انتخاب نامعتبر است.", true);
      return true;
    }
    await env.DB.prepare(
      "UPDATE sales SET status = 'canceled', updated_at = ? WHERE chat_id = ? AND status = 'awaiting_receipt'"
    )
      .bind(Date.now(), chatId)
      .run();
    const amount = saleAmount(planId, months, settings);
    const result = await env.DB.prepare(
      `INSERT INTO sales(bot_id, chat_id, telegram_user_id, name, username, plan, months, amount, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_receipt', ?, ?)`
    )
      .bind(
        botId,
        chatId,
        Number(query.from?.id || chatId),
        [query.from?.first_name, query.from?.last_name].filter(Boolean).join(" ").slice(0, 60),
        query.from?.username || "",
        planId,
        months,
        amount,
        Date.now(),
        Date.now()
      )
      .run();
    const saleId = Number(result.meta?.last_row_id);
    const settingsNow = await getSettings(env);
    const pay =
      `🧾 سفارش #${saleId}\n` +
      `پلن: ${planOf(planId).title} · ${months} ماه\n` +
      `مبلغ: ${amount.toLocaleString("fa-IR")} تومان\n\n` +
      (settingsNow.billing_card
        ? `کارت: ${settingsNow.billing_card}\n${settingsNow.billing_holder ? `به نام: ${settingsNow.billing_holder}\n` : ""}\n`
        : "شمارهٔ کارت را از پشتیبانی بگیر.\n\n") +
      (Boolean(String(settingsNow.admin_chat_id || "").trim())
        ? "بعد از واریز، عکس رسید را همین‌جا بفرست. من می‌برم برای مدیر؛ بعد از تأیید، پنل و مشخصات ورودت را همین‌جا می‌فرستم."
        : "بعد از واریز، عکس رسید را همین‌جا بفرست. رسیدت ثبت می‌شه، اما ارسال به مدیر هنوز فعال نیست.");
    await tg(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text: pay,
        reply_markup: { inline_keyboard: [[{ text: "📤 فرستادن رسید", callback_data: "sale:receipt" }]] },
      },
      token
    );
    await answer("سفارش ثبت شد.");
    return true;
  }
  if (data === "sale:receipt") {
    const draft = await env.DB.prepare(
      "SELECT * FROM sales WHERE chat_id = ? AND status = 'awaiting_receipt' ORDER BY id DESC LIMIT 1"
    )
      .bind(chatId)
      .first();
    await tg(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text: draft
          ? `سفارش #${draft.id} · ${draft.amount.toLocaleString("fa-IR")} تومان\nعکس رسید را همین‌جا بفرست.`
          : "اول یک پلن انتخاب کن؛ بعد رسید را می‌فرستی.",
        reply_markup: draft ? undefined : salePlanKeyboard(settings),
      },
      token
    );
    await answer("");
    return true;
  }
  await answer("");
  return true;
}

function receiptMedia(message) {
  const photo = Array.isArray(message?.photo) && message.photo.length
    ? message.photo[message.photo.length - 1]
    : null;
  if (photo?.file_id) return { fileId: photo.file_id, type: "photo" };
  if (message?.document?.file_id) return { fileId: message.document.file_id, type: "document" };
  return null;
}

const RECEIPT_HINT = /(رسید|فیش|واریز|پرداخت|تراکنش|پرداختی|receipt|payment|transfer)/i;
function isReceiptMessage(message) {
  const text = [
    message?.caption,
    message?.text,
    message?.reply_to_message?.caption,
    message?.reply_to_message?.text,
  ]
    .filter(Boolean)
    .join(" ");
  return RECEIPT_HINT.test(text);
}

async function createReceipt(
  env,
  message,
  { botId = "main", token = null, settings, source = "chat", businessConnectionId = "", allowWithoutHint = false } = {}
) {
  const media = receiptMedia(message);
  const chatId = message?.chat?.id;
  if (!media || !chatId) return null;
  if (!allowWithoutHint && !isReceiptMessage(message)) return null;
  const from = message.from || {};
  const caption = String(message.caption || "").trim().slice(0, 900);
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ").slice(0, 80);
  const connectionId = String(businessConnectionId || message.business_connection_id || "").trim();
  const createdAt = Date.now();
  const result = await env.DB.prepare(
    `INSERT INTO receipts(bot_id, chat_id, telegram_user_id, name, username, file_id, file_type,
       caption, source, business_connection_id, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
  )
    .bind(
      String(botId || "main"),
      chatId,
      Number(from.id || chatId),
      name,
      String(from.username || "").slice(0, 60),
      media.fileId,
      media.type,
      caption,
      String(source || "chat").slice(0, 30),
      connectionId,
      createdAt
    )
    .run();
  const id = Number(result.meta?.last_row_id || 0);
  const sendToken = token || (botId === "main" ? null : await botToken(env, botId));
  const adminId = Number(settings?.admin_chat_id || 0);
  const details =
    `🧾 رسید #${id}\n` +
    `👤 ${name || "کاربر"}${from.username ? ` (@${from.username})` : ""}\n` +
    `🆔 ${chatId}\n` +
    `📎 ${media.type === "photo" ? "عکس" : "فایل"}` +
    (caption ? `\n📝 ${caption.slice(0, 500)}` : "") +
    `\n🕒 ${new Date(createdAt).toLocaleString("fa-IR", { timeZone: settings?.timezone || "Asia/Tehran" })}`;
  const buttons = {
    inline_keyboard: [
      [
        { text: "✅ تأیید رسید", callback_data: `receipt:ok:${id}` },
        { text: "❌ رد رسید", callback_data: `receipt:no:${id}` },
      ],
    ],
  };
  let forwarded = false;
  if (adminId) {
    const copied = await tgWithRetry(
      env,
      "copyMessage",
      {
        chat_id: adminId,
        from_chat_id: chatId,
        message_id: message.message_id,
        caption: details.slice(0, 1024),
        reply_markup: buttons,
      },
      sendToken,
      { botId }
    );
    forwarded = !!copied.ok;
    if (!forwarded) {
      const method = media.type === "photo" ? "sendPhoto" : "sendDocument";
      const field = media.type === "photo" ? "photo" : "document";
      const sent = await tg(
        env,
        method,
        {
          chat_id: adminId,
          [field]: media.fileId,
          caption: details.slice(0, 1024),
          reply_markup: buttons,
        },
        sendToken
      );
      forwarded = !!sent.ok;
      if (!forwarded) {
        const textSent = await tgWithRetry(
          env,
          "sendMessage",
          { chat_id: adminId, text: details, reply_markup: buttons, link_preview_options: { is_disabled: true } },
          sendToken,
          { botId }
        );
        forwarded = !!textSent.ok;
      }
    }
  } else {
    await logAudit(env, "receipt.no_owner", `#${id} chat=${chatId}`, "telegram");
  }
  // The owner writes the whole message in the panel, so the wording can
  // change without a deploy. An empty value falls back to the default text.
  // {id} becomes the receipt number.
  const receiptText = receiptTemplateOf(settings).replace(/\{id\}/g, String(id));
  const confirmPayload = {
    chat_id: chatId,
    text: forwarded
      ? receiptText
      : receiptFailTemplateOf(settings)
          .replace(/\{reason\}/g, adminId ? " (ارسال ناموفق بود)" : " (ارسال به مدیر فعال نیست)")
          .replace(/\{id\}/g, String(id)),
    link_preview_options: { is_disabled: true },
  };
  if (connectionId) confirmPayload.business_connection_id = connectionId;
  await tgWithRetry(env, "sendMessage", confirmPayload, sendToken, { botId });
  await logAudit(env, "receipt.created", `#${id} chat=${chatId} source=${source}`, "telegram");
  return { id, forwarded, media };
}

async function handleReceiptCallback(env, query, ctx) {
  const data = String(query.data || "");
  if (!data.startsWith("receipt:")) return false;
  const botId = ctx.botId || "main";
  const token = ctx.token || (await botToken(env, botId));
  const settings = await getSettingsForBot(env, botId);
  const adminId = Number(settings.admin_chat_id || 0);
  const chatId = query.message?.chat?.id;
  const answer = (text, alert = false) =>
    tg(env, "answerCallbackQuery", { callback_query_id: query.id, text, show_alert: alert }, token);
  if (!adminId || Number(query.from?.id) !== adminId) {
    await answer("این دکمه فقط برای مدیر است.", true);
    return true;
  }
  const [, action, rawId] = data.split(":");
  const id = Number(rawId);
  if (!["ok", "no"].includes(action) || !id) {
    await answer("درخواست نامعتبر است.", true);
    return true;
  }
  const receipt = await env.DB.prepare("SELECT * FROM receipts WHERE id = ?").bind(id).first();
  if (!receipt) {
    await answer("رسید پیدا نشد.", true);
    return true;
  }
  if (receipt.status !== "pending") {
    await answer("این رسید قبلاً بررسی شده است.");
    return true;
  }
  const approved = action === "ok";
  await env.DB.prepare(
    "UPDATE receipts SET status = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?"
  )
    .bind(approved ? "approved" : "rejected", Date.now(), String(query.from?.id || ""), id)
    .run();
  const payload = {
    chat_id: receipt.chat_id,
    text: approved
      ? `✅ رسید شما تأیید شد.\nکد پیگیری: #${id}\nممنون از پرداخت شما.`
      : `❌ رسید شما رد شد.\nکد پیگیری: #${id}\nبرای بررسی بیشتر به پشتیبانی پیام دهید.`,
    link_preview_options: { is_disabled: true },
  };
  if (receipt.business_connection_id) payload.business_connection_id = receipt.business_connection_id;
  await tgWithRetry(env, "sendMessage", payload, token, { botId });
  const summary = approved ? "✅ تأیید شد" : "❌ رد شد";
  if (chatId && query.message?.message_id) {
    const caption = String(query.message.caption || `رسید #${id}`);
    const edited = await tg(
      env,
      "editMessageCaption",
      {
        chat_id: chatId,
        message_id: query.message.message_id,
        caption: `${caption}\n\n${summary}`.slice(0, 1024),
        reply_markup: { inline_keyboard: [] },
      },
      token
    );
    if (!edited.ok) {
      await tg(
        env,
        "editMessageText",
        {
          chat_id: chatId,
          message_id: query.message.message_id,
          text: `رسید #${id} — ${summary}`,
          reply_markup: { inline_keyboard: [] },
        },
        token
      );
    }
  }
  await logAudit(env, approved ? "receipt.approved" : "receipt.rejected", `#${id}`, "telegram");
  await answer(
    approved ? "رسید تأیید شد و به مشتری اطلاع داده شد." : "رسید رد شد و به مشتری اطلاع داده شد."
  );
  return true;
}

async function adminReceipts(env) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM receipts
     ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC
     LIMIT 100`
  ).all();
  return {
    receipts: (results || []).map((row) => ({
      id: Number(row.id),
      chatId: Number(row.chat_id),
      name: row.name || "",
      username: row.username || "",
      fileId: row.file_id,
      fileType: row.file_type,
      caption: row.caption || "",
      source: row.source || "chat",
      status: row.status,
      createdAt: Number(row.created_at || 0),
      reviewedAt: Number(row.reviewed_at || 0),
    })),
  };
}

async function adminReceiptAction(request, env, id, action) {
  const receipt = await env.DB.prepare("SELECT * FROM receipts WHERE id = ?").bind(id).first();
  if (!receipt) throw new ApiError(404, "رسید پیدا نشد.");
  if (receipt.status !== "pending") throw new ApiError(409, "این رسید قبلاً بررسی شده است.");
  const approved = action === "approve";
  await env.DB.prepare(
    "UPDATE receipts SET status = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?"
  )
    .bind(approved ? "approved" : "rejected", Date.now(), "panel", id)
    .run();
  const token = await botToken(env, receipt.bot_id);
  const payload = {
    chat_id: receipt.chat_id,
    text: approved
      ? `✅ رسید شما تأیید شد.\nکد پیگیری: #${id}\nممنون از پرداخت شما.`
      : `❌ رسید شما رد شد.\nکد پیگیری: #${id}\nبرای بررسی بیشتر به پشتیبانی پیام دهید.`,
    link_preview_options: { is_disabled: true },
  };
  if (receipt.business_connection_id) payload.business_connection_id = receipt.business_connection_id;
  await tgWithRetry(env, "sendMessage", payload, token, { botId: receipt.bot_id });
  await logAudit(env, approved ? "receipt.approved" : "receipt.rejected", `#${id} panel`, clientIp(request));
  return { ok: true, ...(await adminReceipts(env)) };
}

async function handleSaleReceipt(env, message, { botId = "main", token = null, settings }) {
  if (!(await isSalesBot(env, botId))) return false;
  const chatId = message.chat.id;
  const fileId =
    (Array.isArray(message.photo) && message.photo[message.photo.length - 1]?.file_id) ||
    message.document?.file_id ||
    "";
  if (!fileId) return false;
  const draft = await env.DB.prepare(
    "SELECT * FROM sales WHERE chat_id = ? AND status = 'awaiting_receipt' ORDER BY id DESC LIMIT 1"
  )
    .bind(chatId)
    .first();
  if (!draft) {
    await tg(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text: "رسید گرفتم، ولی سفارشی در جریان نیست. اول پلن را انتخاب کن.",
        reply_markup: salePlanKeyboard(settings),
      },
      token
    );
    return true;
  }
  await env.DB.prepare(
    "UPDATE sales SET status = 'review', receipt_file_id = ?, receipt_type = ?, updated_at = ? WHERE id = ?"
  )
    .bind(fileId, message.photo ? "photo" : "document", Date.now(), draft.id)
    .run();
  const ownerChat = String(settings.admin_chat_id || "").trim();
  let forwardedToOwner = false;
  const details =
    `🧾 درخواست اشتراک #${draft.id}\n` +
    `نام: ${[message.from?.first_name, message.from?.last_name].filter(Boolean).join(" ") || "—"}\n` +
    `یوزرنیم: ${message.from?.username ? `@${message.from.username}` : "—"}\n` +
    `آیدی: ${chatId}\n` +
    `پلن: ${planOf(draft.plan).title} · ${draft.months} ماه\n` +
    `مبلغ: ${draft.amount.toLocaleString("fa-IR")} تومان\n` +
    `تاریخ: ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  if (ownerChat) {
    const buttons = {
      inline_keyboard: [
        [
          { text: "✅ تأیید و فعال‌سازی", callback_data: `sale:ok:${draft.id}` },
          { text: "❌ رد", callback_data: `sale:no:${draft.id}` },
        ],
      ],
    };
    const copied = await tg(
      env,
      "copyMessage",
      {
        chat_id: ownerChat,
        from_chat_id: chatId,
        message_id: message.message_id,
        caption: details,
        reply_markup: buttons,
      },
      token
    );
    forwardedToOwner = !!copied.ok;
    if (!copied.ok) {
      const sent = await tg(
        env,
        "sendMessage",
        { chat_id: ownerChat, text: `${details}\n\n(عکس رسید: ${fileId})`, reply_markup: buttons },
        token
      );
      forwardedToOwner = !!sent.ok;
    }
  } else {
    await logAudit(env, "sale.receipt_no_owner", `#${draft.id} ${chatId}`, "telegram");
  }
  await tg(
    env,
    "sendMessage",
    {
      chat_id: chatId,
      text: forwardedToOwner
        ? `✅ رسید سفارش #${draft.id} ثبت شد و برای مدیر رفت.\n` +
          "بعد از تأیید، همین‌جا خبرت می‌کنم و مشخصات ورود به پنل را می‌فرستم. معمولاً طولی نمی‌کشد."
        : `✅ رسید سفارش #${draft.id} ثبت شد، اما برای مدیر ارسال نشد${
            ownerChat ? " (ارسال ناموفق بود)" : " (ارسال به مدیر فعال نیست)"
          }.\n` +
          `کد پیگیری: #${draft.id}`,
    },
    token
  );
  return true;
}

async function uniqueCustomerUsername(env, wanted) {
  const base =
    String(wanted || "user")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, "")
      .slice(0, 30) || "user";
  let candidate = base;
  for (let i = 0; i < 6; i += 1) {
    const clash =
      (await env.DB.prepare("SELECT 1 AS x FROM customers WHERE username = ?").bind(candidate).first()) ||
      (await env.DB.prepare("SELECT 1 AS x FROM customer_users WHERE username = ?")
        .bind(candidate)
        .first());
    if (!clash) return candidate;
    candidate = `${base}${randomHex(1)}`;
  }
  return `user${randomHex(3)}`;
}

async function approveSale(env, sale, origin = "") {
  if (sale.status === "approved") throw new ApiError(409, "این درخواست قبلاً تأیید شده است.");
  const planId = Object.hasOwn(CUSTOMER_PLANS, sale.plan) ? sale.plan : "pro";
  const plan = planOf(planId);
  const days = Math.max(1, Number(sale.months || 1) * PLAN_MONTH_DAYS);
  const existing = await env.DB.prepare("SELECT * FROM customers WHERE telegram_chat_id = ?")
    .bind(String(sale.chat_id))
    .first();
  const settings = await getSettings(env);
  // The row keeps the price of one month, so a multi-month payment is divided
  // by the months it covers. With a plan price set in the panel this is more
  // than the catalogue price, so the row is stored as a paid account.
  const saleMonths = Math.max(1, Number(sale.months || 1) || 1);
  const paidTotal = Math.max(0, Number(sale.amount || 0) || 0);
  const paidPrice = paidTotal > 0 ? Math.round(paidTotal / saleMonths) : planPriceOf(planId, settings);
  const base = String(origin || settings.public_origin || "").replace(/\/+$/, "");
  const panelPath = (env.PANEL_SECRET || "").trim()
    ? `${base}/u/${encodeURIComponent(env.PANEL_SECRET.trim())}`
    : "";
  let customer;
  let password = "";
  if (existing) {
    await env.DB.prepare(
      "UPDATE customers SET plan = ?, price = ?, bot_limit = ?, status = 'active', expires_at = ? WHERE id = ?"
    )
      .bind(
        planId,
        paidPrice,
        Math.max(Number(existing.bot_limit || 1), plan.botLimit),
        Math.max(Date.now(), Number(existing.expires_at || 0)) + days * 86400_000,
        existing.id
      )
      .run();
    customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?").bind(existing.id).first();
  } else {
    const username = await uniqueCustomerUsername(env, `tg${sale.telegram_user_id}`);
    password = `M-${randomHex(4)}`;
    await env.DB.prepare(
      `INSERT INTO customers(username, name, email, phone, company, pass_hash, plan, status, price,
         bot_limit, expires_at, session_epoch, note, created_at, last_login, telegram_chat_id, notify_telegram, message_limit)
       VALUES (?, ?, '', '', '', ?, ?, 'active', ?, ?, ?, 0, ?, ?, 0, ?, 1, 0)`
    )
      .bind(
        username,
        String(sale.name || sale.username || `کاربر ${sale.chat_id}`).slice(0, 60),
        await hashPassword(password),
        planId,
        paidPrice,
        plan.botLimit,
        Date.now() + days * 86400_000,
        `خرید از ربات · سفارش #${sale.id} · ${sale.amount} تومان`,
        Date.now(),
        String(sale.chat_id)
      )
      .run();
    customer = await env.DB.prepare("SELECT * FROM customers ORDER BY id DESC LIMIT 1").first();
    if (customer) await ensureReferralCode(env, customer);
  }
  await env.DB.prepare("UPDATE sales SET status = 'approved', customer_id = ?, updated_at = ? WHERE id = ?")
    .bind(customer.id, Date.now(), sale.id)
    .run();
  const loginLines = existing
    ? `اشتراکت تمدید شد ✅\nپلن: ${escapeHtml(plan.title)} · ${sale.months} ماه\nاعتبار تا: ${new Date(
        customer.expires_at
      )
        .toISOString()
        .slice(0, 10)}`
    : `حسابت ساخته شد ✅\n\n👤 نام کاربری: <code>${escapeHtml(customer.username)}</code>\n🔑 رمز موقت: <code>${escapeHtml(password)}</code>\n\nبعد از اولین ورود، رمز را از بخش «اشتراک» عوض کن.`;
  const botLink = settings.bot_username ? `https://t.me/${escapeHtml(settings.bot_username)}` : "";
  const message =
    `${loginLines}\n\n` +
    (panelPath ? `🔐 پنل مدیریتت: ${escapeHtml(panelPath)}\n` : "") +
    (botLink ? `🤖 ربات منشی: ${botLink}\n\n` : "\n") +
    "از پنل می‌تونی رباتت را اضافه کنی، قواعد جواب دادن را بنویسی و ساعت کاری را تنظیم کنی.\n\n" +
    "برای اضافه کردن ربات: توکنش را از @BotFather بگیر و در «ربات‌های من» بگذار.\n" +
    "برای اتصال به تلگرام خودت: در تلگرام Settings → Chat Automation ربات را اضافه کن و اجازهٔ پاسخ بده.\n\n" +
    "مشخصات ورود را گم کردی؟ /start بزن → «👤 حساب خریداری شده».";
  const delivered = await notifyCustomer(env, { ...customer, notify_telegram: 1 }, message, { parseMode: "HTML" });
  if (!delivered) {
    await tg(env, "sendMessage", {
      chat_id: sale.chat_id,
      text: message,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    }).catch(() => {});
  }
  await logAudit(env, "sale.approved", `#${sale.id} ${customer.username}`, "telegram");
  return { customer };
}

async function adminSales(env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM sales WHERE status IN ('review', 'awaiting_receipt') ORDER BY id DESC LIMIT 100"
  ).all();
  return {
    sales: (results || []).map((row) => ({
      id: Number(row.id),
      chatId: Number(row.chat_id),
      name: row.name || "",
      username: row.username || "",
      plan: row.plan,
      planTitle: planOf(row.plan).title,
      months: Number(row.months),
      amount: Number(row.amount),
      status: row.status,
      createdAt: Number(row.created_at || 0),
    })),
  };
}

async function adminSaleAction(request, env, id, action) {
  const sale = await env.DB.prepare("SELECT * FROM sales WHERE id = ?").bind(id).first();
  if (!sale) throw new ApiError(404, "درخواست پیدا نشد.");
  if (action === "approve") {
    const origin = new URL(request.url).origin;
    const result = await approveSale(env, sale, origin);
    return { ok: true, customer: customerSummary(result.customer), ...(await adminSales(env)) };
  }
  await env.DB.prepare("UPDATE sales SET status = 'rejected', updated_at = ? WHERE id = ?")
    .bind(Date.now(), id)
    .run();
  await tg(env, "sendMessage", {
    chat_id: sale.chat_id,
    text: "❌ رسیدت تأیید نشد. برای بررسی بیشتر به پشتیبانی پیام بده.",
  }).catch(() => {});
  return { ok: true, ...(await adminSales(env)) };
}

/* Keyword auto-delete -------------------------------------------------- */

const KEYWORD_DELETE_LIMIT = 50;

// Persian/Arabic text arrives with different letter shapes (ي/ی، ك/ک),
// zero-width joiners and Persian digits. Normalising both sides keeps the
// match sensitive to the word no matter how the sender typed it.
function normalizeKeywordText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[يى]/g, "ی")
    .replace(/[ك]/g, "ک")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, " ")
    .trim();
}

// Parsed keyword lists are cached by their raw setting text: a busy group can
// deliver dozens of messages a second and normalising the same list each time
// is wasted work. Any settings change produces a new raw text, so the cache
// can never serve a stale list.
const keywordListCache = new Map();

function keywordDeleteList(settings) {
  const raw = String(settings.delete_keywords || "");
  const cached = keywordListCache.get(raw);
  if (cached) return cached;
  const list = raw
    .split(/[,\n،]/)
    .map((line) => {
      const text = String(line || "").trim();
      // A leading "=" asks for a whole-word match, so "=لینک" does not delete
      // a message that only says "لینکدونی".
      const exact = text.startsWith("=");
      return { word: normalizeKeywordText(exact ? text.slice(1) : text), exact };
    })
    .filter((entry) => entry.word)
    .slice(0, KEYWORD_DELETE_LIMIT);
  if (keywordListCache.size > 200) keywordListCache.clear();
  keywordListCache.set(raw, list);
  return list;
}

const KEYWORD_WORD_CHAR = /[\p{L}\p{N}]/u;

function matchDeleteKeyword(text, keywords) {
  const normalized = normalizeKeywordText(text);
  if (!normalized) return "";
  for (const { word, exact } of keywords) {
    if (!exact) {
      if (normalized.includes(word)) return word;
      continue;
    }
    let index = normalized.indexOf(word);
    while (index !== -1) {
      const before = normalized[index - 1] || "";
      const after = normalized[index + word.length] || "";
      if (!KEYWORD_WORD_CHAR.test(before) && !KEYWORD_WORD_CHAR.test(after)) return word;
      index = normalized.indexOf(word, index + 1);
    }
  }
  return "";
}

// The scan covers everything a reader of the message can see or open: text,
// caption, link targets behind button-looking text, and the name of a sent
// file. Spam that hides its link behind a word is caught the same way.
function keywordDeleteScanText(message) {
  const parts = [message.text, message.caption].filter(Boolean);
  const entities = [...(message.entities || []), ...(message.caption_entities || [])];
  for (const entity of entities) {
    if (entity.url) parts.push(entity.url);
  }
  for (const file of [message.document, message.audio, message.video, message.animation]) {
    if (file && file.file_name) parts.push(file.file_name);
  }
  return parts.join(" ");
}

// Removes the message that carried the keyword right when it arrives. In
// groups/channels Telegram's deleteMessage works while the bot is an admin; in
// Business private chats the bot deletes on the owner's behalf.
async function keywordDeleteMessage(env, message, settings, { botId = "main", token = null, businessConnectionId = "" } = {}) {
  if (String(settings.feature_keyword_delete || "1") !== "1") return false;
  if (!message || message.from?.is_bot) return false;
  const chatId = message.chat?.id;
  if (!chatId || message.message_id == null) return false;
  const adminId = Number(settings.admin_chat_id || 0);
  if (adminId && Number(chatId) === adminId) return false;
  const keywords = keywordDeleteList(settings);
  if (!keywords.length) return false;
  const word = matchDeleteKeyword(keywordDeleteScanText(message), keywords);
  if (!word) return false;
  let result = null;
  try {
    result = businessConnectionId
      ? await tg(
          env,
          "deleteBusinessMessages",
          { business_connection_id: businessConnectionId, message_ids: [message.message_id] },
          token
        )
      : await tg(env, "deleteMessage", { chat_id: chatId, message_id: message.message_id }, token);
  } catch (error) {
    await logAudit(env, "keyword.delete_failed", chatId + " · " + word + " · " + error.message, "telegram");
    return false;
  }
  if (!result || !result.ok) {
    await logAudit(
      env,
      "keyword.delete_failed",
      chatId + " · " + word + " · " + String(result?.description || "no answer"),
      "telegram"
    );
    return false;
  }
  await logAudit(env, "keyword.delete", chatId + " · " + message.message_id + " · " + word, "telegram");
  try {
    await env.DB.prepare("UPDATE messages SET deleted_by_bot = 1 WHERE tg_message_id = ? AND bot_id = ?")
      .bind(Number(message.message_id), String(botId || "main"))
      .run();
  } catch {}
  return true;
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

  if (update.edited_business_message) {
    await logAudit(env, "business.update", Object.keys(update).join(","), "telegram");
    const settings = await getSettingsForBot(env, botId);
    const businessMessage = update.edited_business_message;
    const businessToken = token || (botId === "main" ? null : await botToken(env, botId));
    const removed = await keywordDeleteMessage(env, businessMessage, settings, {
      botId,
      token: businessToken,
      businessConnectionId: String(businessMessage.business_connection_id || ""),
    });
    if (removed) return;
    const plan = editedNoticePlan(settings, businessMessage);
    if (plan) {
      const noticeToken = token || (botId === "main" ? null : await botToken(env, botId));
      await tg(
        env,
        "sendMessage",
        { chat_id: plan.adminId, text: plan.text, link_preview_options: { is_disabled: true } },
        noticeToken
      );
    }
    return;
  }

  if (update.deleted_business_messages) {
    const settings = await getSettingsForBot(env, botId);
    await handleDeletedBusinessMessages(env, update.deleted_business_messages, settings, { botId, token });
    return;
  }

  if (update.callback_query) {
    if (await handleReceiptCallback(env, update.callback_query, ctx)) return;
    if (await handleSaleCallback(env, update.callback_query, ctx)) return;
    if (await handlePanelCallback(env, update.callback_query, ctx)) return;
    if (await handleVoiceCallback(env, update.callback_query, ctx)) return;
    await tg(env, "answerCallbackQuery", { callback_query_id: update.callback_query.id }, ctx.token || null);
    return;
  }

  if (update.my_chat_member) {
    await handleMyChatMember(env, update.my_chat_member, botId);
    return;
  }

  if (update.channel_post) {
    await trackBotChat(env, botId, update.channel_post.chat);
    const settings = await getSettingsForBot(env, botId);
    await keywordDeleteMessage(env, update.channel_post, settings, { botId, token });
    return;
  }

  if (update.edited_message || update.edited_channel_post) {
    const edited = update.edited_message || update.edited_channel_post;
    if (edited && edited.chat) {
      const settings = await getSettingsForBot(env, botId);
      await keywordDeleteMessage(env, edited, settings, { botId, token });
    }
    return;
  }

  const message = update.message;
  if (!message || !message.chat) return;
  if (message.from?.is_bot) return;
  if (message.chat.type !== "private") {
    // Groups and channels the bot was added to are tracked so the cleanup job
    // knows when a chat went quiet.
    await trackBotChat(env, botId, message.chat);
    const settings = await getSettingsForBot(env, botId);
    await keywordDeleteMessage(env, message, settings, { botId, token });
    return;
  }

  const chatId = message.chat.id;
  // The settings read and the main-bot user lookup do not depend on each other;
  // run them together so a message needs one round-trip fewer before replying.
  let mainUser;
  let settings;
  if (botId === "main") {
    [settings, mainUser] = await Promise.all([
      getSettingsForBot(env, botId),
      mainBotUserRow(env, chatId),
    ]);
    // Reuse the row we just read instead of selecting it a second time.
    if (mainUser) settings = await getMainBotUserSettings(env, chatId, mainUser);
  } else {
    settings = await getSettingsForBot(env, botId);
  }
  const from = message.from || {};
  const adminId = Number(settings.admin_chat_id || 0);
  const text = extractText(message);

  // Keyword auto-delete also applies to private chats (including Business
  // chats handled elsewhere). Admin chat is skipped inside keywordDeleteMessage.
  const deleted = await keywordDeleteMessage(env, message, settings, { botId, token });
  if (deleted) return;

  // A received voice message can be cloned into a personal voice (if tier + self-hosted allow).
  if (message.voice || message.audio) {
    const cloned = await tryCloneVoiceSample(env, settings, message, botId, token);
    if (cloned) return;
  }

  // Re-send an already-suitable video as a round video note (no conversion).
  if (message.video) {
    const handled = await handleVideoToNote(env, { settings, chatId, message, from, botId, token });
    if (handled) return;
  }

  // /voice also answers the owner, whose chat is the admin chat.
  if (await handleVoiceReply(env, { settings, chatId, message, from, text, botId, token })) return;
  if (await handleVoiceCommand(env, { settings, chatId, message, from, text, botId, token })) return;

  if (adminId && chatId === adminId) {
    await handleAdminMessage(env, settings, message, text, ctx);
    return;
  }

  // A customer can check the coin balance and renew with F-coin straight from
  // the bot, the same way the portal does. The owner's own /fcoin and
  // /subscribe commands are handled later, inside the admin branch.
  const coinCommand = /^\/(subscribe|fcoin)(@\w+)?(\s+.*)?$/i.exec(text.trim());
  if (coinCommand) {
    const coinCustomer = await customerForTelegramUser(env, chatId);
    if (coinCustomer) {
      await handleCoinCommand(env, settings, {
        customer: coinCustomer,
        chatId,
        command: coinCommand[1].toLowerCase(),
        arg: String(coinCommand[3] || "").trim(),
        botId,
        token,
        message,
      });
      return;
    }
  }  // Until an admin chat is configured, /id is the one command that must still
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

  const media = extractMedia(message);
  // Both writes are independent: one parallel round-trip instead of two.
  const [contact] = await Promise.all([
    upsertContact(env, chatId, from, true, null, botId),
    insertMessage(env, chatId, "in", text, "received", {
      botId,
      mediaType: media.type,
      mediaFileId: media.fileId,
      mediaMime: media.mime,
      mediaName: media.name,
    }),
  ]);

  // A photo/PDF sent to an owner bot is a payment receipt for the store flow.
  if ((message.photo || message.document) && (await handleSaleReceipt(env, message, { botId, token, settings }))) {
    return;
  }
  // The main sales bot keeps its plan prompt. Only customer/tenant bots get
  // the generic receipt inbox from a private chat.
  if ((message.photo || message.document) && !(await isSalesBot(env, botId))) {
    const receipt = await createReceipt(env, message, {
      botId,
      token,
      settings,
      source: "chat",
      allowWithoutHint: true,
    });
    if (receipt) return;
  }
  if (!repliesAllowed(settings, contact)) return;

  await engageContact(env, settings, { chatId, from, text, botId, contact });

  const command = text.startsWith("/")
    ? text.split(/\s+/)[0].split("@")[0].toLowerCase()
    : "";

  if (command === "/start") {
    // A panel link opens the bot with ?start=connect_<code>. It links this
    // Telegram account to the bot and locks the bot to that account.
    const connectMatch = String(text || "").match(/^\/start\s+connect_([A-Za-z0-9_-]{6,40})\b/);
    if (connectMatch && botId !== "main") {
      const botRow = await env.DB.prepare(
        `SELECT b.id, b.customer_id, b.owner_telegram_id, c.telegram_chat_id
         FROM bots b LEFT JOIN customers c ON c.id = b.customer_id
         WHERE b.id = ? AND b.connect_code = ?`
      )
        .bind(botId, connectMatch[1])
        .first();
      if (botRow) {
        const owner = Number(botRow.owner_telegram_id || 0);
        const realChatId = String(botRow.telegram_chat_id || "").trim();
        // The link only works for the Telegram account saved on the customer record.
        const rightPerson =
          Number(botRow.customer_id || 0) > 0 && realChatId !== "" && realChatId === String(chatId);
        if (!rightPerson || (owner > 0 && owner !== chatId)) {
          await sendAndStore(
            env,
            chatId,
            rightPerson
              ? "⛔️ این ربات قبلاً به حساب تلگرام دیگری وصل شده است."
              : "⛔️ این لینک فقط برای حساب تلگرام صاحب پنل است.",
            "out",
            null,
            { botId, token, replyToMessageId: message?.message_id }
          );
          return;
        }
        const nextCode = randomHex(6);
        await env.DB.prepare(
          "UPDATE bots SET owner_telegram_id = ?, connect_code = ?, updated_at = ? WHERE id = ?"
        )
          .bind(chatId, nextCode, Date.now(), botId)
          .run();
        await sendAndStore(
          env,
          chatId,
          "✅ حساب تلگرام شما به این ربات وصل شد.\n\n" +
            "برای پاسخ‌دادن از حساب خودتان: تلگرام → Settings → Chat Automation → همین ربات را اضافه کنید.",
          "out",
          null,
          { botId, token, replyToMessageId: message?.message_id }
        );
        return;
      }
    }
    const giftMatch = text.match(/gift_([A-Za-z0-9_-]{3,24})/);
    if (giftMatch) {
      try {
        const result = await redeemGiftCode(env, {
          code: giftMatch[1],
          chatId,
          origin: settings.public_origin || "",
          from,
        });
        await sendAndStore(env, chatId, giftRedeemMessage(result), "out", null, { parseMode: "HTML",
          botId,
          token,
          replyToMessageId: message?.message_id,
        });
      } catch (error) {
        await sendAndStore(env, chatId, String(error?.message || "کد هدیه نامعتبر است."), "out", null, {
          botId,
          token,
          replyToMessageId: message?.message_id,
        });
      }
      return;
    }
    const refMatch = text.match(/ref_(\d+)/);
    if (refMatch) {
      const referrerId = refMatch[1];
      if (String(referrerId) !== String(chatId)) {
        const existing = await env.DB.prepare("SELECT 1 AS x FROM referrals WHERE referred_chat_id = ?").bind(chatId).first();
        if (!existing) {
          await env.DB.prepare("INSERT INTO referrals (referrer_chat_id, referred_chat_id, created_at) VALUES (?,?,?)").bind(referrerId, chatId, Date.now()).run();
          try {
            await env.DB.prepare("INSERT INTO coin_balances (chat_id, amount, reason, created_at) VALUES (?,?,?,?)").bind(referrerId, 5, "referral:" + chatId, Date.now()).run();
          } catch {
            /* the referral bonus must not stop the welcome message */
          }
        }
      }
    }
    if (await isSalesBot(env, botId)) {
      const existingCustomer = await customerForTelegramUser(env, chatId);
      if (existingCustomer && existingCustomer.status === "active") {
        await sendCustomerAccount(env, chatId, token, settings, existingCustomer, botId);
      }
      await sendSaleMenu(env, chatId, token, settings, `سلام ${from.first_name || ""} 👋`);
      return;
    }
    if (settings.feature_welcome !== "1") {
      await sendAndStore(env, chatId, "سلام 👋", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    const intro = renderTemplate(settings.greeting_message, from);
    // The voice button shows only where the panel may use it, so a free panel
    // never gets a button that ends in "paid only".
    const voice = await ttsAllowed(env, settings, { botId, chatId, businessUserId: from?.id || 0 });
    const lines = ["", "✨ من این کارها را انجام می‌دهم:"];
    if (settings.feature_auto_reply === "1") lines.push("🤖 پاسخ خودکار به پیام‌های تکراری");
    if (settings.feature_work_hours === "1") lines.push("🕘 پاسخ در ساعات کاری و سکوت بیرون آن");
    lines.push("🗂 ثبت همهٔ گفتگوها در پنل");
    if (settings.feature_notify === "1") lines.push("🔔 اعلان پیام جدید به مدیر");
    if (settings.feature_tts === "1") lines.push("🎙 ساخت ویس از متن با /voice");
    if (settings.feature_video_note === "1") lines.push("🎬 برگرداندن ویدیو به پیام ویدیویی");
    lines.push("", "🎛 /help راهنما · 🆔 /id");
    if (siteUrlFrom(settings)) lines.push(`🌐 ${siteUrlFrom(settings)}`);
    const features = lines.join("\n");
    await sendAndStore(env, chatId, `${intro}${features}`, "out", null, {
      botId,
      token,
      replyToMessageId: message?.message_id,
      replyMarkup: voice ? { inline_keyboard: [[VOICE_BUTTON]] } : null,
    });
    return;
  }
  if (command === "/help") {
    const site = siteUrlFrom(settings);
    if (await isSalesBot(env, botId)) {
      await sendAndStore(
        env,
        chatId,
        botHelpText(settings, { chatId, voice: false, site, sales: true }),
        "out",
        null,
        { botId, token }
      );
      return;
    }
    const voice = await ttsAllowed(env, settings, { botId, chatId, businessUserId: from?.id || 0 });
    await sendAndStore(
      env,
      chatId,
      botHelpText(settings, { chatId, voice, site }),
      "out",
      null,
      { botId, token, replyMarkup: voice ? { inline_keyboard: [[VOICE_BUTTON]] } : null }
    );
    return;
  }

  // Telegram bot commands
  if (command === "/id") {
    await sendAndStore(env, chatId, "شناسه تلگرام شما: " + chatId, "out", null, { botId, token, replyToMessageId: message?.message_id });
    return;
  }

  if (command === "/settings") {
    if (botId !== "main") {
      await sendAndStore(env, chatId, "تنظیمات اختصاصی فقط روی ربات اصلی در دسترس است.", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    const mainUser = await mainBotUserRow(env, chatId);
    if (!mainUser) {
      await sendAndStore(env, chatId, "این دستور فقط برای کاربران مجاز ربات اصلی است. برای دسترسی با مدیر تماس بگیرید.", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    const settingArg = text.slice(command.length).trim();
    if (!settingArg) {
      const merged = await getMainBotUserSettings(env, chatId);
      const reply = "⚙️ تنظیمات اختصاصی شما\n\n" +
        "حالت منشی: " + (merged.secretary_enabled === "1" ? "روشن" : "خاموش") + "\n" +
        "پیام سکوت: " + (merged.away_message || "—") + "\n" +
        "پیام دریافت: " + (merged.ack_message || "—") + "\n" +
        "منطقه زمانی: " + (merged.timezone || "Asia/Tehran") + "\n" +
        "ساعات کاری: " + mainUserWorkHoursSummary(merged.work_hours) + "\n\n" +
        "برای تغییر:\n" +
        "/settings away <متن>\n" +
        "/settings ack <متن>\n" +
        "/settings on\n" +
        "/settings off\n" +
        "/settings timezone <Asia/Tehran>\n" +
        "/settings hours <0-6|all> <HH:MM-HH:MM|off>\n" +
        "/settings reset";
      await sendAndStore(env, chatId, reply, "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    const parts = settingArg.split(/\s+/);
    const sub = String(parts.shift() || "").toLowerCase();
    const value = parts.join(" ").trim();
    if (sub === "on" || sub === "off") {
      await saveMainBotUserSettings(env, chatId, { secretary_enabled: sub === "on" ? "1" : "0" });
      await sendAndStore(env, chatId, sub === "on" ? "✅ حالت منشی شما روشن شد." : "⛔️ حالت منشی شما خاموش شد.", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    if (sub === "timezone") {
      if (!value) {
        await sendAndStore(env, chatId, "منطقه زمانی را بنویسید. مثال: /settings timezone Asia/Tehran", "out", null, { botId, token, replyToMessageId: message?.message_id });
        return;
      }
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
      } catch {
        await sendAndStore(env, chatId, "منطقه زمانی نامعتبر است.", "out", null, { botId, token, replyToMessageId: message?.message_id });
        return;
      }
      await saveMainBotUserSettings(env, chatId, { timezone: value });
      await sendAndStore(env, chatId, "✅ منطقه زمانی ذخیره شد: " + value, "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    if (sub === "hours") {
      let hours = [];
      try {
        const parsed = JSON.parse((await getMainBotUserSettings(env, chatId)).work_hours || "[]");
        if (Array.isArray(parsed) && parsed.length === 7) hours = parsed;
      } catch { hours = []; }
      if (!hours.length) hours = DEFAULT_WORK_HOURS.map((entry) => ({ ...entry }));
      const dayNames = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
      if (!value) {
        const lines = hours.map((entry, index) =>
          dayNames[index] + ": " + (entry.on ? String(entry.from) + " تا " + String(entry.to) : "تعطیل")
        );
        await sendAndStore(env, chatId, "🗓 ساعات کاری شما\n\n" + lines.join("\n") + "\n\nتغییر:\n/settings hours 1 09:00-17:00\n/settings hours 1 off\n/settings hours all 09:00-17:00", "out", null, { botId, token, replyToMessageId: message?.message_id });
        return;
      }
      const parts = value.split(/\s+/);
      const dayToken = String(parts.shift() || "").trim();
      const rangeToken = parts.join(" ").trim();
      const rangeMatch = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(rangeToken);
      if (!rangeMatch && rangeToken !== "off") {
        await sendAndStore(env, chatId, "بازهٔ زمانی نامعتبر است. مثال: 09:00-17:00 یا off", "out", null, { botId, token, replyToMessageId: message?.message_id });
        return;
      }
      const apply = (entry) => rangeToken === "off"
        ? { ...entry, d: entry.d, on: false }
        : { ...entry, d: entry.d, on: true, from: rangeMatch[1], to: rangeMatch[2] };
      if (dayToken === "all") {
        hours = hours.map((entry, index) => apply({ ...entry, d: index }));
      } else {
        const dayIndex = /^[0-6]$/.test(dayToken) ? Number(dayToken) : dayNames.indexOf(dayToken);
        if (dayIndex < 0 || dayIndex > 6) {
          await sendAndStore(env, chatId, "روز نامعتبر است. عدد ۰ تا ۶ یا نام روز را بدهید.", "out", null, { botId, token, replyToMessageId: message?.message_id });
          return;
        }
        hours[dayIndex] = apply({ ...hours[dayIndex], d: dayIndex });
      }
      const sanitizedHours = sanitizeSettings({ work_hours: hours });
      await saveMainBotUserSettings(env, chatId, { work_hours: sanitizedHours.work_hours });
      await sendAndStore(env, chatId, "✅ ساعات کاری ذخیره شد.", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    if (sub === "away" || sub === "ack") {
      if (!value) {
        await sendAndStore(env, chatId, "متن را بعد از دستور بنویسید. مثال: /settings away الان آنلاین نیستم.", "out", null, { botId, token, replyToMessageId: message?.message_id });
        return;
      }
      await saveMainBotUserSettings(env, chatId, sub === "away" ? { away_message: value } : { ack_message: value });
      await sendAndStore(env, chatId, sub === "away" ? "✅ پیام سکوت ذخیره شد." : "✅ پیام دریافت ذخیره شد.", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    if (sub === "reset") {
      await saveMainBotUserSettings(env, chatId, { __reset: true });
      await sendAndStore(env, chatId, "♻️ تنظیمات شما به پیش‌فرض ادمین برگشت.", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    await sendAndStore(env, chatId, "دستور نامعتبر است. راهنما: /settings", "out", null, { botId, token, replyToMessageId: message?.message_id });
    return;
  }

  if (command === "/admin") {
    const arg = text.split(/\s+/).slice(1).join(" ").trim();
    const adminPw = String(env.ADMIN_PASSWORD || "").trim();
    if (adminPw && arg === adminPw) {
      const panelPath = (env.PANEL_SECRET || "").trim()
        ? "/p/" + encodeURIComponent(env.PANEL_SECRET.trim())
        : "";
      const base = (env.PRIMARY_ORIGIN || "").trim().replace(/\/$/, "");
      const link = base ? base + panelPath : panelPath;
      await sendAndStore(env, chatId, "پنل مدیریت:\n" + link, "out", null, { botId, token, replyToMessageId: message?.message_id });
    } else {
      await sendAndStore(env, chatId, "رمز اشتباه است.", "out", null, { botId, token, replyToMessageId: message?.message_id });
    }
    return;
  }

  if (command === "/fcoin") {
    const bal = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS b FROM coin_balances WHERE chat_id = ?").bind(chatId).first();
    const balance = Number(bal?.b || 0);
    await sendAndStore(
      env,
      chatId,
      "موجودی f-coin شما: " + balance + "\nهر ۱ f-coin = " + COIN_VALUE_TOMAN.toLocaleString("fa-IR") + " تومان؛ برای تمدید: /subscribe 1",
      "out",
      null,
      { botId, token }
    );
    return;
  }

  if (command === "/subscribe") {
    const days = parseInt(String(text.split(/\s+/).slice(1).join(" ")).trim(), 10) || 30;
    const pricePerDay = 10;
    const cost = days * pricePerDay;
    const bal = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS b FROM coin_balances WHERE chat_id = ?").bind(chatId).first();
    const balance = Number(bal?.b || 0);
    if (balance < cost) {
      const notEnough = "موجودی کافی نیست. هزینه: " + cost + " f-coin، موجودی: " + balance + " f-coin.";
      await sendAndStore(env, chatId, notEnough + " برای دریافت f-coin از کد هدیه استفاده کنید: /redeem <code>", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    await env.DB.prepare("INSERT INTO coin_balances (chat_id, amount, reason, created_at) VALUES (?,?,?,?)").bind(chatId, -cost, "subscribe:" + days, Date.now()).run();
    const expires = Date.now() + days * 86400_000;
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)").bind("owner_subscription_expires", String(expires)).run();
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)").bind("subscription_required", "1").run();
    const msg = "اشتراک " + days + " روزه فعال شد! تا " + new Date(expires).toLocaleDateString("fa-IR") + " اعتبار دارد.";
    await sendAndStore(env, chatId, msg, "out", null, { botId, token, replyToMessageId: message?.message_id });
    return;
  }

  if (command === "/redeem") {
    const code = text.split(/\s+/).slice(1).join(" ").trim();
    if (!code) {
      await sendAndStore(env, chatId, "استفاده: /redeem <code>", "out", null, { botId, token, replyToMessageId: message?.message_id });
      return;
    }
    try {
      const result = await redeemGiftCode(env, {
        code,
        chatId,
        origin: settings.public_origin || "",
        from,
      });
      await sendAndStore(env, chatId, giftRedeemMessage(result), "out", null, {
        parseMode: "HTML",
        botId,
        token,
        replyToMessageId: message?.message_id,
      });
    } catch (error) {
      await sendAndStore(env, chatId, String(error?.message || "کد هدیه نامعتبر است."), "out", null, {
        botId,
        token,
        replyToMessageId: message?.message_id,
      });
    }
    return;
  }

  const lockedCommands = ["/start", "/help", "/subscribe", "/redeem", "/fcoin", "/id"];
  const subscription = await subscriptionGate(env, settings, {
    botId,
    chatId,
    mainUserHint: botId === "main" ? mainUser : undefined,
  });
  if (subscription.locked && !lockedCommands.includes(command)) {
    await notifyLocked(env, settings, subscription, { chatId, botId, token, message });
    return;
  }

  if (command === "/welcome") {
    const arg = text.split(/\s+/).slice(1).join(" ").trim();
    if (arg) {
      await env.DB.prepare("INSERT OR REPLACE INTO welcome_messages (chat_id, text, updated_at) VALUES (?,?,?)").bind(chatId, arg, Date.now()).run();
      await sendAndStore(env, chatId, "پیام خوشامدگویی ذخیره شد.", "out", null, { botId, token, replyToMessageId: message?.message_id });
    } else {
      const row = await env.DB.prepare("SELECT text FROM welcome_messages WHERE chat_id = ?").bind(chatId).first();
      await sendAndStore(env, chatId, row?.text || "پیام خوشامدگویی تنظیم نشده است.", "out", null, { botId, token, replyToMessageId: message?.message_id });
    }
    return;
  }

  await autoRespond(env, settings, {
    chatId,
    from,
    text,
    contact,
    botId,
    token,
    message,
    mainUserHint: botId === "main" ? mainUser : undefined,
  });
}

/* ------------------------------------------------------------------ */
/* validation                                                          */
/* ------------------------------------------------------------------ */

const TEXT_LIMITS = {
  away_message: 1000,
  ack_message: 1000,
  greeting_message: 1200,
  media_photo_message: 600,
  media_video_message: 600,
  media_voice_message: 600,
  media_document_message: 600,
  media_sticker_message: 600,
  media_location_message: 600,
  media_other_message: 600,
  deleted_notice_text: 200,
  quick_replies: 2000,
  reply_buttons: 1200,
  edited_notice_text: 200,
  first_chat_ad_text: 1200,
  bot_name: 64,
  bot_about: 120,
  bot_description: 512,
  bot_menu_button: 16,
  timezone: 64,
  admin_chat_id: 32,
  ai_model: 64,
  ai_system_prompt: 2000,
  portal_notice: 600,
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

  if (input.main_bot_token !== undefined) {
    const value = String(input.main_bot_token || "").trim();
    if (value && !/^\d+:.+/.test(value)) {
      throw new ApiError(400, "توکن ربات نامعتبر است (فرمت: 123456:ABC-DEF...).");
    }
    out.main_bot_token = value;
  }

  if (out.timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: out.timezone });
    } catch {
      throw new ApiError(400, "منطقه زمانی نامعتبر است.");
    }
  }

  if (out.bot_menu_button !== undefined) {
    const value = out.bot_menu_button.trim().toLowerCase();
    if (!["commands", "default"].includes(value)) {
      throw new ApiError(400, "نوع دکمهٔ منوی ربات نامعتبر است.");
    }
    out.bot_menu_button = value;
  }

  if (input.reply_scope !== undefined) {
    const value = String(input.reply_scope || "").trim();
    if (!["all", "approved"].includes(value)) throw new ApiError(400, "حالت پاسخ‌دهی نامعتبر است.");
    out.reply_scope = value;
  }

  for (const key of ["secretary_enabled", "notify_admin", "ai_enabled", "server_maintenance", "server_pause_outbound", "feature_bio_clock", "feature_welcome", "feature_auto_reply", "feature_work_hours", "feature_notify", "feature_commands", "feature_tts", "feature_video_note", "feature_start_all_messages", "feature_first_chat_ad", "concise_mode", "typing_indicator", "admin_inbox_forward"]) {
    if (input[key] === undefined) continue;
    out[key] = input[key] === "1" || input[key] === 1 || input[key] === true ? "1" : "0";
  }

  if (input.tts_voice !== undefined) {
    const voice = String(input.tts_voice || "").trim();
    if (!TTS_VOICES.includes(voice)) throw new ApiError(400, "نوع صدای انتخاب‌شده نامعتبر است.");
    out.tts_voice = voice;
  }

  if (input.tts_speed !== undefined) {
    const value = Number(input.tts_speed);
    if (!Number.isFinite(value) || value < -50 || value > 50) throw new ApiError(400, "سرعت صدا باید بین -50 تا 50 باشد.");
    out.tts_speed = String(Math.round(value));
  }

  if (input.tts_pitch !== undefined) {
    const value = Number(input.tts_pitch);
    if (!Number.isFinite(value) || value < -50 || value > 50) throw new ApiError(400, "زیر و بمی صدا باید بین -50 تا 50 باشد.");
    out.tts_pitch = String(Math.round(value));
  }

  if (input.tts_gender !== undefined) {
    const value = String(input.tts_gender || "").trim().toLowerCase();
    if (!["female", "male", "boy", "girl"].includes(value)) throw new ApiError(400, "جنسیت صدا نامعتبر است.");
    out.tts_gender = value;
  }

  if (input.tts_style !== undefined) {
    const value = String(input.tts_style || "").trim().toLowerCase();
    if (!["", "friendly", "chat", "assistant", "cheerful", "calm"].includes(value)) throw new ApiError(400, "سبک صدا نامعتبر است.");
    out.tts_style = value;
  }

  if (input.voice_clone_url !== undefined) {
    const value = String(input.voice_clone_url || "").trim().replace(/\/+$/, "");
    out.voice_clone_url = value;
  }

  if (input.voice_clone_key !== undefined) {
    out.voice_clone_key = String(input.voice_clone_key || "").trim();
  }

  if (input.video_convert_url !== undefined) {
    out.video_convert_url = String(input.video_convert_url || "").trim().replace(/\/+$/, "");
  }

  if (input.video_convert_key !== undefined) {
    out.video_convert_key = String(input.video_convert_key || "").trim();
  }

  if (out.ai_model !== undefined) {
    out.ai_model = out.ai_model.trim().replace(/[^A-Za-z0-9._:\/-]/g, "").slice(0, 64);
  }

  if (input.ai_max_chars !== undefined) {
    const value = Number(input.ai_max_chars);
    if (!Number.isFinite(value) || value < 50 || value > 3800) {
      throw new ApiError(400, "طول پاسخ هوش مصنوعی باید بین ۵۰ تا ۳۸۰۰ کاراکتر باشد.");
    }
    out.ai_max_chars = String(Math.floor(value));
  }

  if (input.ai_history !== undefined) {
    const value = Number(input.ai_history);
    if (!Number.isFinite(value) || value < 0 || value > 20) {
      throw new ApiError(400, "تعداد پیام‌های حافظه باید بین ۰ تا ۲۰ باشد.");
    }
    out.ai_history = String(Math.floor(value));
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
    // The panel may send days in display order (the customer panel starts with
    // Saturday) and carry the real JS day in `d`. Store a day-indexed array so
    // `hours[getDay()]` and both panels read the same day after a reload.
    const byDay = new Map();
    hours.forEach((entry, index) => {
      if (!entry || typeof entry !== "object") return;
      const rawDay = Number(entry.d);
      const day = Number.isInteger(rawDay) && rawDay >= 0 && rawDay <= 6 ? rawDay : index;
      if (day < 0 || day > 6 || byDay.has(day)) return;
      byDay.set(day, {
        d: day,
        on: !!entry.on,
        from: validClock(entry.from),
        to: validClock(entry.to),
      });
    });
    out.work_hours = JSON.stringify(
      Array.from({ length: 7 }, (_, day) => byDay.get(day) || { d: day, on: false, from: "09:00", to: "17:00" })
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
            .toLowerCase()
            .slice(0, 32),
          description: String(item?.description || "").slice(0, 256),
        }))
        .filter((item) => item.command && item.description)
    );
  }

  applyFeatureSettings(input, out);

  if (!Object.keys(out).length) throw new ApiError(400, "تغییری ارسال نشد.");
  return out;
}

function sanitizeRule(input, existing = {}) {
  const name = String(input.name ?? existing.name ?? "").trim().slice(0, 80);
  if (!name) throw new ApiError(400, "نام قاعده را وارد کنید.");

  const reply = String(input.reply ?? existing.reply ?? "").trim().slice(0, 2000);
  if (!reply) throw new ApiError(400, "متن پاسخ را وارد کنید.");

  const matchType = ["contains", "exact", "starts", "all", "regex"].includes(input.match_type)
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
  if (username === "admin" || username === "1111") {
    if (!safeEqual(body.password, expected)) {
      await logAudit(env, "auth.failed", `user=admin ip=${ip}`, ip, "admin");
      return json({ error: "invalid_password", message: "رمز عبور اشتباه است." }, 401);
    }
    // Second factor for the owner account, when enabled.
    const preSettings = await getSettings(env);
    if (preSettings.admin_totp_enabled === "1") {
      const secret = String(preSettings.admin_totp_secret || "");
      const code = String(body.totp || "").trim();
      if (!code) {
        return json({ error: "totp_required", message: "کد تأیید دو مرحله‌ای را وارد کنید." }, 401);
      }
      if (!secret || !(await verifyTotp(secret, code))) {
        await logAudit(env, "auth.failed", `user=admin totp ip=${ip}`, ip, "admin");
        return json({ error: "invalid_totp", message: "کد دو مرحله‌ای اشتباه یا منقضی است." }, 401);
      }
    }
  } else {
    const account = await getUser(env, username);
    if (!account || !(await verifyPassword(body.password, account.pass_hash))) {
      await logAudit(env, "auth.failed", `user=${username} ip=${ip}`, ip, username);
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
  await logAudit(env, "auth.login", `${sessionUser} · ${role}`, ip, sessionUser);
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

async function adminTotpStatus(env) {
  const settings = await getSettings(env);
  return { enabled: settings.admin_totp_enabled === "1", configured: Boolean(settings.admin_totp_secret) };
}

async function adminTotpSetup(env) {
  const settings = await getSettings(env);
  if (settings.admin_totp_enabled === "1") throw new ApiError(400, "دو مرحله‌ای فعال است. اول آن را غیرفعال کنید.");
  const secret = generateSecret();
  await saveSettings(env, { admin_totp_secret: secret, admin_totp_enabled: "0" });
  return { ok: true, secret, otpauthUrl: otpauthUrl(secret, "admin", "Monchi") };
}

async function adminTotpEnable(request, env) {
  const body = await readJson(request);
  const settings = await getSettings(env);
  const secret = String(settings.admin_totp_secret || "");
  if (!secret) throw new ApiError(400, "ابتدا مرحلهٔ راه‌اندازی را انجام دهید.");
  if (!(await verifyTotp(secret, body?.code))) throw new ApiError(400, "کد تأیید نامعتبر است.");
  await saveSettings(env, { admin_totp_enabled: "1" });
  return { ok: true, enabled: true };
}

async function adminTotpDisable(request, env) {
  const body = await readJson(request);
  const settings = await getSettings(env);
  const secret = String(settings.admin_totp_secret || "");
  if (settings.admin_totp_enabled === "1" && !(await verifyTotp(secret, body?.code))) throw new ApiError(400, "کد تأیید نامعتبر است.");
  await saveSettings(env, { admin_totp_enabled: "0", admin_totp_secret: "" });
  return { ok: true, enabled: false };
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
  const endsAt = effectiveEndsAt(row);
  const expired = endsAt > 0 && endsAt < Date.now();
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
    expiresAt: endsAt,
    telegramChatId: row.telegram_chat_id || "",
    notifyTelegram: Number(row.notify_telegram || 0) === 1,
    referralCode: row.referral_code || "",
    messageLimit: Number(row.message_limit || 0) || planOf(row.plan).messageLimit || 0,
    note: row.note || "",
    createdAt: Number(row.created_at || 0),
    lastLogin: Number(row.last_login || 0),
  };
}

async function portalForgotPassword(request, env) {
  const ip = clientIp(request);
  const gate = await bumpThrottle(env, `portal-forgot:${ip}`, 5, 10 * 60_000);
  if (!gate.allowed) throw new ApiError(429, "تلاش‌های زیاد برای بازنشانی رمز؛ چند دقیقه بعد دوباره تلاش کنید.");
  const body = (await readJson(request)) || {};
  const username = String(body.username || "").trim();
  if (!username) throw new ApiError(400, "نام کاربری را وارد کنید.");
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE username = ?").bind(username).first();
  if (customer && customer.telegram_chat_id) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expires = Date.now() + 10 * 60 * 1000;
    await env.DB.prepare("UPDATE customers SET reset_code = ?, reset_expires = ? WHERE id = ?")
      .bind(code, expires, customer.id)
      .run();
    const token = await resolveMainBotToken(env);
    if (token) {
      await tg(env, "sendMessage", {
        chat_id: customer.telegram_chat_id,
        text: `کد بازنشانی رمز شما: ${code}\nاین کد ۱۰ دقیقه اعتبار دارد.`,
      }, token).catch(() => {});
    }
  }
  return { ok: true, message: "اگر حسابی با این نام کاربری وجود داشته باشد، کد بازنشانی به تلگرام آن ارسال شد." };
}

async function portalResetPassword(request, env) {
  const ip = clientIp(request);
  const body = (await readJson(request)) || {};
  const username = String(body.username || "").trim();
  const gate = await bumpThrottle(env, `portal-reset:${ip}`, 10, 10 * 60_000);
  if (!gate.allowed) throw new ApiError(429, "تلاش‌های زیاد برای بازنشانی رمز؛ چند دقیقه بعد دوباره تلاش کنید.");
  const userGate = username ? await bumpThrottle(env, `portal-reset-user:${username}`, 5, 10 * 60_000) : { allowed: true };
  if (!userGate.allowed) throw new ApiError(429, "تلاش‌های زیاد برای این حساب؛ چند دقیقه بعد دوباره تلاش کنید.");
  const code = String(body.code || "").trim();
  const next = String(body.password || "");
  if (!username || !code || !next) throw new ApiError(400, "نام کاربری، کد و رمز جدید را وارد کنید.");
  if (next.length < 6) throw new ApiError(400, "رمز جدید باید حداقل ۶ نویسه باشد.");
  if (next.length > 200) throw new ApiError(400, "رمز جدید بیش از حد بلند است.");
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE username = ?").bind(username).first();
  if (!customer || !customer.reset_code || customer.reset_code !== code) throw new ApiError(400, "کد بازنشانی نامعتبر است.");
  if (Number(customer.reset_expires || 0) < Date.now()) throw new ApiError(400, "کد بازنشانی منقضی شده است.");
  await env.DB.prepare(
    "UPDATE customers SET pass_hash = ?, reset_code = '', reset_expires = 0, session_epoch = COALESCE(session_epoch, 0) + 1 WHERE id = ?"
  )
    .bind(await hashPassword(next), customer.id)
    .run();
  await logAudit(env, "portal.password.reset", username, clientIp(request));
  return { ok: true };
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
  let customer = await env.DB.prepare("SELECT * FROM customers WHERE username = ?")
    .bind(username)
    .first();
  let operator = null;
  if (!customer) {
    const row = await env.DB.prepare(
      `SELECT u.*, c.id AS tenant_id FROM customer_users u
       JOIN customers c ON c.id = u.customer_id WHERE u.username = ?`
    )
      .bind(username)
      .first();
    if (row && (await verifyPassword(password, row.pass_hash))) {
      customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
        .bind(row.tenant_id)
        .first();
      operator = { id: row.id, username: row.username, name: row.name || row.username, role: row.role, session_epoch: row.session_epoch };
      if (customer) {
        await env.DB.prepare("UPDATE customer_users SET last_login = ? WHERE id = ?")
          .bind(Date.now(), row.id)
          .run();
      }
    }
  }
  if (!customer || (!operator && !(await verifyPassword(password, customer.pass_hash)))) {
    await logAudit(env, "portal.login_failed", `user=${username} ip=${ip}`, ip);
    return json({ error: "invalid_credentials", message: "نام کاربری یا رمز عبور اشتباه است." }, 401);
  }
  if (customer.status === "suspended") {
    return json({ error: "suspended", message: "حساب شما غیرفعال است؛ با پشتیبانی تماس بگیرید." }, 403);
  }
  // Expired accounts can still sign in to renew; the portal API keeps them
  // inside the billing page until the subscription is active again.
  const token = await createPortalSession(env, customer, operator);
  const secure = url.protocol === "https:" ? "; Secure" : "";
  await env.DB.prepare("UPDATE customers SET last_login = ? WHERE id = ?")
    .bind(Date.now(), customer.id)
    .run();
  await logAudit(env, "portal.login", `${username}`, ip);
  return json(
    {
      ok: true,
      customer: customerSummary(customer),
      operator: operator ? { id: operator.id, name: operator.name, role: operator.role } : { id: 0, role: "owner" },
      redirect: `/u/${encodeURIComponent((env.PANEL_SECRET || "").trim())}`,
    },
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
    operator: session?.operator || null,
    expired: Boolean(session?.expired),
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
    // Everything below used to be its own round-trip. One batch means one trip
    // to D1 for the whole dashboard instead of a dozen.
    env.DB.prepare(
      `SELECT id, bot_id, user_name, username, is_enabled, can_reply, check_error, last_checked_at, updated_at
       FROM business_connections ORDER BY last_checked_at DESC`
    ),
    env.DB.prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN status = 'active' AND (expires_at = 0 OR expires_at > ?) THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN status = 'active' AND expires_at > ? AND expires_at <= ? THEN 1 ELSE 0 END) AS expiring,
         SUM(CASE WHEN status = 'active' AND (expires_at = 0 OR expires_at > ?) THEN price ELSE 0 END) AS mrr,
         SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS new30
       FROM customers`
    ).bind(now, now, now + 7 * 86400_000, now, now - 30 * 86400_000),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN state = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
         COALESCE(SUM(CASE WHEN state = 'sending' THEN 1 ELSE 0 END), 0) AS sending,
         COALESCE(SUM(CASE WHEN state = 'dead' THEN 1 ELSE 0 END), 0) AS dead,
         MIN(CASE WHEN state = 'pending' THEN next_attempt_at END) AS next_due
       FROM outbound_retry`
    ),
    env.DB.prepare(
      "SELECT detail, created_at FROM audit WHERE action = 'outbound.dead' ORDER BY id DESC LIMIT 1"
    ),
  ]);

  // Sites has no cron trigger, so a stale Business connection is re-checked while
  // the owner has the dashboard open. Ten minutes keeps Telegram calls rare.
  if (
    (await resolveMainBotToken(env)) &&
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
  const businessRows = results[10]?.results || [];
  // The newest sweep can belong to a connection that is already disabled, so the
  // checked row and the enabled row are picked separately. Every bot can own
  // Business connections, so the panel needs the newest sweep per bot.
  const business = businessRows
    .filter((row) => Number(row.is_enabled) === 1)
    .sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0))[0];
  const businessCheck = businessRows[0] || null;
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
  const botHealth = await collectBotHealth(env, settings);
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
  const resolvedToken = await resolveMainBotToken(env);
  const tokenConfigured = Boolean(resolvedToken);
  const hook = tokenConfigured
    ? await webhookHealth(env, resolvedToken, settings.webhook_secret)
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
  const customerStats = results[11]?.results?.[0] || {};

  // Outbound replay queue: a transient Telegram failure parks a message here
  // until cron replays it, and one that never makes it becomes a dead letter in
  // the audit log. The panel reads both so a silent delivery problem is visible.
  const outboundStats = results[12]?.results?.[0] || {};
  const lastDeadLetter = results[13]?.results?.[0] || null;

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
    health: healthSnapshot(settings, { d1Ok: true, tokenConfigured }),
    outbound: {
      pending: Number(outboundStats?.pending || 0),
      sending: Number(outboundStats?.sending || 0),
      dead: Number(outboundStats?.dead || 0),
      nextDueAt: Number(outboundStats?.next_due || 0) || null,
      lastDeadAt: Number(lastDeadLetter?.created_at || 0) || null,
      lastDeadDetail: String(lastDeadLetter?.detail || "").slice(0, 300),
    },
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
      siteUrl: siteUrlFrom(settings, origin),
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

// Live server dashboard: one timed D1 batch plus a Telegram probe run in
// parallel, so the panel shows measured latency instead of estimates.
async function adminServerStatus(env, request = null) {
  const settings = await getSettings(env);
  const now = Date.now();
  const token = await resolveMainBotToken(env);
  const dbProbe = (async () => {
    const started = performance.now();
    const results = await env.DB.batch([
      env.DB.prepare("SELECT COUNT(*) AS c FROM contacts"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM messages"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM rules"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM audit"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM customers"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM bots"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM outbound_retry WHERE state = 'pending'"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM outbound_retry WHERE state = 'dead'"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM processed_updates"),
      env.DB.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'index'"),
      env.DB.prepare(
        `SELECT action, detail, created_at FROM audit
         WHERE action IN ('webhook.error', 'bot.health_failed', 'bot.customer_health_failed', 'outbound.dead', 'business.check_failed')
         ORDER BY id DESC LIMIT 6`
      ),
      env.DB.prepare(
        "SELECT COUNT(*) AS c FROM broadcasts WHERE status IN ('pending', 'sending')"
      ),
    ]);
    return { results, ms: Math.round((performance.now() - started) * 10) / 10 };
  })();
  const [dbBatch, pageCount, pageSize, meProbe, hookProbe] = await Promise.all([
    dbProbe,
    (async () => {
      try {
        return await env.DB.prepare("PRAGMA page_count").first();
      } catch {
        return null;
      }
    })(),
    (async () => {
      try {
        return await env.DB.prepare("PRAGMA page_size").first();
      } catch {
        return null;
      }
    })(),
    token
      ? (async () => {
          const started = performance.now();
          let result;
          try {
            result = await tg(env, "getMe", {}, token, 5000);
          } catch (error) {
            result = { ok: false, description: String(error?.message || error) };
          }
          return { result, ms: Math.round((performance.now() - started) * 10) / 10 };
        })()
      : Promise.resolve(null),
    token ? webhookHealth(env, token, settings.webhook_secret).catch(() => null) : Promise.resolve(null),
  ]);
  const rows = dbBatch.results || [];
  const countAt = (index) => Number(rows[index]?.results?.[0]?.c || 0);
  const pages = Number(Object.values(pageCount || {})[0] || 0);
  const pageBytes = Number(Object.values(pageSize || {})[0] || 0);
  const meResult = meProbe?.result || null;
  const hook = hookProbe || null;
  const telegram = {
    configured: Boolean(token),
    ok: Boolean(meResult?.ok),
    latencyMs: meProbe ? meProbe.ms : null,
    username: String(meResult?.result?.username || settings.bot_username || ""),
    error: meResult && !meResult.ok ? String(meResult.description || "خطای تلگرام").slice(0, 200) : "",
    webhook: hook
      ? {
          checked: Boolean(hook.checked),
          configured: Boolean(hook.configured),
          pending: Number(hook.pending || 0),
          issue: String(hook.issue || ""),
          lastError: String(hook.lastError || hook.error || "").slice(0, 200),
          stale: Boolean(hook.stale),
        }
      : null,
  };
  const health = healthSnapshot(settings, { d1Ok: true, tokenConfigured: Boolean(token) });
  const recentErrors = (rows[10]?.results || []).map((row) => ({
    action: String(row.action || ""),
    detail: String(row.detail || "").slice(0, 200),
    at: Number(row.created_at || 0),
  }));
  return {
    ok: true,
    generatedAt: now,
    runtime: {
      now,
      bootedAt: BOOTED_AT,
      uptimeMs: Math.max(0, now - BOOTED_AT),
      colo: String(request?.cf?.colo || ""),
      country: String(request?.cf?.country || ""),
      runtime:
        typeof navigator !== "undefined" && navigator?.userAgent
          ? String(navigator.userAgent)
          : "node",
    },
    database: {
      ok: true,
      latencyMs: dbBatch.ms,
      sizeBytes: pages && pageBytes ? pages * pageBytes : null,
      pages: pages || null,
      pageSize: pageBytes || null,
      indexes: countAt(9),
      tables: {
        contacts: countAt(0),
        messages: countAt(1),
        rules: countAt(2),
        audit: countAt(3),
        customers: countAt(4),
        bots: countAt(5),
        outboundPending: countAt(6),
        outboundDead: countAt(7),
        processedUpdates: countAt(8),
        indexes: countAt(9),
        broadcastPending: Number(rows[11]?.results?.[0]?.c || 0),
      },
      recentErrors,
    },
    telegram,
    cron: {
      lastRunAt: Number(settings.server_cron_at || 0) || null,
      lastMs: Number(settings.server_cron_last_ms || 0) || null,
      lastError: String(settings.server_cron_error || "").slice(0, 300),
      heavyAt: Number(settings.server_heavy_at || 0) || null,
      healthCheckedAt: health.checkedAt,
      paused: String(settings.server_maintenance || "0") === "1",
    },
    cache: runtimeCacheStats(),
    flags: {
      server_maintenance: String(settings.server_maintenance || "0") === "1",
      server_pause_outbound: String(settings.server_pause_outbound || "0") === "1",
      secretary_enabled: settings.secretary_enabled === "1",
      notify_admin: settings.notify_admin === "1",
      feature_auto_reply: settings.feature_auto_reply === "1",
      ai_enabled: settings.ai_enabled === "1",
      feature_tts: settings.feature_tts === "1",
      feature_video_note: settings.feature_video_note === "1",
      feature_commands: settings.feature_commands === "1",
    },
    health,
  };
}

async function adminSettings(env) {
  const settings = await getSettings(env);
  const { webhook_secret, session_epoch, main_bot_token, ...safe } = settings;
  const dbToken = String(main_bot_token || "").trim();
  const aiTokensEnabled = await aiEnabledTokenCount(env);
  return {
    settings: {
      ...safe,
      webhookConfigured: !!webhook_secret,
      webhookSecretMasked: webhook_secret ? `${webhook_secret.slice(0, 4)}…${webhook_secret.slice(-4)}` : "",
      mainBotTokenConfigured: !!dbToken,
      mainBotTokenMasked: dbToken ? `${dbToken.slice(0, 6)}…${dbToken.slice(-4)}` : "",
      // Only a yes/no: the keys themselves never leave the Worker.
      aiConfigured: !!aiApiKey(env) || aiTokensEnabled > 0,
      aiTokensEnabled,
    },
  };
}

async function adminSaveSettings(request, env) {
  const body = await readJson(request);
  const input = body?.settings ?? body;
  if (input && input.main_bot_token !== undefined) {
    const value = String(input.main_bot_token || "").trim();
    if (value) {
      if (!/^\d+:.+/.test(value)) throw new ApiError(400, "توکن ربات نامعتبر است (فرمت: 123456:ABC-DEF...).");
      const me = await tg(env, "getMe", {}, value);
      if (!me.ok) throw new ApiError(400, "توکن ربات نامعتبر است: " + String(me.description || "خطای تلگرام"));
    }
  }
  const patch = sanitizeSettings(input);
  const settings = await saveSettings(env, patch);
  const menuKeys = ["feature_tts", "feature_commands", "bot_commands", "admin_chat_id", "feature_video_note"];
  if (menuKeys.some((key) => key in patch)) {
    // A switch that changes the menu is applied straight away, so the owner
    // never has to press "refresh" after turning a feature on or off.
    try {
      await syncBotCommands(env, settings, await resolveMainBotToken(env));
    } catch {
      /* a menu refresh must never fail the save */
    }
  }
  await logAudit(env, "settings.update", Object.keys(patch).join(", "), clientIp(request));
  const { webhook_secret, session_epoch, main_bot_token, ...safe } = settings;
  const dbToken = String(main_bot_token || "").trim();
  const aiTokensEnabled = await aiEnabledTokenCount(env);
  return {
    ok: true,
    settings: {
      ...safe,
      webhookConfigured: !!webhook_secret,
      mainBotTokenConfigured: !!dbToken,
      mainBotTokenMasked: dbToken ? `${dbToken.slice(0, 6)}…${dbToken.slice(-4)}` : "",
      aiConfigured: !!aiApiKey(env) || aiTokensEnabled > 0,
      aiTokensEnabled,
    },
  };
}

function cleanAiToken(value) {
  const token = String(value || "").trim();
  if (token.length < 8) throw new ApiError(400, "کلید API معتبر نیست (حداقل ۸ کاراکتر).");
  if (token.length > 400 || /\s/.test(token)) throw new ApiError(400, "کلید API نباید فاصله یا خط جدید داشته باشد.");
  return token;
}

function normalizeAiTokenInput(input = {}, existing = {}) {
  const label = String(input.label ?? existing.label ?? "").trim().slice(0, 60);
  const model = String(input.model ?? existing.model ?? "").trim().slice(0, 80);
  const rawBase = String(input.base_url ?? existing.base_url ?? "").trim();
  let baseUrl = "";
  if (rawBase) {
    let parsed;
    try {
      parsed = new URL(rawBase);
    } catch {
      throw new ApiError(400, "آدرس سرویس نامعتبر است.");
    }
    if (!/^https?:$/.test(parsed.protocol)) throw new ApiError(400, "آدرس سرویس باید http یا https باشد.");
    baseUrl = rawBase.replace(/\/+$/, "").slice(0, 200);
  }
  const priority = Math.min(1000, Math.max(0, Number(input.priority ?? existing.priority ?? 100) || 0));
  const enabled =
    input.enabled === undefined
      ? Number(existing.enabled ?? 1) === 1
        ? 1
        : 0
      : input.enabled === true || input.enabled === 1 || input.enabled === "1"
        ? 1
        : 0;
  return { label, model, baseUrl, priority, enabled };
}

async function adminAiTokens(env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM ai_tokens ORDER BY priority ASC, id ASC LIMIT 50"
  ).all();
  const tokens = [];
  for (const row of results || []) {
    const key = await openAiToken(env, row.token_enc);
    tokens.push({
      id: Number(row.id),
      label: row.label || "",
      baseUrl: row.base_url || "",
      model: row.model || "",
      priority: Number(row.priority || 0),
      enabled: Number(row.enabled) === 1,
      status: row.status || "",
      lastError: row.last_error || "",
      lastCheckedAt: Number(row.last_checked_at || 0),
      masked: key ? aiMaskSecret(key) : "",
      readable: Boolean(key),
    });
  }
  const envKey = aiApiKey(env);
  return {
    tokens,
    envConfigured: Boolean(envKey),
    envMasked: envKey ? aiMaskSecret(envKey) : "",
    envBaseUrl: String(env.AI_BASE_URL || ""),
  };
}

async function adminAiTokenAdd(request, env) {
  const body = (await readJson(request)) || {};
  const token = cleanAiToken(body.token);
  const fields = normalizeAiTokenInput(body);
  const now = Date.now();
  const result = await env.DB.prepare(
    `INSERT INTO ai_tokens(label, token_enc, base_url, model, priority, enabled, status, last_error, last_checked_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, '', '', 0, ?, ?)`
  )
    .bind(fields.label, await sealAiToken(env, token), fields.baseUrl, fields.model, fields.priority, fields.enabled, now, now)
    .run();
  await logAudit(env, "ai.token_add", `#${result.meta?.last_row_id || ""} ${fields.label}`, clientIp(request));
  return { ok: true, ...(await adminAiTokens(env)) };
}

async function adminAiTokenUpdate(request, env, id) {
  const row = await env.DB.prepare("SELECT * FROM ai_tokens WHERE id = ?").bind(id).first();
  if (!row) throw new ApiError(404, "توکن هوش مصنوعی پیدا نشد.");
  const body = (await readJson(request)) || {};
  const fields = normalizeAiTokenInput(body, {
    label: row.label,
    model: row.model,
    base_url: row.base_url,
    priority: row.priority,
    enabled: row.enabled,
  });
  let tokenEnc = row.token_enc;
  if (body.token !== undefined && String(body.token).trim()) {
    tokenEnc = await sealAiToken(env, cleanAiToken(body.token));
  }
  await env.DB.prepare(
    "UPDATE ai_tokens SET label = ?, token_enc = ?, base_url = ?, model = ?, priority = ?, enabled = ?, updated_at = ? WHERE id = ?"
  )
    .bind(fields.label, tokenEnc, fields.baseUrl, fields.model, fields.priority, fields.enabled, Date.now(), id)
    .run();
  await logAudit(env, "ai.token_update", `#${id} enabled=${fields.enabled}`, clientIp(request));
  return { ok: true, ...(await adminAiTokens(env)) };
}

async function adminAiTokenDelete(request, env, id) {
  const row = await env.DB.prepare("SELECT label FROM ai_tokens WHERE id = ?").bind(id).first();
  if (!row) throw new ApiError(404, "توکن هوش مصنوعی پیدا نشد.");
  await env.DB.prepare("DELETE FROM ai_tokens WHERE id = ?").bind(id).run();
  await logAudit(env, "ai.token_delete", `#${id} ${row.label || ""}`, clientIp(request));
  return { ok: true, ...(await adminAiTokens(env)) };
}

function aiProviderErrorText(status, detail) {
  const clean = String(detail || "")
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, "sk-…")
    .replace(/\s+/g, " ")
    .slice(0, 160);
  if (status === 401 || status === 403) return "کلید API پذیرفته نشد (خطای احراز هویت).";
  if (status === 404) return "آدرس سرویس یا مدل پیدا نشد.";
  if (status === 429) return "محدودیت نرخ یا اعتبار کلید؛ کمی بعد دوباره تلاش کنید.";
  if (status >= 500) return `سرویس مدل خطا داد (${status}).`;
  return clean ? `خطای سرویس (${status}): ${clean}` : `خطای سرویس (${status}).`;
}

async function testAiToken(env, { key, baseUrl, model }) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(aiCompletionUrl(env, baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 5,
        messages: [{ role: "user", content: "سلام" }],
      }),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      return {
        ok: false,
        status: response.status,
        latencyMs,
        message: aiProviderErrorText(response.status, detail),
      };
    }
    const data = await response.json().catch(() => null);
    const reply = String(data?.choices?.[0]?.message?.content || "").trim();
    return {
      ok: Boolean(reply),
      status: response.status,
      latencyMs,
      model: data?.model || model,
      message: reply ? "اتصال برقرار است." : "پاسخ خالی برگشت؛ مدل یا کلید را بررسی کنید.",
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      message: error?.name === "AbortError" ? "زمان اتصال تمام شد." : "اتصال به سرویس برقرار نشد.",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function adminAiTokenTest(request, env, id) {
  const body = (await readJson(request)) || {};
  let token = String(body.token || "").trim();
  let baseUrl = String(body.base_url || "").trim();
  let model = String(body.model || "").trim();
  const rowId = Number(id) || 0;
  if (rowId) {
    const row = await env.DB.prepare("SELECT * FROM ai_tokens WHERE id = ?").bind(rowId).first();
    if (!row) throw new ApiError(404, "توکن هوش مصنوعی پیدا نشد.");
    token = await openAiToken(env, row.token_enc);
    if (!token) throw new ApiError(409, "کلید ذخیره‌شده خوانا نیست؛ حذفش کنید و دوباره اضافه کنید.");
    baseUrl = row.base_url || "";
    model = row.model || "";
  }
  if (!token) token = aiApiKey(env);
  if (!token) throw new ApiError(400, "کلید API را وارد کنید.");
  if (!model) {
    model = String((await getSettings(env)).ai_model || env.AI_MODEL || "gpt-4o-mini").trim() || "gpt-4o-mini";
  }
  const result = await testAiToken(env, { key: token, baseUrl, model });
  if (rowId) {
    const now = Date.now();
    await env.DB.prepare(
      "UPDATE ai_tokens SET status = ?, last_error = ?, last_checked_at = ?, updated_at = ? WHERE id = ?"
    )
      .bind(result.ok ? "ok" : "fail", result.ok ? "" : String(result.message || ""), now, now, rowId)
      .run();
  }
  await logAudit(env, "ai.token_test", `token=${rowId || "env"} ok=${result.ok}`, clientIp(request));
  return result;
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

async function isCustomerBotContact(env, botId) {
  const id = String(botId || "main");
  if (id === "main") return false;
  try {
    const row = await env.DB.prepare("SELECT customer_id FROM bots WHERE id = ?").bind(id).first();
    return Number(row?.customer_id || 0) > 0;
  } catch {
    return false;
  }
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
       AND COALESCE(c.bot_id, 'main') NOT IN (SELECT id FROM bots WHERE customer_id > 0)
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
  const contact = await env.DB.prepare("SELECT * FROM contacts WHERE chat_id = ? ORDER BY bot_id, business_connection_id LIMIT 1")
    .bind(chatId)
    .first();
  if (!contact) throw new ApiError(404, "مخاطب پیدا نشد.");
  if (await isCustomerBotContact(env, contact.bot_id)) throw new ApiError(404, "مخاطب پیدا نشد.");
  const { results } = await env.DB.prepare(
    "SELECT id, direction, text, status, rule_id, bot_id, media_type, media_file_id, media_mime, media_name, created_at FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT 300"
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
  const contentType = request.headers.get("content-type") || "";
  let text = "";
  let file = null;
  let mediaTypeHint = null;
  let mediaFileId = null;
  let mediaType = null;
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    text = String(form.get("text") || "").trim().slice(0, 4000);
    file = form.get("file");
    mediaTypeHint = String(form.get("mediaType") || "").trim();
    mediaFileId = String(form.get("mediaFileId") || "").trim() || null;
    mediaType = String(form.get("mediaType") || "").trim() || null;
  } else {
    const body = await readJson(request);
    text = String(body?.text || "").trim().slice(0, 4000);
    mediaFileId = body?.mediaFileId ? String(body.mediaFileId).trim() : null;
    mediaType = body?.mediaType ? String(body.mediaType).trim() : null;
  }
  const contact = await env.DB.prepare(
    "SELECT chat_id, business_connection_id, bot_id FROM contacts WHERE chat_id = ?"
  )
    .bind(chatId)
    .first();
  if (!contact) throw new ApiError(404, "مخاطب پیدا نشد.");
  if (await isCustomerBotContact(env, contact.bot_id)) throw new ApiError(404, "مخاطب پیدا نشد.");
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

  // Media send path
  if (file || mediaFileId) {
    const sendToken = token || (await botToken(env, botId)) || await resolveMainBotToken(env);
    // determine method
    let method = "sendDocument";
    let field = "document";
    let mType = mediaType || "document";
    if (mediaFileId) {
      // type provided by client
      if (mType === "photo") { method = "sendPhoto"; field = "photo"; }
      else if (mType === "sticker") { method = "sendSticker"; field = "sticker"; }
      else if (mType === "animation" || mType === "gif") { method = "sendAnimation"; field = "animation"; mType = "animation"; }
      else if (mType === "video") { method = "sendVideo"; field = "video"; }
      else if (mType === "audio") { method = "sendAudio"; field = "audio"; }
      else if (mType === "voice") { method = "sendVoice"; field = "voice"; }
      else { method = "sendDocument"; field = "document"; mType = "document"; }
    } else if (file) {
      const mime = file.type || "";
      const name = file.name || "";
      if (mime.startsWith("image/gif") || name.toLowerCase().endsWith(".gif")) {
        method = "sendAnimation"; field = "animation"; mType = "animation";
      } else if (mime.startsWith("image/") && (mime.includes("webp") || name.toLowerCase().endsWith(".webp"))) {
        method = "sendSticker"; field = "sticker"; mType = "sticker";
      } else if (mime.startsWith("image/")) {
        method = "sendPhoto"; field = "photo"; mType = "photo";
      } else if (mime.startsWith("video/")) {
        method = "sendVideo"; field = "video"; mType = "video";
      } else if (mime.startsWith("audio/")) {
        method = "sendAudio"; field = "audio"; mType = "audio";
      } else {
        method = "sendDocument"; field = "document"; mType = "document";
      }
    }
    let payload = { chat_id: chatId };
    if (businessConnectionId) payload.business_connection_id = businessConnectionId;
    if (text) payload.caption = text;
    let response;
    if (mediaFileId) {
      payload[field] = mediaFileId;
      response = await tg(env, method, payload, sendToken);
    } else {
      // multipart upload via fetch directly
      const form = new FormData();
      form.append("chat_id", String(chatId));
      if (businessConnectionId) form.append("business_connection_id", businessConnectionId);
      if (text) form.append("caption", text);
      form.append(field, file, file.name || "file");
      try {
        const r = await fetch(`https://api.telegram.org/bot${sendToken}/${method}`, { method: "POST", body: form });
        const data = await r.json().catch(() => null);
        if (data && data.ok) response = { ok: true, result: data.result };
        else response = { ok: false, description: data?.description || `خطای تلگرام (${r.status})`, status: r.status };
      } catch (e) {
        response = { ok: false, description: String(e?.message || e) };
      }
    }
    let status;
    let ok;
    let returnedFileId = mediaFileId || null;
    if (response.ok) {
      ok = true;
      status = "sent";
      const res = response.result || {};
      returnedFileId =
        (Array.isArray(res.photo) ? res.photo[res.photo.length - 1]?.file_id : null) ||
        res.sticker?.file_id ||
        res.animation?.file_id ||
        res.video?.file_id ||
        res.document?.file_id ||
        res.audio?.file_id ||
        res.voice?.file_id ||
        returnedFileId;
    } else if (response.simulated) {
      ok = true;
      status = "simulated";
    } else {
      ok = false;
      status = `failed: ${String(response.description || "error").slice(0, 180)}`;
    }
    await insertMessage(env, chatId, "out", text || (mediaFileId ? "" : (file?.name || "")), status, {
      businessConnectionId,
      botId,
      mediaType: mType,
      mediaFileId: returnedFileId,
      mediaMime: file?.type || null,
      mediaName: file?.name || null,
    });
    await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ?").bind(chatId).run();
    await logAudit(env, "message.reply", `chat=${chatId}`, clientIp(request));
    if (!ok && !response.simulated) {
      throw new ApiError(502, `ارسال نشد: ${String(response.description || response.status).slice(0, 200)}`);
    }
    return { ok: true, status, simulated: !!response.simulated };
  }

  if (!text) throw new ApiError(400, "متن پاسخ خالی است.");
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
async function adminMedia(env, fileId, url) {
  const botId = String(url.searchParams.get("bot") || "main");
  const token =
    botId === "main"
      ? await resolveMainBotToken(env)
      : await botToken(env, botId);
  if (!token) return new Response("token missing", { status: 503 });
  try {
    const gr = await fetch(
      `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`
    );
    const gd = await gr.json().catch(() => null);
    if (!gd || !gd.ok || !gd.result?.file_path) {
      return new Response(String(gd?.description || "getFile failed"), { status: 404 });
    }
    const fr = await fetch(
      `https://api.telegram.org/file/bot${token}/${gd.result.file_path}`
    );
    if (!fr.ok) return new Response("download failed", { status: 502 });
    const headers = new Headers(fr.headers);
    // fetch() already decoded the body, so these headers would make the browser
    // try to decode it a second time.
    headers.delete("content-encoding");
    headers.delete("content-length");
    headers.delete("transfer-encoding");
    headers.set("cache-control", "private, max-age=3600");
    headers.set("content-disposition", "inline");
    return new Response(fr.body, { status: 200, headers });
  } catch (e) {
    return new Response(String(e?.message || e), { status: 502 });
  }
}


async function adminBlock(request, env, chatId) {
  const body = await readJson(request);
  const blocked = body?.blocked ? 1 : 0;
  await env.DB.prepare("UPDATE contacts SET blocked = ? WHERE chat_id = ?").bind(blocked, chatId).run();
  await logAudit(env, blocked ? "contact.block" : "contact.unblock", `chat=${chatId}`, clientIp(request));
  return { ok: true, blocked: !!blocked };
}

async function adminApprove(request, env, chatId) {
  const body = await readJson(request);
  const approved = body?.approved ? 1 : 0;
  const existing = await env.DB.prepare("SELECT chat_id FROM contacts WHERE chat_id = ?")
    .bind(chatId)
    .first();
  if (!existing) throw new ApiError(404, "مخاطب پیدا نشد.");
  await env.DB.prepare("UPDATE contacts SET approved = ? WHERE chat_id = ?").bind(approved, chatId).run();
  await logAudit(env, approved ? "contact.approve" : "contact.unapprove", `chat=${chatId}`, clientIp(request));
  return { ok: true, approved: !!approved };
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

/* ---- contact profile photos ---------------------------------------- */

// File paths and avatar bytes are cached so opening a conversation many times
// does not ask Telegram again. The DB stores the newest profile photo file_id
// per contact; a missing photo is re-checked after a short while, not per view.
const AVATAR_PHOTO_TTL_MS = 6 * 3600_000;
const AVATAR_MISS_TTL_MS = 30 * 60_000;
const avatarPathCache = new Map();

async function contactTokenString(env, botId) {
  if (botId && botId !== "main") return (await botToken(env, botId)) || "";
  return (await resolveMainBotToken(env)) || "";
}

function pickProfilePhotoFileId(photos) {
  const sizes = Array.isArray(photos?.[0]) ? photos[0] : [];
  if (!sizes.length) return "";
  const medium = sizes.find((size) => Number(size.width || 0) >= 200);
  return String((medium || sizes[sizes.length - 1])?.file_id || "");
}

// Telegram answers getUserProfilePhotos with an empty list when the user has
// no photo or hides it from bots. A Business-connected chat still only exposes
// what Telegram lets the bot see, so the user's privacy choice is respected;
// the panel keeps the initial-letter avatar in that case.
async function contactAvatarFileId(env, contact, { force = false } = {}) {
  const chatId = Number(contact?.chat_id);
  if (!Number.isFinite(chatId) || chatId <= 0) return "";
  const now = Date.now();
  const stored = String(contact.avatar_file_id || "");
  const checkedAt = Number(contact.avatar_at || 0);
  if (!force) {
    if (stored && now - checkedAt < AVATAR_PHOTO_TTL_MS) return stored;
    if (!stored && checkedAt && now - checkedAt < AVATAR_MISS_TTL_MS) return "";
  }
  const token = await contactTokenString(env, contact.bot_id || "main");
  if (!token) return stored;
  let fileId = "";
  try {
    const photos = await tg(env, "getUserProfilePhotos", { user_id: chatId, limit: 1 }, token, 8000);
    if (photos.ok && !photos.simulated) fileId = pickProfilePhotoFileId(photos.result?.photos);
    if (!fileId && photos.ok && !photos.simulated) {
      // Channels, groups and some Business chats expose the photo on getChat.
      const chat = await tg(env, "getChat", { chat_id: chatId }, token, 8000);
      fileId = String(chat.result?.photo?.small_file_id || chat.result?.photo?.big_file_id || "");
    }
  } catch {
    return stored;
  }
  try {
    await env.DB.prepare("UPDATE contacts SET avatar_file_id = ?, avatar_at = ? WHERE chat_id = ?")
      .bind(fileId, now, chatId)
      .run();
  } catch {
    /* an older schema must not fail the avatar request */
  }
  return fileId;
}

async function telegramFilePath(env, fileId, token) {
  const cached = avatarPathCache.get(fileId);
  if (cached && Date.now() - cached.at < 30 * 60_000) return cached.path;
  const file = await tg(env, "getFile", { file_id: fileId }, token, 8000);
  const path = file.ok && file.result?.file_path ? String(file.result.file_path) : "";
  if (!path) return "";
  if (avatarPathCache.size > 400) avatarPathCache.clear();
  avatarPathCache.set(fileId, { at: Date.now(), path });
  return path;
}

async function contactAvatarResponse(env, contact, { force = false } = {}) {
  const fileId = await contactAvatarFileId(env, contact, { force });
  if (!fileId) throw new ApiError(404, "تصویر پروفایل برای این مخاطب در دسترس نیست.");
  const token = await contactTokenString(env, contact.bot_id || "main");
  if (!token) throw new ApiError(404, "توکن ربات تنظیم نشده است.");
  const path = await telegramFilePath(env, fileId, token);
  if (!path) throw new ApiError(404, "فایل تصویر پیدا نشد.");
  let cache = null;
  try {
    cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  } catch {
    cache = null;
  }
  const cacheKey = cache
    ? new Request(
        `https://avatar.monchi.internal/${encodeURIComponent(contact.bot_id || "main")}/${encodeURIComponent(fileId)}`
      )
    : null;
  if (cache && cacheKey) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    } catch {
      /* the edge cache is optional */
    }
  }
  let response;
  try {
    response = await fetch(`https://api.telegram.org/file/bot${token}/${path}`);
  } catch {
    throw new ApiError(502, "دریافت تصویر از تلگرام ناموفق بود.");
  }
  if (!response.ok) throw new ApiError(404, "تصویر پروفایل از تلگرام دریافت نشد.");
  const buffer = await response.arrayBuffer();
  let contentType = response.headers.get("content-type") || "";
  if (!contentType || contentType === "application/octet-stream") {
    const ext = String(path).toLowerCase().split(".").pop();
    contentType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
  }
  const headers = { "content-type": contentType, "cache-control": "private, max-age=3600" };
  if (cache && cacheKey) {
    try {
      await cache.put(
        cacheKey,
        new Response(buffer, {
          status: 200,
          headers: { ...headers, "cache-control": "public, max-age=21600" },
        })
      );
    } catch {
      /* caching the bytes is a bonus */
    }
  }
  return new Response(buffer, { status: 200, headers });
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
      approved: !!row.approved,
      namePending: Number(row.profile_pending) === 1,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      tags,
      note: row.note || "",
    };
  });
  return { contacts, tags: [...allTags].sort() };
}

// Fills in the real name and @username of a contact the panel already stored. It
// runs after the answer has gone out with a short timeout, so a slow Telegram
// never holds up the admin.
async function fetchContactProfile(env, chatId) {
  try {
    await fillContactProfile(env, chatId);
  } finally {
    // The panel stops showing the placeholder as pending even when Telegram
    // never answered; the name simply stays what it was.
    await env.DB.prepare("UPDATE contacts SET profile_pending = 0 WHERE chat_id = ?")
      .bind(chatId)
      .run();
  }
}

async function fillContactProfile(env, chatId) {
  const response = await tg(env, "getChat", { chat_id: chatId }, null, 3000);
  if (!response.ok || !response.result) return;
  const profile = response.result;
  const row = await env.DB.prepare("SELECT first_name FROM contacts WHERE chat_id = ?")
    .bind(chatId)
    .first();
  if (!row) return;
  // Name and surname go together: a name typed by hand keeps its row untouched,
  // while a placeholder or empty name is replaced by the Telegram profile.
  const unnamed = !row.first_name || row.first_name === `کاربر ${chatId}`;
  const first = unnamed ? String(profile.first_name || "").slice(0, 80) : "";
  const last = unnamed ? String(profile.last_name || "").slice(0, 80) : "";
  await env.DB.prepare(
    `UPDATE contacts SET
       first_name = COALESCE(NULLIF(?, ''), first_name),
       last_name = COALESCE(NULLIF(?, ''), last_name),
       username = COALESCE(NULLIF(?, ''), username)
     WHERE chat_id = ?`
  )
    .bind(first, last, String(profile.username || "").slice(0, 80), chatId)
    .run();
}

// A name typed in the add-contact form is a deliberate label, so it replaces
// whatever the contact was called before — otherwise typing it does nothing for
// contacts that already exist.
async function applyTypedName(env, chatId, typedName, request) {
  if (!typedName) return;
  await env.DB.prepare("UPDATE contacts SET first_name = ?, last_name = '' WHERE chat_id = ?")
    .bind(typedName, chatId)
    .run();
  await logAudit(env, "contact.rename", `chat=${chatId} ${typedName}`, clientIp(request));
}

async function adminAddContact(request, env, ctx = null) {
  const body = (await readJson(request)) || {};
  let query = String(body.query || "").trim();
  query = query.replace(/^https?:\/\/t\.me\//i, "").replace(/^@/, "").trim();
  if (!query) throw new ApiError(400, "شناسهٔ عددی یا نام کاربری را وارد کنید.");
  const typedName = String(body.name || "").trim().slice(0, 80);
  // Fire-and-forget: waitUntil keeps the Worker alive for it, and hosts without
  // waitUntil simply keep running the job after the response.
  const refreshProfile = (chatId) => {
    const job = fetchContactProfile(env, chatId).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(job);
  };
  // A numeric id is a complete chat id, so it is stored at once and the profile
  // is fetched afterwards, outside this response.
  if (/^-?\d{3,20}$/.test(query)) {
    const chatId = Number(query);
    const existing = await env.DB.prepare(
      "SELECT first_name, last_name, username FROM contacts WHERE chat_id = ?"
    )
      .bind(chatId)
      .first();
    if (!existing) {
      const first = typedName || `کاربر ${chatId}`;
      await upsertContact(env, chatId, { first_name: first }, false, null, "main");
      await logAudit(env, "contact.create", `chat=${chatId} ${first}`, clientIp(request));
    } else {
      await applyTypedName(env, chatId, typedName, request);
    }
    // Only a placeholder name is worth flagging: a name the owner typed is
    // already what the panel should show.
    const placeholder =
      !typedName &&
      (!existing || !existing.first_name || existing.first_name === `کاربر ${chatId}`);
    if (placeholder) {
      await env.DB.prepare("UPDATE contacts SET profile_pending = 1 WHERE chat_id = ?")
        .bind(chatId)
        .run();
    }
    refreshProfile(chatId);
    return {
      ok: true,
      profilePending: true,
      contact: {
        chatId,
        name:
          typedName ||
          [existing?.first_name, existing?.last_name].filter(Boolean).join(" ") ||
          `کاربر ${chatId}`,
        username: existing?.username || "",
      },
    };
  }
  // Only Telegram can turn @name into an id, so this one needs the lookup, with
  // a short timeout and no retry.
  const response = await tg(env, "getChat", { chat_id: "@" + query }, null, 4000);
  const profile = response.ok ? response.result : null;
  if (!profile) {
    const existing = await env.DB.prepare(
      "SELECT * FROM contacts WHERE lower(username) = lower(?)"
    ).bind(query).first();
    if (existing) {
      await applyTypedName(env, existing.chat_id, typedName, request);
      return {
        ok: true,
        contact: {
          chatId: existing.chat_id,
          name:
            typedName ||
            [existing.first_name, existing.last_name].filter(Boolean).join(" ") ||
            `کاربر ${existing.chat_id}`,
          username: existing.username || query,
        },
      };
    }
    throw new ApiError(
      400,
      "کاربر با این نام کاربری پیدا نشد. تلگرام اجازهٔ جستجوی مخاطب ناشناس را به ربات نمی‌دهد؛ کاربر باید یک‌بار ربات را استارت کند یا شناسهٔ عددی او را وارد کنید."
    );
  }
  const chatId = Number(profile.id);
  const first = String(typedName || profile.first_name || `کاربر ${chatId}`).slice(0, 80);
  const last = String(profile.last_name || "").slice(0, 80);
  const username = String(profile.username || query).slice(0, 80);
  await upsertContact(env, chatId, { first_name: first, last_name: last, username }, false, null, "main");
  // upsertContact keeps the surname of an existing row when it is handed nothing,
  // so a typed name is written once more to replace both parts of the old name.
  if (typedName) await applyTypedName(env, chatId, typedName, request);
  await logAudit(env, "contact.create", `chat=${chatId} ${username || first}`.trim(), clientIp(request));
  return { ok: true, contact: { chatId, name: typedName || [first, last].filter(Boolean).join(" "), username } };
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

async function adminDeleteContact(request, env, chatId) {
  const existing = await env.DB.prepare("SELECT first_name, username FROM contacts WHERE chat_id = ?")
    .bind(chatId)
    .first();
  if (!existing) throw new ApiError(404, "مخاطب پیدا نشد.");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM messages WHERE chat_id = ?").bind(chatId),
    env.DB.prepare("DELETE FROM contacts WHERE chat_id = ?").bind(chatId),
  ]);
  await logAudit(
    env,
    "contact.delete",
    `chat=${chatId} ${existing.username || existing.first_name || ""}`.trim(),
    clientIp(request)
  );
  return { ok: true };
}

async function adminProfiles(env) {
  const { results: bots } = await env.DB.prepare(
    "SELECT id, label, username, status, customer_id, created_at FROM bots ORDER BY created_at ASC"
  ).all();
  const { results: connections } = await env.DB.prepare(
    `SELECT id, bot_id, user_id, user_chat_id, user_name, username, is_enabled, can_reply,
       connected_at, last_checked_at, check_error
     FROM business_connections ORDER BY connected_at DESC`
  ).all();
  return { bots: bots || [], connections: connections || [] };
}

async function mainBotUserRow(env, chatId) {
  const id = String(chatId || "").trim();
  if (!/^-?\d{1,20}$/.test(id)) return null;
  return env.DB.prepare("SELECT * FROM main_bot_users WHERE chat_id = ?").bind(id).first();
}

async function getMainBotUserSettings(env, chatId, row = null) {
  const base = await getSettingsCached(env);
  const userRow = row || (await mainBotUserRow(env, chatId));
  if (!userRow) return base;
  let overrides = {};
  try { overrides = JSON.parse(userRow.settings_json || "{}") || {}; } catch { overrides = {}; }
  return { ...base, ...overrides, admin_chat_id: base.admin_chat_id, webhook_secret: base.webhook_secret };
}

function mainUserWorkHoursSummary(raw) {
  const dayNames = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
  try {
    const parsed = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed) || parsed.length !== 7) return "پیش‌فرض ادمین";
    return parsed
      .map((entry, index) => dayNames[index] + " " + (entry && entry.on ? String(entry.from) + "-" + String(entry.to) : "تعطیل"))
      .join(" · ");
  } catch {
    return "پیش‌فرض ادمین";
  }
}

async function adminBotUsers(env, url) {
  const q = String(url?.searchParams.get("q") || "").trim().slice(0, 60);
  const status = String(url?.searchParams.get("status") || "").trim();
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const where = [];
  const binds = [];
  if (q) {
    where.push("(c.first_name LIKE ? OR c.last_name LIKE ? OR c.username LIKE ? OR CAST(c.chat_id AS TEXT) LIKE ?)");
    binds.push(like, like, like, like);
  }
  if (status === "blocked") where.push("c.blocked = 1");
  else if (status === "approved") where.push("c.approved = 1");
  else if (status === "receipts") where.push("(SELECT COUNT(*) FROM receipts r WHERE r.chat_id = c.chat_id) > 0");
  const sql = `SELECT c.chat_id, c.username, c.first_name, c.last_name, c.msg_count, c.unread,
      c.blocked, c.approved, c.bot_id, c.first_seen, c.last_seen,
      (SELECT COUNT(*) FROM receipts r WHERE r.chat_id = c.chat_id) AS receipt_count,
      (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.chat_id) AS message_count,
      (SELECT b.label FROM bots b WHERE b.id = c.bot_id) AS bot_label
    FROM contacts c
    ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY c.last_seen DESC LIMIT 500`;
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  const users = (results || []).map((row) => ({
    chatId: Number(row.chat_id),
    username: row.username || "",
    name: [row.first_name, row.last_name].filter(Boolean).join(" ") || `کاربر ${row.chat_id}`,
    msgCount: Number(row.msg_count || 0),
    messageCount: Number(row.message_count || 0),
    receiptCount: Number(row.receipt_count || 0),
    unread: Number(row.unread || 0),
    blocked: Number(row.blocked) === 1,
    approved: Number(row.approved) === 1,
    botId: row.bot_id || "main",
    botLabel: row.bot_label || (String(row.bot_id || "main") === "main" ? "ربات اصلی" : String(row.bot_id || "")),
    firstSeen: Number(row.first_seen || 0),
    lastSeen: Number(row.last_seen || 0),
  }));
  const statsRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
       SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) AS active,
       SUM(CASE WHEN blocked = 1 THEN 1 ELSE 0 END) AS blocked,
       (SELECT COUNT(DISTINCT chat_id) FROM receipts) AS with_receipts
     FROM contacts`
  )
    .bind(Date.now() - 86400_000)
    .first();
  return {
    users,
    stats: {
      total: Number(statsRow?.total || 0),
      active: Number(statsRow?.active || 0),
      blocked: Number(statsRow?.blocked || 0),
      withReceipts: Number(statsRow?.with_receipts || 0),
    },
  };
}

async function adminMainBotUsers(env) {
  const { results } = await env.DB.prepare(
    "SELECT chat_id, name, username, settings_json, created_at, updated_at FROM main_bot_users ORDER BY created_at ASC"
  ).all();
  return { users: results || [] };
}

async function adminMainBotUserAdd(request, env) {
  const body = (await readJson(request)) || {};
  const chatId = String(body?.chat_id || "").trim();
  if (!/^-?\d{1,20}$/.test(chatId)) throw new ApiError(400, "chat_id نامعتبر است.");
  const name = String(body?.name || "").trim().slice(0, 80);
  const username = String(body?.username || "").trim().slice(0, 80);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO main_bot_users(chat_id, name, username, settings_json, created_at, updated_at)
     VALUES (?, ?, ?, '{}', ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET name=excluded.name, username=excluded.username, updated_at=excluded.updated_at`
  ).bind(chatId, name, username, now, now).run();
  return { ok: true, chat_id: chatId };
}

async function adminMainBotUserRemove(env, chatId) {
  const id = String(chatId || "").trim();
  if (!/^-?\d{1,20}$/.test(id)) throw new ApiError(400, "chat_id نامعتبر است.");
  await env.DB.prepare("DELETE FROM main_bot_users WHERE chat_id = ?").bind(id).run();
  return { ok: true };
}

async function saveMainBotUserSettings(env, chatId, patch = {}) {
  const row = await mainBotUserRow(env, chatId);
  if (!row) throw new ApiError(404, "کاربر ربات اصلی پیدا نشد.");
  let overrides = {};
  try { overrides = JSON.parse(row.settings_json || "{}") || {}; } catch { overrides = {}; }
  if (patch.__reset) {
    overrides = {};
  } else {
    if (Array.isArray(patch.__remove)) {
      for (const key of patch.__remove) delete overrides[key];
    }
    for (const key of ["secretary_enabled", "away_message", "ack_message", "timezone", "work_hours"]) {
      if (patch[key] !== undefined) overrides[key] = String(patch[key]);
    }
  }
  await env.DB.prepare(
    "UPDATE main_bot_users SET settings_json = ?, updated_at = ? WHERE chat_id = ?"
  ).bind(JSON.stringify(overrides), Date.now(), String(chatId)).run();
  return getMainBotUserSettings(env, chatId);
}

async function adminMainBotUserSettings(request, env, chatId) {
  const body = (await readJson(request)) || {};
  const patch = {};
  patch.__remove = [];
  if (body.secretary_enabled === null) patch.__remove.push("secretary_enabled");
  else if (body.secretary_enabled !== undefined) patch.secretary_enabled = String(body.secretary_enabled) === "1" ? "1" : "0";
  if (body.away_message === null || body.away_message === "") patch.__remove.push("away_message");
  else if (body.away_message !== undefined) patch.away_message = String(body.away_message).slice(0, 1000);
  if (body.ack_message === null || body.ack_message === "") patch.__remove.push("ack_message");
  else if (body.ack_message !== undefined) patch.ack_message = String(body.ack_message).slice(0, 1000);
  if (body.timezone === null || body.timezone === "") {
    patch.__remove.push("timezone");
  } else if (body.timezone !== undefined) {
    const sanitized = sanitizeSettings({ timezone: String(body.timezone) });
    patch.timezone = sanitized.timezone;
  }
  if (body.work_hours === null) {
    patch.__remove.push("work_hours");
  } else if (body.work_hours !== undefined) {
    const sanitized = sanitizeSettings({ work_hours: body.work_hours });
    patch.work_hours = sanitized.work_hours;
  }
  if (body.reset === true) patch.__reset = true;
  await saveMainBotUserSettings(env, chatId, patch);
  return { ok: true };
}

async function adminProfileState(request, env, id) {
  const body = await readJson(request);
  const enabled = body?.enabled === true ? 1 : 0;
  const connection = await env.DB.prepare("SELECT * FROM business_connections WHERE id = ?")
    .bind(String(id))
    .first();
  if (!connection) throw new ApiError(404, "پروفایل اتصال پیدا نشد.");
  await env.DB.prepare("UPDATE business_connections SET is_enabled = ?, updated_at = ? WHERE id = ?")
    .bind(enabled, Date.now(), String(id))
    .run();
  await logAudit(
    env,
    "business.profile",
    `profile=${connection.user_name || connection.username || id} state=${enabled ? "on" : "off"}`,
    clientIp(request)
  );
  return { ok: true, enabled: !!enabled };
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

async function adminUseTemplate(request, env, id) {
  const row = await env.DB.prepare("SELECT id, title, body, uses FROM templates WHERE id = ?")
    .bind(id)
    .first();
  if (!row) throw new ApiError(404, "قالب پیدا نشد.");
  await env.DB.prepare("UPDATE templates SET uses = uses + 1 WHERE id = ?").bind(id).run();
  await logAudit(env, "template.use", row.title, clientIp(request));
  return { ok: true, uses: Number(row.uses || 0) + 1, template: { id: row.id, title: row.title, body: row.body } };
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
  // A free plan is a one-month trial: a new account without an explicit expiry
  // gets the cap now, so the panel and the portal show the real end date.
  if (!existing && !customer.expires_at && Number(customer.price || 0) === 0) {
    customer.expires_at = now + FREE_PLAN_DAYS * 86400_000;
  }
  if (existing) {
    const rotate = Boolean(password) || customer.status !== existing.status;
    const hash = password ? await hashPassword(password) : existing.pass_hash;
    await env.DB.prepare(
      `UPDATE customers SET username = ?, name = ?, email = ?, phone = ?, company = ?, plan = ?,
         status = ?, price = ?, bot_limit = ?, expires_at = ?, note = ?, pass_hash = ?,
         session_epoch = COALESCE(session_epoch, 0) + ? WHERE id = ?`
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
    // The panel shows the password once so the admin can hand it to the
    // customer; only the hash is stored, so this is the only time it exists.
    return {
      ok: true,
      created: false,
      id: existing.id,
      credentials: password ? { username: customer.username, password } : null,
    };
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
  return {
    ok: true,
    created: true,
    id: result.meta?.last_row_id,
    credentials: { username: customer.username, password },
  };
}

async function adminDeleteCustomer(request, env, id) {
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?").bind(id).first();
  if (!customer) throw new ApiError(404, "مشتری پیدا نشد.");
  await removeCustomerCompletely(env, customer);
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
    let connectCode = String(row.connect_code || "");
    if (!connectCode) {
      connectCode = randomHex(6);
      await env.DB.prepare("UPDATE bots SET connect_code = ? WHERE id = ?")
        .bind(connectCode, row.id)
        .run();
    }
    const businessRow = await env.DB.prepare(
      "SELECT user_name, username FROM business_connections WHERE bot_id = ? AND is_enabled = 1 ORDER BY updated_at DESC LIMIT 1"
    )
      .bind(row.id)
      .first();
    bots.push({
      id: row.id,
      label: row.label || "",
      username: row.username || "",
      status: row.status || "offline",
      connectCode,
      ownerTelegramId: Number(row.owner_telegram_id || 0),
      telegramLink: row.username ? `https://t.me/${row.username}?start=connect_${connectCode}` : "",
      businessConnected: Boolean(businessRow),
      businessName: businessRow ? businessRow.user_name || (businessRow.username ? `@${businessRow.username}` : "") : "",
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

/* ------------------------------------------------------------------ */
/* billing, usage limits, lifecycle notices                            */
/* ------------------------------------------------------------------ */

function customerGate(customer) {
  if (!customer) return { ok: false, reason: "missing" };
  if (customer.status === "suspended") return { ok: false, reason: "suspended" };
  const endsAt = effectiveEndsAt(customer);
  if (endsAt > 0 && endsAt < Date.now()) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true, reason: "" };
}

async function tenantOfBot(env, botId) {
  if (!botId || botId === "main") return null;
  const row = await env.DB.prepare(
    `SELECT b.customer_id, c.id AS tenant_id, c.username, c.name, c.status, c.plan, c.price,
       c.expires_at, c.bot_limit, c.message_limit, c.telegram_chat_id, c.notify_telegram,
       c.session_epoch, c.referral_code
     FROM bots b LEFT JOIN customers c ON c.id = b.customer_id WHERE b.id = ?`
  )
    .bind(botId)
    .first();
  if (!row || !Number(row.customer_id || 0)) return null;
  return { ...row, id: Number(row.customer_id) };
}

async function usageForCustomer(env, customerId, since = monthStart()) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM messages m
     WHERE m.direction = 'auto' AND m.created_at >= ?
       AND (m.bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
            OR m.business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))`
  )
    .bind(since, customerId, customerId)
    .first();
  return Number(row?.c || 0);
}

async function valueStatsFor(env, customerId, days = 7) {
  const since = Date.now() - days * 86400_000;
  const results = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(*) AS c FROM messages m
       WHERE m.direction = 'auto' AND m.created_at >= ?
         AND (m.bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
              OR m.business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))`
    ).bind(since, customerId, customerId),
    env.DB.prepare(
      `SELECT COUNT(*) AS c FROM messages m
       WHERE m.direction = 'in' AND m.created_at >= ?
         AND (m.bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
              OR m.business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))`
    ).bind(since, customerId, customerId),
    env.DB.prepare(
      `SELECT COUNT(DISTINCT c.chat_id) AS c FROM contacts c
       WHERE c.last_seen >= ?
         AND (c.bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
              OR c.business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))`
    ).bind(since, customerId, customerId),
  ]);
  const autoReplies = countOf(results[0]);
  return {
    days,
    autoReplies,
    incoming: countOf(results[1]),
    conversations: countOf(results[2]),
    // A conservative estimate for the value card: two minutes per automatic reply.
    minutesSaved: autoReplies * 2,
  };
}

async function ensureReferralCode(env, customer) {
  if (customer.referral_code) return customer.referral_code;
  const base =
    String(customer.username || "user")
      .replace(/[^a-zA-Z0-9]/g, "")
      .toLowerCase()
      .slice(0, 10) || "user";
  let code = `${base}${randomHex(2)}`;
  for (let i = 0; i < 4; i += 1) {
    const exists = await env.DB.prepare("SELECT 1 AS x FROM customers WHERE referral_code = ?")
      .bind(code)
      .first();
    if (!exists) break;
    code = `${base}${randomHex(3)}`;
  }
  await env.DB.prepare("UPDATE customers SET referral_code = ? WHERE id = ?")
    .bind(code, customer.id)
    .run();
  customer.referral_code = code;
  return code;
}

async function onceNotice(env, customerId, kind, periodKey) {
  const result = await env.DB.prepare(
    "INSERT OR IGNORE INTO notice_log(customer_id, kind, period_key, sent_at) VALUES (?, ?, ?, ?)"
  )
    .bind(customerId, kind, periodKey, Date.now())
    .run();
  return Number(result?.meta?.changes || 0) > 0;
}

async function notifyCustomer(env, customer, text, { parseMode = null } = {}) {
  if (!customer || !Number(customer.notify_telegram || 0)) return false;
  const chat = String(customer.telegram_chat_id || "").trim();
  if (!/^-?\d{3,20}$/.test(chat)) return false;
  let token = null;
  const bot = await env.DB.prepare(
    "SELECT token_enc FROM bots WHERE customer_id = ? ORDER BY created_at ASC LIMIT 1"
  )
    .bind(customer.id)
    .first();
  if (bot) token = await openToken(env, bot.token_enc);
  if (!token) {
    const resolved = await resolveMainBotToken(env);
    if (resolved) token = resolved;
  }
  if (!token) return false;
  try {
    const result = await tg(
      env,
      "sendMessage",
      { chat_id: chat, text: String(text).slice(0, 3900), disable_web_page_preview: true, ...(parseMode ? { parse_mode: parseMode } : {}) },
      token
    );
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

async function notifyOwner(env, text) {
  const settings = await getSettings(env);
  if (!settings.admin_chat_id) return false;
  try {
    const result = await tg(env, "sendMessage", {
      chat_id: settings.admin_chat_id,
      text: String(text).slice(0, 3900),
      disable_web_page_preview: true,
    });
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

async function renewCustomer(env, customer, months, { monthly = 0 } = {}) {
  const days = Math.max(1, Math.round(Number(months || 1) * PLAN_MONTH_DAYS));
  const base = Math.max(Date.now(), Number(customer.expires_at || 0));
  const expires = base + days * 86400_000;
  // `monthly` is the price of one month, never the total of a multi-month
  // payment: the panel and the customer portal show it as «هزینهٔ ماهانه».
  // It also marks the account as paid, so a priced plan is not cut back to the
  // one-month free trial.
  const amount = Math.max(0, Math.round(Number(monthly) || 0));
  await env.DB.prepare(
    `UPDATE customers SET status = 'active', expires_at = ?,
       price = CASE WHEN ? > 0 THEN ? ELSE price END WHERE id = ?`
  )
    .bind(expires, amount, amount, customer.id)
    .run();
  await logAudit(env, "billing.renew", `${customer.username} · ${days} روز`, "billing");
  return expires;
}

async function settleInvoice(env, invoice, { method = "card", reference = "" } = {}) {
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
    .bind(invoice.customer_id)
    .first();
  if (!customer) throw new ApiError(404, "مشتری فاکتور پیدا نشد.");
  // The invoice covers 1, 3, 6 or 12 months, so the total is divided by the
  // months it bought before it is stored as the monthly price.
  const invoiceMonths = Math.max(1, Number(invoice.months || 1) || 1);
  const invoiceMonthly = Math.round(Math.max(0, Number(invoice.amount || 0) || 0) / invoiceMonths);
  const expires = await renewCustomer(env, customer, invoice.months, { monthly: invoiceMonthly });
  await env.DB.prepare(
    "UPDATE invoices SET status = 'paid', method = ?, reference = ?, paid_at = ? WHERE id = ?"
  )
    .bind(method, reference || invoice.reference || "", Date.now(), invoice.id)
    .run();
  if (invoice.discount_code) {
    await env.DB.prepare("UPDATE discounts SET uses = uses + 1 WHERE code = ?")
      .bind(invoice.discount_code)
      .run();
  }
  const settings = await getSettings(env);
  const bonusDays = Math.max(0, Number(settings.referral_bonus_days || 30) || 30);
  if (Number(customer.referred_by || 0) > 0 && !Number(customer.referral_rewarded || 0)) {
    const referrer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
      .bind(Number(customer.referred_by))
      .first();
    if (referrer) {
      const base = Math.max(Date.now(), Number(referrer.expires_at || 0));
      await env.DB.prepare("UPDATE customers SET expires_at = ? WHERE id = ?")
        .bind(base + bonusDays * 86400_000, referrer.id)
        .run();
      await env.DB.prepare("UPDATE customers SET referral_rewarded = 1 WHERE id = ?")
        .bind(customer.id)
        .run();
      await notifyCustomer(
        env,
        referrer,
        `🎁 یکی از دعوت‌شده‌های شما اشتراک خرید؛ ${bonusDays} روز به اشتراک شما اضافه شد.`
      );
    }
  }
  await notifyCustomer(
    env,
    customer,
    `✅ پرداخت فاکتور #${invoice.id} ثبت شد و اشتراک شما تا ${new Date(expires)
      .toISOString()
      .slice(0, 10)} فعال است.`
  );
  return expires;
}

async function billingSettings(env) {
  const settings = await getSettings(env);
  const __gw = await gatewayConfig(env);
  return {
    card: settings.billing_card || "",
    holder: settings.billing_holder || "",
    note: settings.billing_note || "",
    support: settings.billing_support || "",
    receipt: receiptTemplateOf(settings),
    receiptFail: receiptFailTemplateOf(settings),
    trialDays: FREE_PLAN_DAYS,
    gatewayReady: __gw.sandbox || Boolean(__gw.merchantId),
    gatewayMerchantId: __gw.merchantId === "4ced0a1e-4ad8-4309-9668-3ea3ae8e8897" ? "" : __gw.merchantId,
    gatewaySandbox: __gw.sandbox,
    months: RENEW_MONTHS,
    plans: Object.fromEntries(
      Object.keys(CUSTOMER_PLANS).map((id) => {
        const plan = planQuote(id, settings);
        return [
          id,
          {
            title: plan.title,
            price: plan.price,
            basePrice: plan.basePrice,
            discount: plan.discount,
            botLimit: plan.botLimit,
            messageLimit: plan.messageLimit,
            operators: plan.operators,
            seats: plan.seats,
            features: plan.features,
          },
        ];
      })
    ),
  };
}

/* ------------------------------------------------------------------ */
/* F-coin subscription payments                                        */
/* ------------------------------------------------------------------ */

// One F-coin is worth this many tomans when it pays for a subscription. The
// price of a plan in coins is therefore its monthly price divided by this, so a
// 490,000 plan costs 49 coins per month.
const COIN_VALUE_TOMAN = 10000;

function coinPriceOf(monthly, months = 1) {
  const price = Number(monthly || 0) * Math.max(1, Number(months) || 1);
  return Math.max(1, Math.ceil(price / COIN_VALUE_TOMAN));
}

async function coinBalanceOf(env, chatId) {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(amount), 0) AS b FROM coin_balances WHERE chat_id = ?"
  )
    .bind(Number(chatId))
    .first();
  return Number(row?.b || 0);
}

/* Every coin purchase goes through here: the coins are taken first, the invoice
 * is written for the history, and only then the subscription is renewed. A
 * failure or a race that drops the balance below zero refunds the coins, so a
 * customer never pays for a month they did not get. */
async function buyWithCoins(env, customer, months, source = "portal", chatIdOverride = 0) {
  const monthly = Number(customer.price || 0) || planOf(customer.plan).price;
  if (!(monthly > 0)) {
    throw new ApiError(409, "پلن فعلی شما رایگان است؛ خرید با F-coin برای پلن‌های پولی است.");
  }
  const safeMonths = Math.max(1, Math.min(12, Number(months) || 1));
  const chatId = Number(String(customer.telegram_chat_id || "").trim() || chatIdOverride || 0);
  if (!chatId) {
    throw new ApiError(409, "اول شناسهٔ تلگرام خود را ثبت کنید تا موجودی F-coin شما پیدا شود.");
  }
  const cost = coinPriceOf(monthly, safeMonths);
  const balance = await coinBalanceOf(env, chatId);
  if (balance < cost) {
    throw new ApiError(
      409,
      `F-coin کافی نیست: ${cost} لازم است و ${balance} دارید. برای دریافت F-coin از کد هدیه استفاده کنید.`
    );
  }
  const now = Date.now();
  const created = await env.DB.prepare(
    `INSERT INTO invoices(customer_id, months, amount, discount_code, discount_amount, status, method, created_at)
     VALUES (?, ?, ?, '', 0, 'pending', 'coin', ?)`
  )
    .bind(customer.id, safeMonths, monthly * safeMonths, now)
    .run();
  const invoiceId = Number(created.meta?.last_row_id || 0);
  const refund = async (status) => {
    await env.DB.prepare(
      "INSERT INTO coin_balances (chat_id, amount, reason, created_at) VALUES (?, ?, ?, ?)"
    )
      .bind(chatId, cost, `refund:inv${invoiceId}`, Date.now())
      .run();
    await env.DB.prepare("UPDATE invoices SET status = ? WHERE id = ?").bind(status, invoiceId).run();
  };
  await env.DB.prepare(
    "INSERT INTO coin_balances (chat_id, amount, reason, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(chatId, -cost, `subscribe:${customer.plan}:${safeMonths}:inv${invoiceId}`, now)
    .run();
  if ((await coinBalanceOf(env, chatId)) < 0) {
    await refund("canceled");
    throw new ApiError(409, "موجودی F-coin همین حالا تغییر کرد؛ دوباره تلاش کنید.");
  }
  const invoice = await env.DB.prepare("SELECT * FROM invoices WHERE id = ?").bind(invoiceId).first();
  try {
    const expires = await settleInvoice(env, invoice, { method: "coin", reference: `fcoin:${cost}` });
    await logAudit(
      env,
      "billing.coin",
      `${customer.username} · ${safeMonths} ماه · ${cost} f-coin · ${source}`,
      source === "bot" ? "telegram" : "portal"
    );
    return { expires, cost, months: safeMonths, balance: await coinBalanceOf(env, chatId), invoiceId };
  } catch (error) {
    await refund("failed");
    throw error;
  }
}

async function portalCoinSubscribe(request, env, session) {
  const body = (await readJson(request)) || {};
  const result = await buyWithCoins(env, session.customer, Number(body.months) || 1, "portal");
  return { ok: true, ...result };
}

/* /fcoin and /subscribe inside the bot. A customer renews with the coins on
 * their Telegram account without opening the panel. */
async function handleCoinCommand(env, settings, { customer, chatId, command, arg, botId = "main", token = null, message = null }) {
  const coinChat = Number(String(customer.telegram_chat_id || "").trim() || chatId || 0);
  const balance = coinChat ? await coinBalanceOf(env, coinChat) : 0;
  const monthly = Number(customer.price || 0) || planOf(customer.plan).price;
  const plansLine =
    monthly > 0
      ? `\nتمدید یک‌ماهه: ${coinPriceOf(monthly, 1)} f-coin\nبرای خرید: /subscribe 1`
      : "\nپلن فعلی رایگان است؛ خرید و تمدید با F-coin برای پلن‌های پولی است.";
  if (command === "fcoin") {
    await sendAndStore(
      env,
      chatId,
      `🪙 موجودی F-coin شما: ${balance}\nهر ۱ f-coin = ${COIN_VALUE_TOMAN.toLocaleString("fa-IR")} تومان${plansLine}`,
      "out",
      null,
      { botId, token, replyToMessageId: message?.message_id }
    );
    return;
  }
  const months = Math.max(1, Math.min(12, parseInt(String(arg || "").replace(/[^\d]/g, ""), 10) || 1));
  if (!(monthly > 0)) {
    await sendAndStore(env, chatId, plansLine.trim(), "out", null, { botId, token, replyToMessageId: message?.message_id });
    return;
  }
  const cost = coinPriceOf(monthly, months);
  if (balance < cost) {
    await sendAndStore(
      env,
      chatId,
      `🪙 موجودی کافی نیست.\nهزینهٔ ${months} ماه: ${cost} f-coin · موجودی شما: ${balance} f-coin\nکد هدیه را با /redeem <code> وارد کنید.`,
      "out",
      null,
      { botId, token, replyToMessageId: message?.message_id }
    );
    return;
  }
  try {
    const result = await buyWithCoins(env, customer, months, "bot", chatId);
    const until = new Date(Number(result.expires)).toISOString().slice(0, 10);
    await sendAndStore(
      env,
      chatId,
      `✅ اشتراک ${months} ماهه با F-coin فعال شد.\nاعتبار تا: ${until}\nهزینه: ${result.cost} f-coin · موجودی جدید: ${result.balance} f-coin`,
      "out",
      null,
      { botId, token, replyToMessageId: message?.message_id }
    );
  } catch (error) {
    await sendAndStore(env, chatId, `خرید انجام نشد: ${error?.message || error}`, "out", null, { botId, token, replyToMessageId: message?.message_id });
  }
}

async function portalBilling(env, session, origin = "") {
  const customer = session.customer;
  const plan = planQuote(customer.plan, await getSettings(env));
  const settings = await billingSettings(env);
  const used = await usageForCustomer(env, customer.id);
  const limit = Number(customer.message_limit || 0) || plan.messageLimit || 0;
  const { results: invoices } = await env.DB.prepare(
    "SELECT * FROM invoices WHERE customer_id = ? ORDER BY id DESC LIMIT 24"
  )
    .bind(customer.id)
    .all();
  const { results: operators } = await env.DB.prepare(
    "SELECT id, username, name, role, created_at, last_login FROM customer_users WHERE customer_id = ? ORDER BY id ASC"
  )
    .bind(customer.id)
    .all();
  const referralCode = await ensureReferralCode(env, customer);
  const invited = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM customers WHERE referred_by = ?"
  )
    .bind(customer.id)
    .first();
  const value = await valueStatsFor(env, customer.id);
  const clients = Number(customer.parent_id || 0)
    ? []
    : (
        await env.DB.prepare(
          `SELECT id, username, name, plan, status, expires_at, created_at FROM customers
           WHERE parent_id = ? ORDER BY created_at DESC LIMIT 50`
        )
          .bind(customer.id)
          .all()
      ).results || [];
  const monthlyPrice = Number(customer.price || 0) || plan.price || 0;
  const coinChatId = Number(String(customer.telegram_chat_id || "").trim()) || 0;
  return {
    customer: customerSummary(customer),
    plan: { id: customer.plan, ...plan },
    usage: { used, limit, remaining: Math.max(0, limit - used), period: monthKey() },
    monthlyPrice,
    coin: {
      registered: Boolean(coinChatId),
      balance: coinChatId ? await coinBalanceOf(env, coinChatId) : 0,
      valueToman: COIN_VALUE_TOMAN,
      price: monthlyPrice > 0 ? coinPriceOf(monthlyPrice, 1) : 0,
    },
    invoices: (invoices || []).map((row) => ({
      id: Number(row.id),
      months: Number(row.months),
      amount: Number(row.amount),
      discountCode: row.discount_code || "",
      discountAmount: Number(row.discount_amount || 0),
      status: row.status,
      method: row.method,
      reference: row.reference || "",
      createdAt: Number(row.created_at || 0),
      paidAt: Number(row.paid_at || 0),
    })),
    billing: {
      card: settings.card,
      holder: settings.holder,
      note: settings.note,
      support: settings.support,
      gatewayReady: settings.gatewayReady,
    },
    months: settings.months,
    referral: {
      code: referralCode,
      link: `${String(origin || "").replace(/\/+$/, "")}/?ref=${encodeURIComponent(referralCode)}#pricing`,
      invited: Number(invited?.c || 0),
      bonusDays: Math.max(0, Number((await getSettings(env)).referral_bonus_days || 30) || 30),
    },
    operators: operators || [],
    operator: session.operator || null,
    value,
    clients,
    canManage: (session.operator?.role || "owner") === "owner",
  };
}

async function portalInvoiceCreate(request, env, session) {
  const customer = session.customer;
  const body = (await readJson(request)) || {};
  const months = Number(body.months) || 1;
  if (!RENEW_MONTHS.includes(months)) throw new ApiError(400, "دورهٔ تمدید نامعتبر است.");
  const monthly = Number(customer.price || 0) || planOf(customer.plan).price;
  if (monthly <= 0) {
    throw new ApiError(409, "برای این پلن مبلغی ثبت نشده است؛ برای تعیین پلن با پشتیبانی تماس بگیرید.");
  }
  const base = monthly * months;
  const code = String(body.code || "")
    .trim()
    .toUpperCase()
    .slice(0, 24);
  let discount = 0;
  if (code) {
    const row = await env.DB.prepare("SELECT * FROM discounts WHERE code = ? AND active = 1")
      .bind(code)
      .first();
    if (!row) throw new ApiError(400, "کد تخفیف معتبر نیست.");
    if (Number(row.max_uses || 0) > 0 && Number(row.uses || 0) >= Number(row.max_uses)) {
      throw new ApiError(400, "ظرفیت این کد تخفیف پر شده است.");
    }
    discount = Math.round((base * Math.min(100, Math.max(0, Number(row.percent || 0)))) / 100);
  }
  const amount = Math.max(0, base - discount);
  const result = await env.DB.prepare(
    `INSERT INTO invoices(customer_id, months, amount, discount_code, discount_amount, status, method, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 'card', ?)`
  )
    .bind(customer.id, months, amount, code, discount, Date.now())
    .run();
  await logAudit(
    env,
    "billing.invoice",
    `${customer.username} · ${months} ماه · ${amount}`,
    clientIp(request)
  );
  return {
    ok: true,
    invoice: {
      id: Number(result.meta?.last_row_id),
      months,
      amount,
      discountAmount: discount,
      status: "pending",
    },
    billing: (await billingSettings(env)),
  };
}

async function portalInvoiceProof(request, env, session) {
  const body = (await readJson(request)) || {};
  const id = Number(body.id || 0);
  const reference = String(body.reference || "")
    .trim()
    .slice(0, 120);
  if (reference.length < 3) {
    throw new ApiError(400, "کد پیگیری یا چهار رقم آخر کارت را وارد کنید.");
  }
  const invoice = await env.DB.prepare("SELECT * FROM invoices WHERE id = ? AND customer_id = ?")
    .bind(id, session.customerId)
    .first();
  if (!invoice) throw new ApiError(404, "فاکتور پیدا نشد.");
  if (invoice.status === "paid") return { ok: true, invoice: { id, status: "paid" } };
  await env.DB.prepare("UPDATE invoices SET status = 'review', reference = ?, note = ? WHERE id = ?")
    .bind(reference, String(body.note || "").slice(0, 300), id)
    .run();
  await notifyOwner(
    env,
    `🧾 فاکتور #${id} در انتظار تأیید\nمشتری: ${session.customer.name || session.customer.username}\nمبلغ: ${invoice.amount} تومان\nپیگیری: ${reference}`
  );
  await logAudit(env, "billing.proof", `${session.customer.username} · #${id}`, clientIp(request));
  return { ok: true, invoice: { id, status: "review" } };
}

async function gatewayConfig(env) {
  const settings = await getSettings(env);
  const merchantId = String(settings.gateway_merchant_id || env.ZARINPAL_MERCHANT_ID || "").trim();
  const sandbox =
    String(settings.gateway_sandbox || "").trim() === "1" ||
    String(env.ZARINPAL_SANDBOX || "").trim().toLowerCase() === "true";
  const effectiveMerchant = merchantId || (sandbox ? "4ced0a1e-4ad8-4309-9668-3ea3ae8e8897" : "");
  return {
    merchantId: effectiveMerchant,
    sandbox,
    base: sandbox ? "https://sandbox.zarinpal.com" : "https://payment.zarinpal.com",
  };
}
async function zarinpalSandbox(env) {
  return (await gatewayConfig(env)).sandbox;
}
async function zarinpalBase(env) {
  return (await gatewayConfig(env)).base;
}
async function zarinpalMerchant(env) {
  return (await gatewayConfig(env)).merchantId;
}

async function zarinpalRequest(env, { amount, description, callback, mobile, email }) {
  const merchantId = zarinpalMerchant(env);
  if (!merchantId) throw new ApiError(409, "درگاه پرداخت تنظیم نشده است.");
  const response = await fetch(`${await zarinpalBase(env)}/pg/v4/payment/request.json`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      merchant_id: merchantId,
      amount: Math.max(1000, Math.round(Number(amount) * 10)),
      description: String(description).slice(0, 200),
      callback_url: callback,
      metadata: { mobile: mobile || undefined, email: email || undefined },
    }),
  });
  const data = await response.json().catch(() => ({}));
  const authority = data?.data?.authority;
  if (!response.ok || !authority) {
    throw new ApiError(502, String(data?.errors?.message || "درگاه پرداخت پاسخ نداد.").slice(0, 200));
  }
  return authority;
}

async function zarinpalVerify(env, amount, authority) {
  const merchantId = zarinpalMerchant(env);
  if (!merchantId) return { ok: false };
  const response = await fetch(`${await zarinpalBase(env)}/pg/v4/payment/verify.json`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      merchant_id: merchantId,
      amount: Math.max(1000, Math.round(Number(amount) * 10)),
      authority,
    }),
  });
  const data = await response.json().catch(() => ({}));
  const code = Number(data?.data?.code || 0);
  // 100 = success, 101 = already verified (idempotent callback).
  return { ok: response.ok && (code === 100 || code === 101), ref: data?.data?.ref_id || "" };
}

async function portalCheckout(request, env, session, url) {
  const body = (await readJson(request)) || {};
  const invoice = await env.DB.prepare("SELECT * FROM invoices WHERE id = ? AND customer_id = ?")
    .bind(Number(body.id || 0), session.customerId)
    .first();
  if (!invoice) throw new ApiError(404, "فاکتور پیدا نشد.");
  if (invoice.status === "paid") throw new ApiError(409, "این فاکتور قبلاً پرداخت شده است.");
  if (!(Number(invoice.amount) > 0)) throw new ApiError(409, "مبلغ فاکتور نامعتبر است.");
  const callback = `${url.origin}/api/billing/callback?invoice=${invoice.id}`;
  const authority = await zarinpalRequest(env, {
    amount: invoice.amount,
    description: `تمدید اشتراک ${session.customer.name || session.customer.username} · ${invoice.months} ماه`,
    callback,
    mobile: session.customer.phone || "",
    email: session.customer.email || "",
  });
  await env.DB.prepare("UPDATE invoices SET method = 'gateway', reference = ? WHERE id = ?")
    .bind(authority, invoice.id)
    .run();
  return { ok: true, payUrl: `${await zarinpalBase(env)}/pg/StartPay/${authority}` };
}

async function billingCallback(request, env, url) {
  const invoiceId = Number(url.searchParams.get("invoice") || 0);
  const authority = String(url.searchParams.get("Authority") || "").trim();
  const status = String(url.searchParams.get("Status") || "").toUpperCase();
  const portalPath = `/u/${encodeURIComponent((env.PANEL_SECRET || "").trim())}`;
  const back = (state) =>
    new Response(null, {
      status: 302,
      headers: { location: `${url.origin}${portalPath}?pay=${state}` },
    });
  const invoice = await env.DB.prepare("SELECT * FROM invoices WHERE id = ?").bind(invoiceId).first();
  const storedAuthority = String(invoice?.reference || "").split("|")[0];
  if (!invoice || !authority || authority !== storedAuthority) return back("failed");
  // Idempotent: an already-paid invoice must not renew the subscription again.
  if (invoice.status === "paid") return back("ok");
  if (status !== "OK") {
    await env.DB.prepare("UPDATE invoices SET status = 'canceled' WHERE id = ?").bind(invoice.id).run();
    return back("canceled");
  }
  const verified = await zarinpalVerify(env, invoice.amount, authority).catch(() => ({ ok: false }));
  if (!verified.ok) return back("failed");
  try {
    await settleInvoice(env, invoice, { method: "gateway", reference: `${authority}|${verified.ref || ""}` });
  } catch {
    return back("failed");
  }
  return back("ok");
}

async function adminInvoices(env, url) {
  const status = String(url?.searchParams.get("status") || "open").trim();
  const where = status === "all" ? "" : status === "paid" ? "WHERE i.status = 'paid'" : "WHERE i.status IN ('pending', 'review')";
  const { results } = await env.DB.prepare(
    `SELECT i.*, c.username, c.name, c.plan FROM invoices i JOIN customers c ON c.id = i.customer_id
     ${where} ORDER BY i.id DESC LIMIT 100`
  ).all();
  const summary = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM invoices WHERE status IN ('pending','review')) AS open_count,
       (SELECT COALESCE(SUM(amount), 0) FROM invoices WHERE status = 'paid' AND paid_at >= ?) AS paid_30d`
  )
    .bind(Date.now() - 30 * 86400_000)
    .first();
  return {
    invoices: (results || []).map((row) => ({
      id: Number(row.id),
      customerId: Number(row.customer_id),
      customer: row.name || row.username,
      username: row.username,
      plan: row.plan,
      months: Number(row.months),
      amount: Number(row.amount),
      discountCode: row.discount_code || "",
      status: row.status,
      method: row.method,
      reference: row.reference || "",
      note: row.note || "",
      createdAt: Number(row.created_at || 0),
      paidAt: Number(row.paid_at || 0),
    })),
    openCount: Number(summary?.open_count || 0),
    paid30d: Number(summary?.paid_30d || 0),
  };
}

async function adminInvoiceAction(request, env, id, action) {
  const invoice = await env.DB.prepare("SELECT * FROM invoices WHERE id = ?").bind(id).first();
  if (!invoice) throw new ApiError(404, "فاکتور پیدا نشد.");
  if (invoice.status === "paid") throw new ApiError(409, "این فاکتور قبلاً تسویه شده است.");
  const body = (await readJson(request).catch(() => ({}))) || {};
  if (action === "approve") {
    const expires = await settleInvoice(env, invoice, { method: invoice.method === "gateway" ? "gateway" : "card" });
    await logAudit(env, "billing.approve", `#${id} · ${invoice.amount}`, clientIp(request));
    return { ok: true, expiresAt: expires, ...(await adminInvoices(env)) };
  }
  if (action === "reject") {
    await env.DB.prepare("UPDATE invoices SET status = 'rejected', note = ? WHERE id = ?")
      .bind(String(body.note || "تأیید نشد").slice(0, 300), id)
      .run();
    const customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
      .bind(invoice.customer_id)
      .first();
    if (customer) {
      await notifyCustomer(
        env,
        customer,
        `⚠️ فاکتور #${id} تأیید نشد: ${String(body.note || "اطلاعات پرداخت نامشخص بود.").slice(0, 200)}`
      );
    }
    await logAudit(env, "billing.reject", `#${id}`, clientIp(request));
    return { ok: true, ...(await adminInvoices(env)) };
  }
  throw new ApiError(400, "عملیات فاکتور نامعتبر است.");
}

async function adminBilling(env) {
  return billingSettings(env);
}

async function adminSaveBilling(request, env) {
  const body = (await readJson(request)) || {};
  const patch = {};
  for (const [key, max] of [
    ["billing_card", 60],
    ["billing_holder", 80],
    ["billing_note", 400],
    ["billing_support", 80],
    ["billing_receipt", 600],
    ["billing_receipt_fail", 600],
  ]) {
    // The panel sends camelCase keys, so billing_receipt_fail is receiptFail.
    const field = key
      .replace(/^billing_/, "")
      .replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    if (body[field] !== undefined) {
      patch[key] = String(body[field] ?? "")
        .trim()
        .slice(0, max);
    }
  }
  if (body.trialDays !== undefined) {
    // The free plan is one month, so the stored value is pinned to 30 days.
    patch.trial_days = String(FREE_PLAN_DAYS);
  }
  if (body.referralBonusDays !== undefined) {
    patch.referral_bonus_days = String(Math.max(0, Math.min(180, Number(body.referralBonusDays) || 0)));
  }
  for (const id of Object.keys(CUSTOMER_PLANS)) {
    const rawPrice = body.planPrices?.[id];
    if (rawPrice !== undefined) {
      const price = Number(rawPrice);
      if (!Number.isFinite(price)) throw new ApiError(400, `قیمت پلن ${id} نامعتبر است.`);
      patch[`plan_price_${id}`] = String(Math.max(0, Math.min(1_000_000_000, Math.round(price))));
    }
    const rawDiscount = body.planDiscounts?.[id];
    if (rawDiscount !== undefined) {
      const discount = Number(rawDiscount);
      if (!Number.isFinite(discount)) throw new ApiError(400, `تخفیف پلن ${id} نامعتبر است.`);
      patch[`plan_discount_${id}`] = String(Math.max(0, Math.min(100, Math.round(discount))));
    }
  }
  if (body.gatewayMerchantId !== undefined) {
    patch.gateway_merchant_id = String(body.gatewayMerchantId ?? "").trim().slice(0, 120);
  }
  if (body.gatewaySandbox !== undefined) {
    patch.gateway_sandbox = body.gatewaySandbox ? "1" : "0";
  }
  if (Object.keys(patch).length) await saveSettings(env, patch);
  await logAudit(env, "billing.settings", Object.keys(patch).join(","), clientIp(request));
  return { ok: true, ...(await billingSettings(env)) };
}

async function adminDiscounts(env) {
  const { results } = await env.DB.prepare("SELECT * FROM discounts ORDER BY created_at DESC LIMIT 100").all();
  return {
    discounts: (results || []).map((row) => ({
      code: row.code,
      percent: Number(row.percent),
      maxUses: Number(row.max_uses),
      uses: Number(row.uses),
      active: Number(row.active) === 1,
      createdAt: Number(row.created_at || 0),
    })),
  };
}

async function adminSaveDiscount(request, env) {
  const body = (await readJson(request)) || {};
  const code = String(body.code || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 24);
  if (code.length < 3) throw new ApiError(400, "کد تخفیف حداقل ۳ نویسه باشد.");
  const percent = Math.max(1, Math.min(100, Number(body.percent) || 10));
  const maxUses = Math.max(0, Math.min(10000, Number(body.maxUses) || 0));
  await env.DB.prepare(
    `INSERT INTO discounts(code, percent, max_uses, uses, active, created_at) VALUES (?, ?, ?, 0, 1, ?)
     ON CONFLICT(code) DO UPDATE SET percent = excluded.percent, max_uses = excluded.max_uses, active = 1`
  )
    .bind(code, percent, maxUses, Date.now())
    .run();
  await logAudit(env, "discount.save", code, clientIp(request));
  return { ok: true, ...(await adminDiscounts(env)) };
}

async function adminDeleteDiscount(request, env, code) {
  await env.DB.prepare("DELETE FROM discounts WHERE code = ?")
    .bind(String(code || "").toUpperCase())
    .run();
  await logAudit(env, "discount.delete", code, clientIp(request));
  return { ok: true, ...(await adminDiscounts(env)) };
}

/* ------------------------------------------------------------------ */
/* F-coin gift codes                                                   */
/* ------------------------------------------------------------------ */

// Gives the Telegram account its own customer row and extends it by `days`.
// A brand-new account gets generated credentials and the customer panel link.
async function grantGiftSubscription(env, { chatId, planId, days, origin = "", name = "" }) {
  const plan = planOf(planId);
  const existing = await env.DB.prepare("SELECT * FROM customers WHERE telegram_chat_id = ?")
    .bind(String(chatId))
    .first();
  const settings = await getSettings(env);
  const base = String(origin || settings.public_origin || "").replace(/\/+$/, "");
  const panelPath = (env.PANEL_SECRET || "").trim()
    ? `${base}/u/${encodeURIComponent(env.PANEL_SECRET.trim())}`
    : "";
  let customer;
  let password = "";
  if (existing) {
    await env.DB.prepare(
      "UPDATE customers SET plan = ?, status = 'active', expires_at = ? WHERE id = ?"
    )
      .bind(
        planId,
        Math.max(Date.now(), Number(existing.expires_at || 0)) + days * 86400_000,
        existing.id
      )
      .run();
    customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?").bind(existing.id).first();
  } else {
    const username = await uniqueCustomerUsername(env, `tg${chatId}`);
    password = `M-${randomHex(4)}`;
    await env.DB.prepare(
      `INSERT INTO customers(username, name, email, phone, company, pass_hash, plan, status, price,
         bot_limit, expires_at, session_epoch, note, created_at, last_login, telegram_chat_id, notify_telegram, message_limit)
       VALUES (?, ?, '', '', '', ?, ?, 'active', ?, ?, ?, 0, ?, ?, 0, ?, 1, 0)`
    )
      .bind(
        username,
        String(name || `کاربر ${chatId}`).slice(0, 60),
        await hashPassword(password),
        planId,
        plan.price,
        plan.botLimit,
        Date.now() + days * 86400_000,
        "اشتراک هدیه",
        Date.now(),
        String(chatId)
      )
      .run();
    customer = await env.DB.prepare("SELECT * FROM customers ORDER BY id DESC LIMIT 1").first();
    if (customer) await ensureReferralCode(env, customer);
  }
  return { customer, password, isNew: !existing, panelPath, plan };
}

// The code belongs to whoever redeems it first: the update only lands while
// used_by is still empty, so two people cannot spend the same code.
async function redeemGiftCode(env, { code, chatId, origin = "", from = null }) {
  const normalized = String(code || "").trim().toUpperCase().slice(0, 24);
  if (!normalized) throw new ApiError(400, "کد هدیه را وارد کنید.");
  const row = await env.DB.prepare("SELECT * FROM gift_codes WHERE code = ?").bind(normalized).first();
  if (!row) throw new ApiError(404, "کد هدیه نامعتبر است.");
  if (row.used_by) throw new ApiError(409, "این کد قبلاً استفاده شده است.");
  const days = Math.max(0, Number(row.days || 0));
  const amount = Math.max(0, Number(row.amount || 0));
  const now = Date.now();
  const codeId = row.id;
  const giveCoins = async () => {
    if (amount <= 0) return 0;
    const inserted = await env.DB.prepare(
      "INSERT INTO coin_balances (chat_id, amount, reason, created_at) VALUES (?,?,?,?)"
    )
      .bind(chatId, amount, "gift:" + normalized, now)
      .run();
    return Number(inserted.meta?.last_row_id || 0);
  };
  const dropCoins = async (coinId) => {
    if (!coinId) return;
    try {
      await env.DB.prepare("DELETE FROM coin_balances WHERE id = ? AND chat_id = ?")
        .bind(coinId, chatId)
        .run();
    } catch {
      /* the rollback is best effort */
    }
  };
  // Pay the reward first and spend the code last. A failing insert then cannot
  // burn the code. The conditional update still stops two users from getting the
  // same code at the same moment.
  const coinId = await giveCoins();
  const claim = await env.DB.prepare(
    "UPDATE gift_codes SET used_by = ?, used_at = ? WHERE id = ? AND used_by IS NULL"
  )
    .bind(String(chatId), now, codeId)
    .run();
  if (Number(claim.meta?.changes || 0) === 0) {
    await dropCoins(coinId);
    throw new ApiError(409, "این کد همین لحظه توسط کس دیگری استفاده شد.");
  }
  let subscription = null;
  if (days) {
    try {
      subscription = await grantGiftSubscription(env, {
        chatId,
        planId: row.plan || "pro",
        days,
        origin,
        name: from?.first_name || "",
      });
    } catch (error) {
      // Give the code back, so the user can try again after the error.
      await dropCoins(coinId);
      try {
        await env.DB.prepare(
          "UPDATE gift_codes SET used_by = NULL, used_at = NULL WHERE id = ? AND used_by = ?"
        )
          .bind(codeId, String(chatId))
          .run();
      } catch {
        /* the release is best effort */
      }
      throw error;
    }
  }
  await logAudit(env, "giftcode.redeem", `${normalized} chat=${chatId} days=${days} coins=${amount}`, "telegram");
  return { code: normalized, days, amount, subscription };
}

function giftRedeemMessage(result) {
  const lines = [`🎁 کد هدیه ${escapeHtml(result.code)} فعال شد.`];
  if (result.subscription) {
    const { customer, password, isNew, panelPath, plan } = result.subscription;
    lines.push(isNew ? "حسابت ساخته شد ✅" : "اشتراکت تمدید شد ✅");
    lines.push(`پلن: ${escapeHtml(plan.title)} · ${result.days} روز`);
    lines.push(`اعتبار تا: ${new Date(customer.expires_at).toISOString().slice(0, 10)}`);
    if (isNew) lines.push(`\n👤 نام کاربری: <code>${escapeHtml(customer.username)}</code>\n🔑 رمز موقت: <code>${escapeHtml(password)}</code>`);
    if (panelPath) lines.push(`\n🔐 پنل مشتری: ${escapeHtml(panelPath)}`);
    lines.push(
      "\nاز پنل، رباتت را با توکن @BotFather اضافه کن و قواعد پاسخ را بنویس."
    );
  }
  if (result.amount) lines.push(`🪙 ${result.amount} f-coin به حسابت اضافه شد.`);
  return lines.join("\n");
}

// The site only checks a code; it never spends it, because the gift is tied to
// the Telegram account that opens the bot link.
async function giftLookup(request, env, url) {
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return json({ error: "forbidden_origin" }, 403);
  const gate = await bumpThrottle(env, `gift:${clientIp(request)}`, 20, 10 * 60_000);
  if (!gate.allowed) {
    return json({ error: "rate_limited", message: "تعداد تلاش زیاد بود؛ چند دقیقه بعد امتحان کنید." }, 429);
  }
  const body = (await readJson(request)) || {};
  const code = String(body.code || "").trim().toUpperCase().slice(0, 24);
  if (!code) throw new ApiError(400, "کد هدیه را وارد کنید.");
  const row = await env.DB.prepare("SELECT * FROM gift_codes WHERE code = ?").bind(code).first();
  if (!row) throw new ApiError(404, "این کد هدیه وجود ندارد.");
  if (row.used_by) throw new ApiError(409, "این کد قبلاً استفاده شده است.");
  const settings = await getSettings(env);
  const username = String(settings.bot_username || "").replace(/^@/, "").trim();
  const days = Math.max(0, Number(row.days || 0));
  return {
    ok: true,
    code,
    days,
    amount: Math.max(0, Number(row.amount || 0)),
    planTitle: days ? planOf(row.plan || "pro").title : "",
    botUrl: username ? `https://t.me/${username}?start=gift_${code}` : "",
  };
}

async function adminGiftCodes(env) {
  const { results } = await env.DB.prepare(
    "SELECT id, code, amount, days, plan, used_by, used_at, created_at FROM gift_codes ORDER BY created_at DESC LIMIT 200"
  ).all();
  return {
    giftCodes: (results || []).map((row) => ({
      id: Number(row.id),
      code: row.code,
      amount: Number(row.amount || 0),
      days: Number(row.days || 0),
      plan: row.plan || "pro",
      usedBy: row.used_by ? String(row.used_by) : "",
      usedAt: Number(row.used_at || 0),
      createdAt: Number(row.created_at || 0),
    })),
  };
}

async function adminCreateGiftCode(request, env) {
  const body = (await readJson(request)) || {};
  const code = String(body.code || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 24);
  if (code.length < 3) throw new ApiError(400, "کد هدیه حداقل ۳ نویسه باشد.");
  const amount = Math.max(0, Math.min(100000, Number(body.amount) || 0));
  const days = Math.max(0, Math.min(730, Number(body.days) || 0));
  if (!amount && !days) throw new ApiError(400, "کد باید روز اشتراک یا F-coin داشته باشد.");
  const plan = Object.hasOwn(CUSTOMER_PLANS, String(body.plan || "")) && String(body.plan) !== "trial"
    ? String(body.plan)
    : "pro";
  await env.DB.prepare(
    "INSERT INTO gift_codes(code, amount, days, plan, created_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(code, amount, days, plan, Date.now())
    .run();
  await logAudit(env, "giftcode.create", `${code}:${days}d/${amount}c`, clientIp(request));
  return { ok: true, ...(await adminGiftCodes(env)) };
}

async function adminDeleteGiftCode(request, env, code) {
  await env.DB.prepare("DELETE FROM gift_codes WHERE code = ?")
    .bind(String(code || "").toUpperCase())
    .run();
  await logAudit(env, "giftcode.delete", code, clientIp(request));
  return { ok: true, ...(await adminGiftCodes(env)) };
}

/* ------------------------------------------------------------------ */
/* subscription gate, chat cleanup and engagement features             */
/* ------------------------------------------------------------------ */

function unlockedState() {
  return { locked: false, reason: "owner", endsAt: 0, daysLeft: null, customer: null };
}

// The free plans are a one-month trial, not a free-forever account: a free plan
// with no explicit expiry stops one month after the account was created.
const FREE_PLAN_DAYS = 30;

// An account counts as paid when its row carries a price. The catalogue price
// covers pro, business and agency. A plan the owner priced in the panel (for
// example «شروع») counts once the customer row records what that customer paid,
// so a paid account keeps its own end date instead of the one-month free cap.
function customerIsPaid(customer) {
  if (!customer) return false;
  if (Number(customer.price || 0) > 0) return true;
  return Number(planOf(customer.plan).price || 0) > 0;
}

function freePlanEndsAt(customer) {
  if (!customer) return 0;
  if (customerIsPaid(customer)) return 0;
  const created = Number(customer.created_at || 0);
  return created > 0 ? created + FREE_PLAN_DAYS * 86400_000 : 0;
}

function freePlanCap(customer) {
  const created = Number(customer?.created_at || 0);
  return created > 0 ? created + FREE_PLAN_DAYS * 86400_000 : 0;
}

// A free plan is one month from the day the account was made. Nothing extends
// it: not a referral bonus, not a gift of days, not an older longer expiry.
// Paid plans keep their own end date.
function effectiveEndsAt(customer) {
  if (!customer) return 0;
  const endsAt = Number(customer.expires_at || 0) || freePlanEndsAt(customer);
  if (customerIsPaid(customer)) return endsAt;
  const cap = freePlanCap(customer);
  if (!cap) return endsAt;
  return endsAt > 0 ? Math.min(endsAt, cap) : cap;
}

function subscriptionState(customer) {
  if (!customer) return unlockedState();
  const endsAt = effectiveEndsAt(customer);
  const daysLeft = endsAt ? Math.ceil((endsAt - Date.now()) / 86400_000) : null;
  if (customer.status === "suspended") {
    return { locked: true, reason: "suspended", endsAt, daysLeft, customer };
  }
  if (endsAt > 0 && endsAt <= Date.now()) {
    return { locked: true, reason: "expired", endsAt, daysLeft: 0, customer };
  }
  return { locked: false, reason: endsAt ? "active" : "unlimited", endsAt, daysLeft, customer };
}

async function customerForTelegramUser(env, telegramId) {
  const id = String(telegramId || "").trim();
  if (!/^-?\d{1,20}$/.test(id)) return null;
  return env.DB.prepare("SELECT * FROM customers WHERE telegram_chat_id = ?").bind(id).first();
}

/* Text-to-speech models. A multilingual model goes first so Persian and every
 * other language are spoken with a native voice; the Gemini and Deepgram
 * models stay as fallbacks for the cases where the first one has no credit. */
/* TTS is now provided by a dedicated Edge TTS module (edgeTts.js), not by
 * the AI binding. The list below is the voices offered in the panel. */
const TTS_MODELS = [];
const TTS_VOICES = ["fa-IR-DilaraNeural", "fa-IR-FaridNeural", "en-US-AvaMultilingualNeural", "en-US-AndrewMultilingualNeural"];

/* A provider answers with bytes, a stream, a base64 string or a link, depending
 * on the model. Telegram needs the bytes themselves, so every shape becomes a
 * byte array before the upload. */
async function ttsResponseBytes(result) {
  if (!result) return null;
  if (result instanceof Response) return new Uint8Array(await result.arrayBuffer());
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (ArrayBuffer.isView(result)) return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  if (typeof result === "object" && typeof result.arrayBuffer === "function") {
    return new Uint8Array(await result.arrayBuffer());
  }
  if (typeof result === "object" && typeof result.getReader === "function") {
    const chunks = [];
    const reader = result.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(new Uint8Array(value));
    }
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
  const audio = result?.audio || result?.result?.audio || "";
  if (typeof audio === "string" && audio.startsWith("http")) {
    const res = await fetch(audio);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  }
  if (typeof audio === "string" && audio.length > 100) {
    const binary = atob(audio);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }
  return null;
}

async function synthesizeSpeech(env, text, voice, settings = {}) {
  // Dedicated offline TTS: bundled espeak-ng (no external services, no AI).
  const speed = Number(settings.tts_speed ?? 0);
  const pitch = Number(settings.tts_pitch ?? 0);
  const gender = String(settings.tts_gender || "female").trim().toLowerCase();
  const speedFactor = 1 + (Number.isFinite(speed) ? speed : 0) / 100;
  // Infer language from the legacy tts_voice value (e.g. "fa-IR-...", "en-US-...").
  let lang = "fa";
  const v = String(settings.tts_voice || "").trim().toLowerCase();
  const m = v.match(/^([a-z]{2})/);
  if (m) lang = m[1];
  // Timezone fallback for Persian users who never changed the voice.
  if (lang === "en" && String(settings.timezone || "").startsWith("Asia/Tehran")) lang = "fa";
  return synthesizeOffline(env, text, { speed: speedFactor, gender, lang, pitch: Number.isFinite(pitch) ? pitch : 0 });
}

/* Telegram rejects a data: URI or a provider link inside the JSON body, so the
 * audio goes up as a file part. A WAV file is not a voice note, and Telegram
 * refuses it as one, so sendAudio is the second try. */
async function sendVoiceBytes(env, chatId, token, bytes, mime, { businessConnectionId = null, replyToMessageId = null } = {}) {
  // A private chat arrives without a token in its context, so the main bot
  // token is resolved here the same way sendAndStore does it.
  const resolvedToken = token ? String(token).trim() : await resolveMainBotToken(env);
  if (!resolvedToken) return { ok: false, description: "token missing" };
  if (!bytes || !bytes.byteLength) return { ok: false, description: "empty audio" };
  const type = mime || "audio/mpeg";
  const ext = type.includes("wav") ? "wav" : type.includes("ogg") ? "ogg" : "mp3";
  let last = { ok: false, description: "not sent" };
  for (const method of ["sendVoice", "sendAudio"]) {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (businessConnectionId) form.append("business_connection_id", businessConnectionId);
    if (replyToMessageId) form.append("reply_to_message_id", String(replyToMessageId));
    const field = method === "sendAudio" ? "audio" : "voice";
    form.append(field, new Blob([bytes], { type }), "voice." + ext);
    try {
      const res = await fetch("https://api.telegram.org/bot" + resolvedToken + "/" + method, { method: "POST", body: form });
      const data = await res.json().catch(() => null);
      if (data && data.ok) {
        console.log("[tts] " + method + " sent " + bytes.byteLength + " bytes");
        return { ok: true, method, result: data.result };
      }
      last = { ok: false, method, status: res.status, description: data?.description || "telegram " + res.status };
      console.log("[tts] " + method + " failed: " + last.description);
    } catch (error) {
      last = { ok: false, method, description: String(error?.message || error) };
    }
  }
  return last;
}

/* The voice button and the prompt it sends. Telegram gives a button no glass
 * look, so the emoji keeps it soft. */
const VOICE_BUTTON = { text: "🎙 ساخت ویس از متن", callback_data: "voice:ask" };
const VOICE_PROMPT = "🎙 تبدیل متن به صدا\n\nمتن خود را بفرستید تا صدا بسازم.";
const VOICE_WAIT_MS = 10 * 60_000;

/* One rule for the button, the prompt and the voice: the feature is on, and the
 * panel is paid and active. */
async function ttsAllowed(env, settings, { botId = "main", chatId = 0, businessUserId = 0 } = {}) {
  return settings.feature_tts === "1";
}

// Voice-generation quotas per subscription tier.
// free: 5 robot only; starter: 30 robot; pro: 50 own + 50 robot;
// business: 2000 own; agency: 1000 robot.
function voiceTierLimits(plan) {
  const p = String(plan || "free").toLowerCase();
  if (p === "starter") return { robot: 30, own: 0 };
  if (p === "pro") return { robot: 50, own: 50 };
  if (p === "business") return { robot: 2000, own: 2000 };
  if (p === "agency") return { robot: 1000, own: 0 };
  return { robot: 5, own: 0 }; // free
}

async function voiceTierFor(env, settings, botId, chatId) {
  let plan = "free";
  try {
    if (botId !== "main") {
      const tenant = await tenantOfBot(env, botId);
      if (tenant) plan = tenant.plan || "free";
    } else {
      const adminId = String(settings.admin_chat_id || "").trim();
      if (adminId && String(chatId) === adminId) {
        // owner: business tier (own voice) unless a customer row overrides
        plan = "business";
      }
      const customer = await customerForTelegramUser(env, chatId);
      if (customer) plan = customer.plan || plan;
    }
  } catch {}
  return { plan, limits: voiceTierLimits(plan) };
}

async function voiceUsageGet(env, chatId, botId) {
  const row = await env.DB.prepare("SELECT robot_used, own_used FROM voice_usage WHERE chat_id = ? AND bot_id = ?")
    .bind(String(chatId), String(botId || "main")).first();
  return { robot: Number(row?.robot_used || 0), own: Number(row?.own_used || 0) };
}

async function voiceUsageBump(env, chatId, botId, kind) {
  const id = String(chatId);
  const b = String(botId || "main");
  const col = kind === "own" ? "own_used" : "robot_used";
  await env.DB.prepare(
    `INSERT INTO voice_usage(chat_id, bot_id, robot_used, own_used, updated_at) VALUES (?,?,0,0,?)
     ON CONFLICT(chat_id, bot_id) DO NOTHING`
  ).bind(id, b, Date.now()).run();
  await env.DB.prepare(`UPDATE voice_usage SET ${col} = ${col} + 1, updated_at = ? WHERE chat_id = ? AND bot_id = ?`)
    .bind(Date.now(), id, b).run();
}

// One log row per conversion for the panel. A failure here never breaks a reply.
async function logConversion(env, { kind, status, chatId = "", botId = "main", detail = "" }) {
  try {
    await env.DB.prepare(
      "INSERT INTO conversions(kind, status, chat_id, bot_id, detail, created_at) VALUES (?,?,?,?,?,?)"
    )
      .bind(String(kind), String(status), String(chatId), String(botId || "main"), String(detail || "").slice(0, 300), Date.now())
      .run();
  } catch {}
}

async function downloadTelegramFile(env, token, fileId) {
  if (!token) return null;
  try {
    const meta = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const data = await meta.json().catch(() => null);
    const path = data?.result?.file_path;
    if (!path) return null;
    const res = await fetch(`https://api.telegram.org/file/bot${token}/${path}`);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

// Try to clone a received voice message via the self-hosted service (if configured).
async function tryCloneVoiceSample(env, settings, message, botId, token) {
  const audio = message.voice || message.audio;
  if (!audio || !audio.file_id) return false;
  const chatId = message.chat?.id;
  if (!chatId) return false;
  if (!selfHostedAvailable(env, settings)) return false;
  const tier = await voiceTierFor(env, settings, botId, chatId);
  if (tier.limits.own <= 0) return false;
  const existing = await voiceCloneGet(env, chatId, botId);
  if (existing) return false;
  const resolvedToken = token || (botId === "main" ? await resolveMainBotToken(env) : await botToken(env, botId));
  const bytes = await downloadTelegramFile(env, resolvedToken, audio.file_id);
  if (!bytes) return false;
  const mime = audio.mime_type || "audio/ogg";
  const lang = String(settings?.timezone || "").startsWith("Asia/Tehran") ? "fa" : "en";
  const result = await cloneVoiceSelfHosted(env, settings, bytes, mime, `voice_${chatId}`, lang);
  if (!result.ok) {
    await logConversion(env, { kind: "clone", status: "failed", chatId, botId, detail: result.error });
    await tg(env, "sendMessage", { chat_id: chatId, text: "کلون صدا ناموفق بود: " + result.error }, resolvedToken);
    return true;
  }
  await logConversion(env, { kind: "clone", status: "ok", chatId, botId, detail: lang });
  await voiceCloneSave(env, chatId, botId, result.cloneId, `voice_${chatId}`, lang);
  await tg(env, "sendMessage", { chat_id: chatId, text: "✅ صدای شما کلون شد. حالا با /voice می‌توانید با صدای خودتان صدا بسازید." }, resolvedToken);
  return true;
}

async function voiceCloneGet(env, chatId, botId) {
  const row = await env.DB.prepare("SELECT clone_id, name FROM voice_clones WHERE chat_id = ? AND bot_id = ?")
    .bind(String(chatId), String(botId || "main")).first();
  return row ? { cloneId: row.clone_id, name: row.name } : null;
}

async function voiceCloneSave(env, chatId, botId, cloneId, name, language) {
  await env.DB.prepare(
    "INSERT OR REPLACE INTO voice_clones(chat_id, bot_id, clone_id, name, language, created_at) VALUES (?,?,?,?,?,?)"
  ).bind(String(chatId), String(botId || "main"), cloneId, String(name || ""), String(language || "en"), Date.now()).run();
}

async function handleVideoToNote(env, { settings, chatId, message, from, botId, token }) {
  if (settings?.feature_video_note === "0") return false;
  const video = message.video;
  if (!video || !video.file_id) return false;
  const resolvedToken = token ? String(token).trim() : (botId === "main" ? await resolveMainBotToken(env) : await botToken(env, botId));
  if (!resolvedToken) return false;

  const bytes = await downloadTelegramFile(env, resolvedToken, video.file_id);
  if (!bytes) return false;

  // If a self-hosted converter is configured, use it to produce a real square note.
  if (selfHostedVideoAvailable(env, settings)) {
    const conv = await convertVideoSelfHosted(env, settings, bytes, video.mime_type || "video/mp4");
    if (!conv.ok) {
      await logConversion(env, { kind: "video", status: "failed", chatId, botId, detail: conv.error || "" });
      await tg(env, "sendMessage", { chat_id: chatId, text: "تبدیل ویدئو ناموفق بود: " + conv.error }, resolvedToken);
      return true;
    }
    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (message.message_id) form.append("reply_to_message_id", String(message.message_id));
    form.append("video_note", new Blob([conv.bytes], { type: conv.mime || "video/mp4" }), "video.mp4");
    try {
      const res = await fetch("https://api.telegram.org/bot" + resolvedToken + "/sendVideoNote", { method: "POST", body: form });
      const data = await res.json().catch(() => null);
      if (data && data.ok) {
        await logConversion(env, { kind: "video", status: "ok", chatId, botId, detail: "سرویس تبدیل" });
        return true;
      }
      await logConversion(env, { kind: "video", status: "failed", chatId, botId, detail: data?.description || "send failed" });
    } catch (e) {
      await logConversion(env, { kind: "video", status: "failed", chatId, botId, detail: String(e?.message || e) });
    }
    return false;
  }

  // Otherwise, only re-send videos that are already suitable (square, <=60s).
  const w = Number(video.width || 0);
  const h = Number(video.height || 0);
  const dur = Number(video.duration || 0);
  if (!(w > 0 && h > 0 && w === h)) {
    await logConversion(env, { kind: "video", status: "failed", chatId, botId, detail: "مربع نیست" });
    await tg(env, "sendMessage", { chat_id: chatId, text: "این ویدئو مربع نیست. برای تبدیل واقعی، یک سرویس self-hosted (video_convert_url) پیکربندی کنید." }, resolvedToken);
    return true;
  }
  if (dur > 0 && dur > 60) {
    await logConversion(env, { kind: "video", status: "failed", chatId, botId, detail: "بیش از ۶۰ ثانیه" });
    await tg(env, "sendMessage", { chat_id: chatId, text: "این ویدئو بیش از ۶۰ ثانیه است. برای تبدیل واقعی، یک سرویس self-hosted (video_convert_url) پیکربندی کنید." }, resolvedToken);
    return true;
  }

  const mime = video.mime_type || "video/mp4";
  const form = new FormData();
  form.append("chat_id", String(chatId));
  if (message.message_id) form.append("reply_to_message_id", String(message.message_id));
  form.append("video_note", new Blob([bytes], { type: mime }), "video.mp4");
  try {
    const res = await fetch("https://api.telegram.org/bot" + resolvedToken + "/sendVideoNote", { method: "POST", body: form });
    const data = await res.json().catch(() => null);
    if (data && data.ok) {
      await logConversion(env, { kind: "video", status: "ok", chatId, botId, detail: "ویدئوی مربع" });
      return true;
    }
    await logConversion(env, { kind: "video", status: "failed", chatId, botId, detail: data?.description || "send failed" });
  } catch (e) {
    await logConversion(env, { kind: "video", status: "failed", chatId, botId, detail: String(e?.message || e) });
  }
  return false;
}

async function markVoiceWait(env, chatId, botId) {
  await env.DB.prepare("INSERT OR REPLACE INTO voice_wait (chat_id, bot_id, expires_at) VALUES (?,?,?)")
    .bind(String(chatId), String(botId || "main"), Date.now() + VOICE_WAIT_MS)
    .run();
}

/* The wait is one-shot: reading it removes it. */
async function takeVoiceWait(env, chatId, botId) {
  const id = String(chatId);
  const bot = String(botId || "main");
  const row = await env.DB.prepare("SELECT expires_at FROM voice_wait WHERE chat_id = ? AND bot_id = ?")
    .bind(id, bot)
    .first();
  if (!row) return false;
  await env.DB.prepare("DELETE FROM voice_wait WHERE chat_id = ? AND bot_id = ?").bind(id, bot).run();
  return Number(row.expires_at) > Date.now();
}

/* The shared part of /voice and of the button: gate, speak, send. */
async function speakText(env, { settings, chatId, message, from, botId, token, textToSpeak }) {
  const say = (body) =>
    sendAndStore(env, chatId, body, "out", null, { botId, token, replyToMessageId: message?.message_id });
  if (!(await ttsAllowed(env, settings, { botId, chatId, businessUserId: from?.id || 0 }))) {
    await say("قابلیت تبدیل متن به صدا در این پنل فعال نیست.");
    return;
  }
  const tier = await voiceTierFor(env, settings, botId, chatId);
  const usage = await voiceUsageGet(env, chatId, botId);
  const clone = await voiceCloneGet(env, chatId, botId);
  const canOwn = Boolean(clone) && tier.limits.own > 0 && usage.own < tier.limits.own && selfHostedAvailable(env, settings);
  const canRobot = tier.limits.robot > 0 && usage.robot < tier.limits.robot;
  if (!canOwn && !canRobot) {
    await say("سهمیهٔ تولید صدا برای این پلن تمام شده است.");
    return;
  }
  let result;
  let voiceSource = "robot";
  if (canOwn) {
    result = await synthesizeSelfHosted(env, settings, textToSpeak, clone.cloneId, { speed: Number(settings.tts_speed || 0) / 100 + 1 });
    if (result.ok) {
      voiceSource = "own";
      await voiceUsageBump(env, chatId, botId, "own");
    } else if (canRobot) {
      result = await synthesizeSpeech(env, textToSpeak, settings.tts_voice || "", settings);
      if (result.ok) await voiceUsageBump(env, chatId, botId, "robot");
    }
  } else {
    result = await synthesizeSpeech(env, textToSpeak, settings.tts_voice || "", settings);
    if (result.ok) await voiceUsageBump(env, chatId, botId, "robot");
  }
  await logConversion(env, {
    kind: "tts",
    status: result.ok ? "ok" : "failed",
    chatId,
    botId,
    detail: result.ok ? (voiceSource === "own" ? "صدای کلون‌شده" : "صدای ربات") : (result.error || ""),
  });
  if (!result.ok) {
    // A Persian request has no English fallback, so it gets a message that says
    // why the voice is missing instead of a generic failure.
    const head = result.persian
      ? result.credit
        ? "صدای فارسی فعلاً کار نمی‌کند: مدل فارسی اعتبار ندارد. پس از شارژ اعتبار AI Gateway دوباره تلاش کنید."
        : "ساخت صدای فارسی ناموفق بود. دوباره تلاش کنید."
      : "ساخت صدا ناموفق بود. دوباره تلاش کنید.";
    const isAdmin = String(chatId) === String(settings.admin_chat_id || "");
    await say(isAdmin && result.error ? head + "\nعلت: " + String(result.error).slice(0, 300) : head);
    return;
  }
  const sent = await sendVoiceBytes(env, chatId, token, result.bytes, result.mime, {
    replyToMessageId: message?.message_id,
  });
  if (!sent.ok) {
    const isAdmin = String(chatId) === String(settings.admin_chat_id || "");
    const head = "ارسال صدا ناموفق بود.";
    await say(isAdmin && sent.description ? head + "\nعلت: " + String(sent.description).slice(0, 250) : head);
  }
}

async function handleVoiceCommand(env, { settings, chatId, message, from, text, botId, token }) {
  const command = String(text || "").trim().split(/\s+/)[0].split("@")[0].toLowerCase();
  if (command !== "/voice" && command !== "/tts") return false;
  const say = (body) =>
    sendAndStore(env, chatId, body, "out", null, { botId, token, replyToMessageId: message?.message_id });
  if (!(await ttsAllowed(env, settings, { botId, chatId, businessUserId: from?.id || 0 }))) {
    await say("قابلیت تبدیل متن به صدا در این پنل فعال نیست.");
    return true;
  }
  const textToSpeak = String(text || "").replace(/^\/(voice|tts)\s*/i, "").trim();
  if (!textToSpeak) {
    await sendAndStore(env, chatId, VOICE_PROMPT, "out", null, {
      botId,
      token,
      replyToMessageId: message?.message_id,
      replyMarkup: { inline_keyboard: [[VOICE_BUTTON]] },
    });
    return true;
  }
  await speakText(env, { settings, chatId, message, from, botId, token, textToSpeak });
  return true;
}

/* After the button is pressed, the next plain message of that chat becomes the
 * voice. The wait sits in the database, so it does not depend on any text. */
async function handleVoiceReply(env, { settings, chatId, message, from, text, botId, token }) {
  const body = String(text || "").trim();
  if (!body || body.startsWith("/")) return false;
  if (settings.feature_tts !== "1") return false;
  if (!(await takeVoiceWait(env, chatId, botId))) return false;
  await speakText(env, { settings, chatId, message, from, botId, token, textToSpeak: body });
  return true;
}

async function handlePanelCallback(env, query, ctx) {
  const data = String(query.data || "");
  if (!data.startsWith("panel:")) return false;
  const botId = ctx.botId || "main";
  const token = ctx.token || (await botToken(env, botId));
  const chatId = query.message?.chat?.id;
  if (!chatId) return true;
  const settings = await getSettingsForBot(env, botId);
  const adminId = Number(settings.admin_chat_id || 0);
  const isAdmin = adminId > 0 && Number(query.from?.id) === adminId;
  const answer = (text, alert = false) =>
    tg(env, "answerCallbackQuery", { callback_query_id: query.id, text, show_alert: alert }, token);
  if (!isAdmin) {
    await answer("این دکمه فقط برای مدیر است.", true);
    return true;
  }
  const action = data.slice("panel:".length);
  const commandMap = {
    stats: "/stats",
    on: "/on",
    off: "/off",
    away: "/away",
    back: "/back",
    id: "/id",
    inbox: "/inbox",
    sales: "/sales",
    features: "/panel",
  };
  const cmd = commandMap[action];
  if (!cmd) {
    await answer("نامعتبر", true);
    return true;
  }
  if (action === "features") {
    await tg(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text: botHelpText(settings, { chatId, voice: settings.feature_tts === "1", site: siteUrlFrom(settings) }),
        link_preview_options: { is_disabled: true },
      },
      token
    );
    await answer("");
    return true;
  }
  const fakeMessage = { chat: { id: chatId, type: "private" }, message_id: query.message?.message_id, from: query.from };
  await handleAdminMessage(env, settings, fakeMessage, cmd, ctx);
  await answer("");
  return true;
}

async function handleVoiceCallback(env, query, ctx) {
  if (String(query.data || "") !== "voice:ask") return false;
  const botId = ctx.botId || "main";
  const token = ctx.token || (await botToken(env, botId));
  await tg(env, "answerCallbackQuery", { callback_query_id: query.id }, token);
  const chatId = query.message?.chat?.id;
  if (!chatId) return true;
  const settings = await getSettingsForBot(env, botId);
  if (!(await ttsAllowed(env, settings, { botId, chatId, businessUserId: query.from?.id || 0 }))) {
    await sendAndStore(env, chatId, "قابلیت تبدیل متن به صدا در این پنل فعال نیست.", "out", null, { botId, token });
    return true;
  }
  await markVoiceWait(env, chatId, botId);
  await sendAndStore(env, chatId, VOICE_PROMPT, "out", null, {
    botId,
    token,
    replyMarkup: { inline_keyboard: [[VOICE_BUTTON]] },
  });
  return true;
}

/* The one gate every automated answer must pass. An account that never bought a
 * panel has no customer row, so it is locked too — connecting the bot to
 * Telegram Business / Chat Automation is not a way around the subscription. */
async function subscriptionGate(env, settings, { botId = "main", chatId = 0, businessUserId = 0, mainUserHint = undefined } = {}) {
  if (String(settings.subscription_enforcement || "1") !== "1") {
    return { ...unlockedState(), reason: "disabled" };
  }
  const adminId = String(settings.admin_chat_id || "").trim();
  const ids = [String(chatId || ""), String(businessUserId || "")].filter(Boolean);
  if (adminId && ids.includes(adminId)) return unlockedState();

  if (botId !== "main") {
    const tenant = await tenantOfBot(env, botId);
    if (!tenant) return unlockedState();
    return { ...subscriptionState(tenant), planTitle: planOf(tenant.plan).title };
  }

  // The caller may already have read this row for the same update; reuse it
  // instead of a second D1 round-trip (`null` means the row is known absent).
  const mainUser = mainUserHint !== undefined ? mainUserHint : await mainBotUserRow(env, chatId);
  if (mainUser) return { ...unlockedState(), reason: "main_bot_user" };

  const customer =
    (await customerForTelegramUser(env, businessUserId)) ||
    (await customerForTelegramUser(env, chatId));
  if (customer) return { ...subscriptionState(customer), planTitle: planOf(customer.plan).title };

  // A Business/Chat Automation session always belongs to a Telegram account,
  // so an account with no panel is locked out of automation even though the
  // public sales bot still answers it in a plain private chat.
  if (Number(businessUserId || 0) > 0) {
    return { locked: true, reason: "no_plan", endsAt: 0, daysLeft: null, customer: null };
  }
  if (String(settings.subscription_required || "0") === "1") {
    const endsAt = Number(settings.owner_subscription_expires || 0);
    if (!endsAt || endsAt <= Date.now()) {
      return { locked: true, reason: "expired", endsAt, daysLeft: 0, customer: null };
    }
    return { ...unlockedState(), endsAt, daysLeft: Math.ceil((endsAt - Date.now()) / 86400_000) };
  }
  return unlockedState();
}

function lockedText(settings, reason) {
  const support = String(settings.billing_support || "").trim();
  const body =
    reason === "suspended"
      ? "⛔️ حساب شما غیرفعال است و منشی خودکار پاسخ نمی‌دهد."
      : reason === "no_plan"
        ? "⛔️ برای استفاده از منشی باید اشتراک فعال داشته باشید.\nاز منوی /start اشتراک بگیرید تا ربات برای شما فعال شود."
        : "⛔️ اشتراک شما به پایان رسید و منشی خودکار متوقف شد.\nبا تمدید اشتراک، ربات بلافاصله دوباره فعال می‌شود.";
  return support ? `${body}\n\nپشتیبانی: ${support}` : body;
}

async function notifyLocked(env, settings, gate, { chatId, botId = "main", token = null, businessConnectionId = null, message = null } = {}) {
  await logAudit(env, "subscription.blocked", `${gate.reason} · bot=${botId} · chat=${chatId}`, "telegram");
  const bucket = Math.floor(Date.now() / (12 * 3600_000));
  if (gate.customer && (await onceNotice(env, gate.customer.id, "stopped", `${gate.reason}-${bucket}`))) {
    await notifyCustomer(env, gate.customer, lockedText(settings, gate.reason));
  }
  if (String(settings.subscription_notice || "1") !== "1") return;
  if (!(await onceNotice(env, 0, `locked-${gate.reason}-${botId}`, `${chatId}|${bucket}`))) return;
  await sendAndStore(env, chatId, lockedText(settings, gate.reason), "out", null, {
    businessConnectionId,
    botId,
    token,
    replyToMessageId: message?.message_id || null,
  });
}

/* Flip plans to expired the moment they end, and back to active after a
 * renewal, so the panel, the portal and the gate all agree. */
async function enforceSubscriptionStatuses(env) {
  const now = Date.now();
  // Materialise the one-month free cap so the panel, the portal and the gate
  // all show the same end date instead of «بدون انقضا».
  await env.DB.prepare(
    `UPDATE customers SET expires_at = created_at + ?
      WHERE expires_at = 0 AND created_at > 0 AND COALESCE(price, 0) <= 0 AND created_at + ? <= ?`
  )
    .bind(FREE_PLAN_DAYS * 86400_000, FREE_PLAN_DAYS * 86400_000, now)
    .run();
  // A free row that somehow carries a longer end date is cut back to one month.
  await env.DB.prepare(
    `UPDATE customers SET expires_at = created_at + ?
      WHERE COALESCE(price, 0) <= 0 AND created_at > 0 AND expires_at > created_at + ?`
  )
    .bind(FREE_PLAN_DAYS * 86400_000, FREE_PLAN_DAYS * 86400_000)
    .run();
  const { results: ended } = await env.DB.prepare(
    "SELECT * FROM customers WHERE status = 'active' AND expires_at > 0 AND expires_at <= ?"
  )
    .bind(now)
    .all();
  for (const customer of ended || []) {
    await env.DB.prepare("UPDATE customers SET status = 'expired' WHERE id = ?").bind(customer.id).run();
    await logAudit(env, "subscription.expired", `#${customer.id} ${customer.username}`, "billing");
    const stamp = new Date(Number(customer.expires_at)).toISOString().slice(0, 10);
    if (await onceNotice(env, customer.id, "expired", stamp)) {
      await notifyCustomer(env, customer, lockedText({}, "expired"));
    }
  }
  const { results: revived } = await env.DB.prepare(
    "SELECT id, username FROM customers WHERE status = 'expired' AND expires_at > ?"
  )
    .bind(now)
    .all();
  for (const row of revived || []) {
    await env.DB.prepare("UPDATE customers SET status = 'active' WHERE id = ?").bind(row.id).run();
  }
  return { expired: (ended || []).length, revived: (revived || []).length };
}

/* Repeat protection: the same automatic answer is not sent again to the same
 * contact inside the cooldown window, while a different answer still goes out. */
async function isDuplicateReply(env, chatId, botId, body, settings, now = Date.now()) {
  const seconds = Math.max(0, Math.min(3600, Number(settings.reply_cooldown_sec || 0)));
  if (!seconds) return false;
  const row = await env.DB.prepare(
    "SELECT text, created_at FROM messages WHERE chat_id = ? AND bot_id = ? AND direction = 'auto' ORDER BY id DESC LIMIT 1"
  )
    .bind(chatId, botId)
    .first();
  return Boolean(row && now - Number(row.created_at) < seconds * 1000 && String(row.text) === String(body));
}

function dayStamp(ms = Date.now(), timeZone = "Asia/Tehran") {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone || "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function holidayToday(settings, now = Date.now()) {
  if (String(settings.feature_holidays || "0") !== "1") return false;
  const dates = String(settings.holiday_dates || "")
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (!dates.length) return false;
  return dates.includes(dayStamp(now, settings.timezone || "Asia/Tehran"));
}

function inQuietHours(settings, now = Date.now()) {
  if (String(settings.notify_quiet_hours || "0") !== "1") return false;
  const { minutes } = localTimeParts(settings.timezone || "Asia/Tehran", now);
  const from = clockToMinutes(settings.quiet_from || "23:00");
  const to = clockToMinutes(settings.quiet_to || "08:00");
  if (from === to) return false;
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

function parseTagRules(raw) {
  return String(raw || "")
    .split(/\r?\n/)
    .map((line) => {
      const [keyword, tag] = line.split("|");
      return { keyword: String(keyword || "").trim(), tag: String(tag || "").trim().slice(0, 32) };
    })
    .filter((item) => item.keyword && item.tag);
}

async function autoTagContact(env, settings, { chatId, botId, text, contact = null }) {
  if (String(settings.feature_auto_tag || "1") !== "1") return "";
  const rules = parseTagRules(settings.auto_tag_rules);
  if (!rules.length) return "";
  // The caller just upserted the contact row, so its fresh tags are already
  // in hand; only fall back to a SELECT when they are not.
  const row =
    contact && typeof contact.tags === "string"
      ? contact
      : await env.DB.prepare("SELECT tags FROM contacts WHERE chat_id = ? AND bot_id = ?")
          .bind(chatId, botId)
          .first();
  if (!row) return "";
  const tags = String(row.tags || "")
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  const lower = String(text || "").toLowerCase();
  let added = "";
  for (const rule of rules) {
    if (!lower.includes(rule.keyword.toLowerCase())) continue;
    if (tags.includes(rule.tag)) continue;
    tags.push(rule.tag);
    added = rule.tag;
  }
  if (!added) return "";
  await env.DB.prepare("UPDATE contacts SET tags = ? WHERE chat_id = ? AND bot_id = ?")
    .bind(tags.slice(0, 20).join(","), chatId, botId)
    .run();
  return added;
}

function phoneIn(text) {
  const match = String(text || "").match(/(?:\+98|0098|0)?9\d{9}/);
  if (!match) return "";
  const digits = match[0].replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) return digits;
  if (digits.length === 10) return `0${digits}`;
  if (digits.length === 12 && digits.startsWith("98")) return `0${digits.slice(2)}`;
  if (digits.length === 14 && digits.startsWith("0098")) return `0${digits.slice(4)}`;
  return "";
}

async function captureLead(env, settings, { from, text, botId }) {
  if (String(settings.feature_lead_capture || "1") !== "1") return false;
  const phone = phoneIn(text);
  if (!phone) return false;
  const existing = await env.DB.prepare("SELECT id FROM leads WHERE contact = ? AND created_at >= ?")
    .bind(phone, Date.now() - 30 * 86400_000)
    .first();
  if (existing) return false;
  const name = [from?.first_name, from?.last_name].filter(Boolean).join(" ").slice(0, 80) || "مخاطب تلگرام";
  await env.DB.prepare(
    "INSERT INTO leads(name, contact, message, source, status, note, ip, created_at, updated_at) VALUES (?, ?, ?, ?, 'new', '', '', ?, ?)"
  )
    .bind(name, phone, String(text || "").slice(0, 500), botId === "main" ? "bot" : `bot:${botId}`, Date.now(), Date.now())
    .run();
  return true;
}

async function escalateUrgent(env, settings, { chatId, from, text, botId, skipTag = false }) {
  if (String(settings.feature_urgent || "1") !== "1") return false;
  const keywords = String(settings.urgent_keywords || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (!keywords.length) return false;
  const lower = String(text || "").toLowerCase();
  const hit = keywords.find((keyword) => lower.includes(keyword.toLowerCase()));
  if (!hit) return false;
  const adminId = String(settings.admin_chat_id || "").trim();
  if (!adminId) return false;
  const who = [from?.first_name, from?.last_name].filter(Boolean).join(" ") || "کاربر";
  await tg(env, "sendMessage", {
    chat_id: /^-?\d+$/.test(adminId) ? Number(adminId) : adminId,
    text: `🚨 پیام فوری (${hit})\n\n👤 ${who}${from?.username ? ` (@${from.username})` : ""}\n🆔 ${chatId}\n\n${String(text).slice(0, 800)}`,
    link_preview_options: { is_disabled: true },
  });
  if (!skipTag) await autoTagContact(env, settings, { chatId, botId, text: hit });
  return true;
}

// Who the secretary answers: never a blocked contact, and in "approved" mode
// only contacts the owner allowed. Everyone else is still stored and readable
// in the panel, but the bot stays silent.
function repliesAllowed(settings, contact) {
  if (!contact) return false;
  if (Number(contact.blocked) === 1) return false;
  if (String(settings?.reply_scope || "all") === "approved" && Number(contact.approved) !== 1) return false;
  return true;
}

async function engageContact(env, settings, { chatId, from, text, botId, contact }) {
  if (!contact) return;
  // Independent follow-ups (tag, lead, escalation) run together; the tag pass
  // happens here once, so escalation must not redo it.
  await Promise.all([
    autoTagContact(env, settings, { chatId, botId, text, contact }),
    captureLead(env, settings, { from, text, botId }),
    escalateUrgent(env, settings, { chatId, from, text, botId, skipTag: true }),
  ]);
}

/* ---- chats the bot sits in, and the cleanup of stale ones ---------- */

const CHAT_SCOPES = {
  groups: ["group", "supergroup"],
  channels: ["channel"],
  both: ["group", "supergroup", "channel"],
};

async function trackBotChat(env, botId, chat) {
  const chatId = String(chat?.id ?? "").trim();
  if (!/^-?\d{3,20}$/.test(chatId)) return null;
  const type = String(chat.type || "group");
  if (type === "private") return null;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO bot_chats(bot_id, chat_id, title, type, username, status, auto_leave, last_activity_at, added_at)
     VALUES (?, ?, ?, ?, ?, 'active', 1, ?, ?)
     ON CONFLICT(bot_id, chat_id) DO UPDATE SET
       title = excluded.title,
       type = excluded.type,
       username = excluded.username,
       status = CASE WHEN bot_chats.status = 'left' THEN 'active' ELSE bot_chats.status END,
       last_activity_at = excluded.last_activity_at`
  )
    .bind(botId, chatId, String(chat.title || chat.username || "").slice(0, 120), type, String(chat.username || ""), now, now)
    .run();
  return chatId;
}

async function handleMyChatMember(env, update, botId = "main") {
  const chat = update?.chat;
  const status = String(update?.new_chat_member?.status || "");
  if (!chat || !status) return;
  if (["member", "administrator", "creator", "restricted"].includes(status)) {
    await trackBotChat(env, botId, chat);
    return;
  }
  if (["left", "kicked"].includes(status)) {
    await env.DB.prepare("UPDATE bot_chats SET status = 'left', left_at = ? WHERE bot_id = ? AND chat_id = ?")
      .bind(Date.now(), botId, String(chat.id))
      .run();
  }
}

async function chatCleanupCandidates(env, { botId = "main", days = 30, scope = "both" } = {}) {
  const types = CHAT_SCOPES[scope] || CHAT_SCOPES.both;
  const windowDays = Math.max(1, Math.min(365, Number(days) || 30));
  const cutoff = Date.now() - windowDays * 86400_000;
  const { results } = await env.DB.prepare(
    `SELECT * FROM bot_chats WHERE bot_id = ? AND status = 'active' AND auto_leave = 1
       AND type IN (${types.map(() => "?").join(",")}) AND last_activity_at < ?
     ORDER BY last_activity_at ASC LIMIT 100`
  )
    .bind(botId, ...types, cutoff)
    .all();
  return results || [];
}

async function leaveBotChat(env, row) {
  const token = row.bot_id === "main" ? await resolveMainBotToken(env) : await botToken(env, row.bot_id);
  if (!token) return { ok: false, error: "توکن ربات در دسترس نیست." };
  const chatId = /^-?\d+$/.test(String(row.chat_id)) ? Number(row.chat_id) : row.chat_id;
  const result = await tg(env, "leaveChat", { chat_id: chatId }, token);
  if (result.ok || result.simulated) {
    await env.DB.prepare("UPDATE bot_chats SET status = 'left', left_at = ? WHERE id = ?")
      .bind(Date.now(), row.id)
      .run();
    return { ok: true };
  }
  return { ok: false, error: String(result.description || "leaveChat ناموفق بود.") };
}

function chatRowView(row) {
  return {
    id: Number(row.id),
    chatId: row.chat_id,
    title: row.title || "",
    type: row.type,
    username: row.username || "",
    status: row.status,
    autoLeave: Number(row.auto_leave) === 1,
    lastActivityAt: Number(row.last_activity_at || 0),
    leftAt: Number(row.left_at || 0),
    daysIdle: Math.floor((Date.now() - Number(row.last_activity_at || 0)) / 86400_000),
  };
}

async function runChatCleanup(env, { botId = "main", days, scope, mode = "preview", ids = null } = {}) {
  const candidates = await chatCleanupCandidates(env, { botId, days, scope });
  const wanted = Array.isArray(ids) && ids.length ? ids.map(String) : null;
  const list = wanted ? candidates.filter((row) => wanted.includes(String(row.chat_id))) : candidates;
  const preview = list.map(chatRowView);
  if (mode !== "run") return { botId, mode: "preview", candidates: preview, left: [] };
  const left = [];
  const errors = [];
  for (const row of list) {
    const result = await leaveBotChat(env, row);
    if (result.ok) left.push(row.chat_id);
    else errors.push({ chatId: row.chat_id, error: result.error });
  }
  await saveSettings(env, { cleanup_last_run: String(Date.now()) });
  await logAudit(env, "chats.cleanup", `${botId} · ${left.length}/${list.length}`, "panel");
  return { botId, mode: "run", candidates: preview, left, errors };
}

async function runChatCleanupJobs(env) {
  const settings = await getSettings(env);
  if (String(settings.cleanup_enabled || "0") !== "1" || settings.cleanup_mode !== "auto") return;
  const now = Date.now();
  if (now - Number(settings.cleanup_last_run || 0) < 86400_000) return;
  await saveSettings(env, { cleanup_last_run: String(now) });
  const { results } = await env.DB.prepare("SELECT DISTINCT bot_id FROM bot_chats").all();
  for (const row of results || []) {
    const result = await runChatCleanup(env, {
      botId: row.bot_id,
      days: Number(settings.cleanup_days || 30),
      scope: settings.cleanup_scope || "both",
      mode: "run",
    });
    const owner = await tenantOfBot(env, row.bot_id);
    if (owner && result.left.length) {
      await notifyCustomer(env, owner, `🧹 ${result.left.length} گروه/کانال بی‌استفاده پاک‌سازی شد.`);
    }
  }
}

/* ---- follow-ups, digests and the feature job loop ------------------ */

async function runFollowupJobs(env) {
  const settings = await getSettings(env);
  if (String(settings.feature_followup || "0") !== "1") return;
  const hours = Math.max(1, Math.min(168, Number(settings.followup_hours || 24)));
  const text = String(settings.followup_text || "").trim();
  if (!text) return;
  const now = Date.now();
  const cutoff = now - hours * 3600_000;
  const { results } = await env.DB.prepare(
    `SELECT c.chat_id, c.bot_id, c.last_seen FROM contacts c
       JOIN bots b ON b.id = c.bot_id
       JOIN customers cu ON cu.id = b.customer_id
     WHERE c.unread > 0 AND c.blocked = 0
       AND c.last_seen < ? AND c.last_seen > ?
       AND c.last_followup_at < c.last_seen
       AND cu.status = 'active' AND cu.expires_at > ?
     ORDER BY c.last_seen ASC LIMIT 20`
  )
    .bind(cutoff, now - 30 * 86400_000, now)
    .all();
  for (const row of results || []) {
    const token = await botToken(env, row.bot_id);
    if (!token) continue;
    const sent = await sendAndStore(env, row.chat_id, text, "auto", null, { botId: row.bot_id, token });
    if (!sent.ok) continue;
    await env.DB.prepare("UPDATE contacts SET last_followup_at = ? WHERE chat_id = ? AND bot_id = ?")
      .bind(now, row.chat_id, row.bot_id)
      .run();
  }
}

async function sendDailyDigests(env) {
  const settings = await getSettings(env);
  if (String(settings.feature_digest || "0") !== "1") return;
  const now = Date.now();
  if (now - Number(settings.digest_last_run || 0) < 7200_000) return;
  const { minutes } = localTimeParts(settings.timezone || "Asia/Tehran", now);
  const hour = Math.max(0, Math.min(23, Number(settings.digest_hour || 21)));
  if (minutes < hour * 60) return;
  await saveSettings(env, { digest_last_run: String(now) });
  const stamp = dayStamp(now, settings.timezone || "Asia/Tehran");
  const { results } = await env.DB.prepare(
    "SELECT * FROM customers WHERE status = 'active' AND notify_telegram = 1 AND telegram_chat_id != ''"
  ).all();
  for (const customer of results || []) {
    if (!(await onceNotice(env, customer.id, "digest", stamp))) continue;
    const value = await valueStatsFor(env, customer.id, 1);
    await notifyCustomer(
      env,
      customer,
      `📋 خلاصهٔ امروز\n${value.incoming} پیام دریافتی\n${value.autoReplies} پاسخ خودکار\n${value.conversations} گفتگوی فعال\nحدود ${value.minutesSaved} دقیقه صرفه‌جویی.`
    );
  }
}

async function runFeatureJobs(env) {
  const settings = await getSettings(env);
  if (Date.now() - Number(settings.feature_checked_at || 0) >= 15 * 60_000) {
    await saveSettings(env, { feature_checked_at: String(Date.now()) });
    await enforceSubscriptionStatuses(env);
    await runFollowupJobs(env);
  }
  // Old audit and dedupe rows are never read again; trimming them keeps the
  // panel lists and backups small. Runs once a day.
  if (Date.now() - Number(settings.prune_checked_at || 0) >= 24 * 60 * 60_000) {
    await saveSettings(env, { prune_checked_at: String(Date.now()) }, { reread: false });
    const day = 24 * 60 * 60_000;
    await env.DB.prepare("DELETE FROM audit WHERE created_at < ?")
      .bind(Date.now() - 60 * day)
      .run();
    await env.DB.prepare("DELETE FROM processed_updates WHERE created_at < ?")
      .bind(Date.now() - 7 * day)
      .run();
  }
  await sendDailyDigests(env);
  await runChatCleanupJobs(env);
}

/* ---- admin API helpers -------------------------------------------- */

async function adminChats(env, botId = "main", url = null) {
  const settings = await getSettings(env);
  const scope = ["groups", "channels", "both"].includes(botId) ? "main" : botId;
  const q = String(url?.searchParams?.get("q") || "").trim().slice(0, 60);
  const requested = Number(url?.searchParams?.get("limit") || 0);
  const limit =
    Number.isFinite(requested) && requested > 0 ? Math.min(100, Math.max(10, requested)) : 300;
  const offset = Math.max(0, Number(url?.searchParams?.get("offset") || 0) || 0);
  const where = ["bot_id = ?"];
  const binds = [scope];
  if (q) {
    where.push("(title LIKE ? OR CAST(chat_id AS TEXT) LIKE ?)");
    binds.push(`%${q}%`, `%${q}%`);
  }
  const { results } = await env.DB.prepare(
    `SELECT * FROM bot_chats WHERE ${where.join(" AND ")} ORDER BY status ASC, last_activity_at ASC LIMIT ? OFFSET ?`
  )
    .bind(...binds, limit, offset)
    .all();
  const days = Number(settings.cleanup_days || 30);
  const types = CHAT_SCOPES[settings.cleanup_scope || "both"] || CHAT_SCOPES.both;
  const cutoff = Date.now() - days * 86400_000;
  return {
    botId: scope,
    days,
    scope: settings.cleanup_scope || "both",
    mode: settings.cleanup_mode || "preview",
    enabled: settings.cleanup_enabled === "1",
    lastRun: Number(settings.cleanup_last_run || 0),
    chats: (results || []).map((row) => ({
      ...chatRowView(row),
      stale: row.status === "active" && Number(row.auto_leave) === 1 && types.includes(row.type) && Number(row.last_activity_at) < cutoff,
    })),
    hasMore: (results || []).length === limit,
    nextOffset: offset + (results || []).length,
  };
}

async function adminChatCleanup(request, env) {
  const body = (await readJson(request)) || {};
  const settings = await getSettings(env);
  const botId = String(body.botId || "main").trim() || "main";
  const result = await runChatCleanup(env, {
    botId,
    days: Number(body.days || settings.cleanup_days || 30),
    scope: String(body.scope || settings.cleanup_scope || "both"),
    mode: body.mode === "run" ? "run" : "preview",
    ids: Array.isArray(body.ids) ? body.ids : null,
  });
  return { ok: true, ...result, ...(await adminChats(env, botId)) };
}

async function adminChatAction(request, env, chatId, action) {
  const row = await env.DB.prepare("SELECT * FROM bot_chats WHERE chat_id = ? ORDER BY id DESC LIMIT 1")
    .bind(String(chatId))
    .first();
  if (!row) throw new ApiError(404, "چت پیدا نشد.");
  if (action === "keep") {
    const next = row.status === "kept" ? "active" : "kept";
    await env.DB.prepare("UPDATE bot_chats SET status = ?, auto_leave = ? WHERE id = ?")
      .bind(next, next === "kept" ? 0 : 1, row.id)
      .run();
    await logAudit(env, "chats.keep", `${row.chat_id} · ${next}`, clientIp(request));
    return { ok: true, status: next, ...(await adminChats(env, row.bot_id)) };
  }
  if (action === "leave") {
    const result = await leaveBotChat(env, row);
    if (!result.ok) throw new ApiError(409, result.error);
    await logAudit(env, "chats.leave", row.chat_id, clientIp(request));
    return { ok: true, ...(await adminChats(env, row.bot_id)) };
  }
  if (action === "delete") {
    await env.DB.prepare("DELETE FROM bot_chats WHERE id = ?").bind(row.id).run();
    await logAudit(env, "chats.delete", row.chat_id, clientIp(request));
    return { ok: true, ...(await adminChats(env, row.bot_id)) };
  }
  throw new ApiError(400, "عملیات نامعتبر است.");
}

async function adminSubscriptions(env) {
  const settings = await getSettings(env);
  const { results } = await env.DB.prepare("SELECT * FROM customers ORDER BY expires_at ASC LIMIT 500").all();
  const { results: bots } = await env.DB.prepare("SELECT customer_id FROM bots").all();
  const counts = new Map();
  for (const bot of bots || []) {
    const key = Number(bot.customer_id || 0);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return {
    enforcement: settings.subscription_enforcement === "1",
    customers: (results || []).map((row) => {
      const state = subscriptionState(row);
      return {
        id: Number(row.id),
        username: row.username,
        name: row.name || "",
        plan: row.plan,
        status: row.status,
        expiresAt: effectiveEndsAt(row),
        daysLeft: state.daysLeft,
        locked: state.locked,
        reason: state.reason,
        bots: counts.get(Number(row.id)) || 0,
        telegram: row.telegram_chat_id || "",
      };
    }),
  };
}

async function adminSubscriptionAction(request, env, id) {
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?").bind(id).first();
  if (!customer) throw new ApiError(404, "مشتری پیدا نشد.");
  let body = {};
  try {
    body = (await readJson(request)) || {};
  } catch {
    body = {};
  }
  const action = String(body.action || "").trim();
  const months = Math.max(1, Math.min(24, Number(body.months || 1) || 1));
  if (action === "renew" || action === "activate") {
    // A panel renewal for a priced plan counts as paid, so the free one-month
    // cap does not cut the new end date back.
    const settings = await getSettings(env);
    const expires = await renewCustomer(env, customer, months, {
      monthly: planPriceOf(customer.plan, settings),
    });
    await notifyCustomer(
      env,
      customer,
      `✅ اشتراک شما تمدید شد و ربات دوباره فعال است.\nاعتبار تا ${new Date(expires).toISOString().slice(0, 10)}`
    );
    await logAudit(env, "subscription.renew", `#${customer.id} · ${months} ماه`, clientIp(request));
    return { ok: true, expiresAt: expires, ...(await adminSubscriptions(env)) };
  }
  if (action === "stop") {
    await env.DB.prepare("UPDATE customers SET status = 'expired', expires_at = ? WHERE id = ?")
      .bind(Date.now(), customer.id)
      .run();
    await notifyCustomer(env, customer, lockedText({}, "expired"));
    await logAudit(env, "subscription.stop", `#${customer.id} ${customer.username}`, clientIp(request));
    return { ok: true, ...(await adminSubscriptions(env)) };
  }
  throw new ApiError(400, "عملیات نامعتبر است (renew | activate | stop).");
}

/* Validation for the newer settings keys; called from sanitizeSettings. */
function applyFeatureSettings(input, out) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const key of ["followup_text", "auto_tag_rules", "urgent_keywords", "delete_keywords", "holiday_dates"]) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string") throw new ApiError(400, `مقدار ${key} باید متن باشد.`);
    out[key] = input[key].slice(0, 1200);
  }
  for (const id of Object.keys(CUSTOMER_PLANS)) {
    const priceKey = `plan_price_${id}`;
    if (input[priceKey] !== undefined) {
      const raw = String(input[priceKey] ?? "").trim();
      if (!raw) {
        out[priceKey] = "";
      } else {
        const price = Number(raw);
        if (!Number.isFinite(price)) throw new ApiError(400, `مقدار ${priceKey} نامعتبر است.`);
        out[priceKey] = String(Math.max(0, Math.min(1_000_000_000, Math.round(price))));
      }
    }
    const discountKey = `plan_discount_${id}`;
    if (input[discountKey] !== undefined) {
      const discount = Number(input[discountKey] || 0);
      if (!Number.isFinite(discount)) throw new ApiError(400, `مقدار ${discountKey} نامعتبر است.`);
      out[discountKey] = String(Math.max(0, Math.min(100, Math.round(discount))));
    }
  }
  const numbers = {
    reply_cooldown_sec: [0, 3600],
    followup_hours: [1, 168],
    digest_hour: [0, 23],
    cleanup_days: [1, 365],
  };
  for (const [key, range] of Object.entries(numbers)) {
    if (input[key] === undefined) continue;
    const value = Number(input[key]);
    if (!Number.isFinite(value)) throw new ApiError(400, `مقدار ${key} نامعتبر است.`);
    out[key] = String(Math.min(range[1], Math.max(range[0], Math.round(value))));
  }
  if (input.cleanup_mode !== undefined) {
    out.cleanup_mode = ["off", "preview", "auto"].includes(input.cleanup_mode) ? input.cleanup_mode : "preview";
  }
  if (input.cleanup_scope !== undefined) {
    out.cleanup_scope = ["groups", "channels", "both"].includes(input.cleanup_scope)
      ? input.cleanup_scope
      : "both";
  }
  if (input.quiet_from !== undefined) out.quiet_from = validClock(input.quiet_from);
  if (input.quiet_to !== undefined) out.quiet_to = validClock(input.quiet_to);
  for (const key of [
    "subscription_enforcement",
    "subscription_notice",
    "cleanup_enabled",
    "feature_cooldown",
    "feature_auto_tag",
    "feature_lead_capture",
    "feature_urgent",
    "feature_keyword_delete",
    "feature_deleted_notify",
       "feature_first_chat_ad",
    "feature_followup",
    "feature_holidays",
    "notify_quiet_hours",
    "feature_digest",
    "media_reply_work_hours_only",
    "feature_edited_notify",
  ]) {
    if (input[key] === undefined) continue;
    out[key] = input[key] === "1" || input[key] === 1 || input[key] === true ? "1" : "0";
  }
  return out;
}

async function runBillingJobs(env) {
  const settings = await getSettings(env);
  const now = Date.now();
  if (now - Number(settings.billing_checked_at || 0) < 3600_000) return;
  await saveSettings(env, { billing_checked_at: String(now) });
  const { results: customers } = await env.DB.prepare(
    "SELECT * FROM customers WHERE status = 'active' AND expires_at > 0 AND expires_at < ?"
  )
    .bind(now + 8 * 86400_000)
    .all();
  for (const customer of customers || []) {
    const daysLeft = Math.ceil((Number(customer.expires_at) - now) / 86400_000);
    if (![7, 3, 1, 0].includes(daysLeft)) continue;
    if (!Number(customer.notify_telegram || 0) || !customer.telegram_chat_id) continue;
    const stamp = new Date(Number(customer.expires_at)).toISOString().slice(0, 10);
    if (!(await onceNotice(env, customer.id, "expiry", `${stamp}|${daysLeft}`))) continue;
    const text =
      daysLeft > 0
        ? `⏳ ${daysLeft} روز تا پایان اشتراک شما باقی مانده است.\nبرای جلوگیری از قطع پاسخ خودکار، از پنل تمدید کنید.`
        : "⛔ اشتراک شما به پایان رسید و پاسخ خودکار ربات متوقف شد.\nاز پنل، اشتراک را تمدید کنید تا ربات دوباره فعال شود.";
    await notifyCustomer(env, customer, text);
  }
  const { results: active } = await env.DB.prepare(
    "SELECT * FROM customers WHERE status = 'active' AND notify_telegram = 1 AND telegram_chat_id != ''"
  ).all();
  for (const customer of active || []) {
    const plan = planOf(customer.plan);
    const limit = Number(customer.message_limit || 0) || plan.messageLimit || 0;
    if (!limit) continue;
    const used = await usageForCustomer(env, customer.id);
    if (used >= limit && (await onceNotice(env, customer.id, "usage", `${monthKey()}|full`))) {
      await notifyCustomer(
        env,
        customer,
        `⚠️ سقف پاسخ خودکار این ماه (${limit}) پر شد. پاسخ دستی از پنل همچنان کار می‌کند؛ برای افزایش سقف با پشتیبانی تماس بگیرید.`
      );
    } else if (used >= Math.floor(limit * 0.8) && (await onceNotice(env, customer.id, "usage", `${monthKey()}|80`))) {
      await notifyCustomer(
        env,
        customer,
        `📊 ${used} از ${limit} پاسخ خودکار این ماه استفاده شده است.`
      );
    }
    const stamp = dayKey(now);
    if (new Date(now).getUTCDay() === 6 && (await onceNotice(env, customer.id, "weekly", stamp))) {
      const value = await valueStatsFor(env, customer.id, 7);
      if (value.autoReplies > 0) {
        await notifyCustomer(
          env,
          customer,
          `📈 گزارش هفتهٔ گذشته\n${value.autoReplies} پاسخ خودکار\n${value.incoming} پیام دریافتی\n${value.conversations} گفتگوی فعال\nحدود ${value.minutesSaved} دقیقه صرفه‌جویی در پاسخ‌دهی.`
        );
      }
    }
  }
  const { results: bots } = await env.DB.prepare(
    `SELECT b.*, c.name, c.telegram_chat_id, c.notify_telegram FROM bots b
     JOIN customers c ON c.id = b.customer_id
     WHERE c.status = 'active' AND c.notify_telegram = 1 AND c.telegram_chat_id != ''`
  ).all();
  for (const bot of bots || []) {
    const token = await openToken(env, bot.token_enc);
    if (!token) continue;
    const health = await webhookHealth(env, token, bot.hook_secret);
    if (!health.tokenInvalid && health.configured && !health.stale) continue;
    const bucket = Math.floor(now / (12 * 3600_000));
    if (!(await onceNotice(env, bot.customer_id, "bot-issue", `${bot.id}|${bucket}`))) continue;
    await notifyCustomer(
      env,
      { id: bot.customer_id, telegram_chat_id: bot.telegram_chat_id, notify_telegram: 1 },
      `🔌 اتصال ربات @${bot.username || bot.id} به تلگرام مشکل دارد.\nاز پنل، «ربات‌های من» را باز کنید و «اتصال دوباره» را بزنید.`
    );
  }
}

async function portalOverview(env, session, origin = "") {
  const customer = session.customer;
  const settings = await getSettingsCached(env);
  const bots = await customerBotHealth(env, customer.id, origin);
  const scope = "(SELECT id FROM bots WHERE customer_id = ?)";
  const conns = "(SELECT id FROM business_connections WHERE customer_id = ?)";
  const now = Date.now();
  const start = new Date(now - 6 * 86400_000);
  start.setUTCHours(0, 0, 0, 0);
  const results = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS c FROM contacts WHERE bot_id IN ${scope} OR business_connection_id IN ${conns}`).bind(customer.id, customer.id),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM contacts WHERE (bot_id IN ${scope} OR business_connection_id IN ${conns}) AND unread > 0`).bind(customer.id, customer.id),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM messages WHERE bot_id IN ${scope} OR business_connection_id IN ${conns}`).bind(customer.id, customer.id),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM messages WHERE (bot_id IN ${scope} OR business_connection_id IN ${conns}) AND direction = 'in' AND created_at >= ?`)
      .bind(customer.id, customer.id, now - 86400_000),
    env.DB.prepare(
      `SELECT m.id, m.text, m.direction, m.created_at, m.chat_id, c.first_name, c.username
       FROM messages m LEFT JOIN contacts c ON c.chat_id = m.chat_id AND c.bot_id = m.bot_id
       WHERE m.bot_id IN ${scope} OR m.business_connection_id IN ${conns} ORDER BY m.id DESC LIMIT 8`
    ).bind(customer.id, customer.id),
    env.DB.prepare(
      `SELECT date(created_at / 1000, 'unixepoch') AS d, COUNT(*) AS c
       FROM messages WHERE (bot_id IN ${scope} OR business_connection_id IN ${conns})
         AND direction = 'in' AND created_at >= ? GROUP BY d`
    ).bind(customer.id, customer.id, start.getTime()),
    env.DB.prepare(
      `SELECT id, name, hits FROM rules WHERE bot_id IN ${scope} ORDER BY hits DESC, id ASC LIMIT 5`
    ).bind(customer.id),
  ]);
  const dayKeys = [];
  for (let i = 6; i >= 0; i -= 1) dayKeys.push(new Date(now - i * 86400_000).toISOString().slice(0, 10));
  const seriesMap = new Map((results[5]?.results || []).map((row) => [row.d, Number(row.c)]));
  const value = await valueStatsFor(env, customer.id);
  const used = await usageForCustomer(env, customer.id);
  const limit = Number(customer.message_limit || 0) || planOf(customer.plan).messageLimit || 0;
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
    usage: { used, limit, remaining: Math.max(0, limit - used), period: monthKey() },
    value,
    recent: results[4]?.results || [],
    bots,
    chart: dayKeys.map((date) => ({ date, count: seriesMap.get(date) || 0 })),
    topRules: (results[6]?.results || []).map((row) => ({ id: row.id, name: row.name, hits: Number(row.hits || 0) })),
    notice: String(settings.portal_notice || ""),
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
  const visible =
    "(c.bot_id IN (SELECT id FROM bots WHERE customer_id = ?) OR c.business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))";
  const scope = botId ? `c.bot_id = ? AND ${visible}` : visible;
  const binds = botId ? [botId, session.customerId, session.customerId] : [session.customerId, session.customerId];
  const matchThread =
    "m.chat_id = c.chat_id AND (CASE WHEN COALESCE(c.business_connection_id, '') <> '' THEN m.business_connection_id = c.business_connection_id ELSE m.bot_id = c.bot_id END)";
  const { results } = await env.DB.prepare(
    `SELECT c.*,
       (SELECT text FROM messages m WHERE ${matchThread} ORDER BY m.id DESC LIMIT 1) AS last_text,
       (SELECT direction FROM messages m WHERE ${matchThread} ORDER BY m.id DESC LIMIT 1) AS last_direction,
       (SELECT created_at FROM messages m WHERE ${matchThread} ORDER BY m.id DESC LIMIT 1) AS last_at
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
      tags: parseTags(row.tags),
      note: row.note || "",
    })),
  };
}

async function portalChatSessions(env, session, url) {
  const { from, to } = analyticsRange(url);
  const gapMinutes = Number(url?.searchParams?.get("gap") || url?.searchParams?.get("gapMinutes") || 30);
  const botId = String(url.searchParams.get("botId") || "").trim();
  const filter = { customerId: session.customerId };
  if (botId) filter.botId = botId;
  const data = await computeChatSessions(env, from, to, gapMinutes, filter);
  return {
    range: { from, to },
    gapMinutes: data.summary.gapMinutes,
    sessions: data.sessions.slice(0, 100),
    summary: data.summary,
  };
}

async function portalMessages(env, session, chatId, url) {
  const botId = String(url.searchParams.get("botId") || "").trim();
  const contact = await env.DB.prepare(
    `SELECT * FROM contacts WHERE chat_id = ?
       AND (bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
            OR business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))
       ${botId ? "AND bot_id = ?" : ""} LIMIT 1`
  )
    .bind(...(botId ? [chatId, session.customerId, session.customerId, botId] : [chatId, session.customerId, session.customerId]))
    .first();
  if (!contact) throw new ApiError(404, "گفتگو پیدا نشد.");
  const businessId = String(contact.business_connection_id || "");
  const { results } = await env.DB.prepare(
    businessId
      ? "SELECT id, direction, text, status, rule_id, created_at FROM messages WHERE chat_id = ? AND business_connection_id = ? ORDER BY id DESC LIMIT 300"
      : "SELECT id, direction, text, status, rule_id, created_at FROM messages WHERE chat_id = ? AND bot_id = ? ORDER BY id DESC LIMIT 300"
  )
    .bind(chatId, businessId || contact.bot_id)
    .all();
  await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ? AND bot_id = ? AND business_connection_id = ?")
    .bind(chatId, contact.bot_id, String(contact.business_connection_id || ""))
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
      tags: parseTags(contact.tags),
      note: contact.note || "",
    },
    messages: (results || []).reverse(),
  };
}

async function portalContactMeta(request, env, session, chatId) {
  const body = (await readJson(request)) || {};
  const botId = String(body.botId || "").trim();
  const contact = await env.DB.prepare(
    `SELECT * FROM contacts WHERE chat_id = ?
       AND (bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
            OR business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))
       ${botId ? "AND bot_id = ?" : ""} LIMIT 1`
  )
    .bind(...(botId ? [chatId, session.customerId, session.customerId, botId] : [chatId, session.customerId, session.customerId]))
    .first();
  if (!contact) throw new ApiError(404, "گفتگو پیدا نشد.");
  const tags = parseTags(body.tags);
  const note = String(body.note ?? "").trim().slice(0, 500);
  await env.DB.prepare(
    "UPDATE contacts SET tags = ?, note = ? WHERE chat_id = ? AND bot_id = ? AND business_connection_id = ?"
  )
    .bind(tags.join(","), note, chatId, contact.bot_id, String(contact.business_connection_id || ""))
    .run();
  await logAudit(env, "portal.contact_meta", `${session.customer.username} · chat=${chatId}`, clientIp(request));
  return { ok: true, tags, note };
}

async function portalReply(request, env, session, chatId) {
  const body = await readJson(request);
  const text = String(body?.text || "").trim().slice(0, 4000);
  if (!text) throw new ApiError(400, "متن پاسخ خالی است.");
  const contact = await env.DB.prepare(
    `SELECT c.* FROM contacts c
     WHERE c.chat_id = ?
       AND (c.bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
            OR c.business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))
     LIMIT 1`
  )
    .bind(chatId, session.customerId, session.customerId)
    .first();
  if (!contact) throw new ApiError(404, "گفتگو پیدا نشد.");
  const businessConnectionId = contact.business_connection_id || null;
  if (businessConnectionId) {
    const connection = await getBusinessConnectionRow(env, businessConnectionId);
    if (
      connection &&
      Number(connection.customer_id || 0) > 0 &&
      Number(connection.customer_id) !== Number(session.customerId)
    ) {
      throw new ApiError(404, "گفتگو پیدا نشد.");
    }
    if (!canReplyBusiness(connection)) {
      throw new ApiError(409, "اتصال Business این گفتگو فعال نیست یا اجازه پاسخ ندارد.");
    }
  }
  let token;
  if (contact.bot_id === "main") {
    token = await resolveMainBotToken(env);
  } else {
    const botRow = await env.DB.prepare("SELECT token_enc FROM bots WHERE id = ? AND customer_id = ?")
      .bind(contact.bot_id, session.customerId)
      .first();
    token = botRow ? await openToken(env, botRow.token_enc) : null;
  }
  if (!token) throw new ApiError(409, "توکن ربات قابل خواندن نیست؛ ربات را دوباره اضافه کنید.");
  const result = await sendAndStore(env, chatId, text, "out", null, {
    businessConnectionId,
    botId: contact.bot_id,
    token,
  });
  await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ? AND bot_id = ? AND business_connection_id = ?")
    .bind(chatId, contact.bot_id, String(contact.business_connection_id || ""))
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
      billing_receipt: settings.billing_receipt || "",
      billing_receipt_fail: settings.billing_receipt_fail || "",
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

/* ------------------------------------------------------------------ */
/* portal account, team, reseller, setup helper, export                */
/* ------------------------------------------------------------------ */

function portalIsOwner(session) {
  return (session.operator?.role || "owner") === "owner";
}

function requirePortalOwner(session) {
  if (!portalIsOwner(session)) {
    throw new ApiError(403, "این بخش فقط برای مالک حساب مجاز است.");
  }
}

async function portalSaveAccount(request, env, session) {
  requirePortalOwner(session);
  const body = (await readJson(request)) || {};
  // A caller that only edits one field must not blank the others: the panel
  // sends the whole form, but a partial update used to clear the chat id and
  // turn notifications off.
  const chatId = String(body.telegram_chat_id ?? session.customer.telegram_chat_id ?? "")
    .trim()
    .slice(0, 24);
  if (chatId && !/^-?\d{3,20}$/.test(chatId)) {
    throw new ApiError(400, "شناسه تلگرام باید عددی باشد (مثلاً 123456789).");
  }
  const notify =
    body.notify_telegram === undefined
      ? Number(session.customer.notify_telegram || 0)
      : body.notify_telegram
        ? 1
        : 0;
  const email = String(body.email ?? session.customer.email ?? "")
    .trim()
    .slice(0, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw new ApiError(400, "ایمیل معتبر نیست.");
  }
  await env.DB.prepare(
    `UPDATE customers SET telegram_chat_id = ?, notify_telegram = ?, name = ?, company = ?, phone = ?, email = ?
     WHERE id = ?`
  )
    .bind(
      chatId,
      notify,
      String(body.name ?? session.customer.name ?? "")
        .trim()
        .slice(0, 60),
      String(body.company ?? session.customer.company ?? "")
        .trim()
        .slice(0, 80),
      String(body.phone ?? session.customer.phone ?? "")
        .trim()
        .slice(0, 40),
      email,
      session.customerId
    )
    .run();
  await ensureReferralCode(env, session.customer);
  await logAudit(env, "portal.account", session.customer.username, clientIp(request));
  // The session row was read before the UPDATE, so echoing it back showed the
  // old chat id and made a successful save look ignored.
  const stored = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
    .bind(session.customerId)
    .first();
  return { ok: true, customer: customerSummary(stored || session.customer) };
}

// The customer owns the login name, but it has to stay unique across both the
// customer and operator tables so a login can never land on another account.
async function portalChangeUsername(request, env, session) {
  requirePortalOwner(session);
  const body = (await readJson(request)) || {};
  const username = String(body.username || "")
    .trim()
    .toLowerCase()
    .slice(0, 40);
  if (!/^[a-z0-9_.-]{2,40}$/.test(username)) {
    throw new ApiError(400, "نام کاربری باید انگلیسی/عدد و حداقل ۲ نویسه باشد.");
  }
  const current = String(session.customer.username || "");
  if (username !== current) {
    const clashCustomer = await env.DB.prepare(
      "SELECT 1 AS x FROM customers WHERE username = ? AND id != ?"
    )
      .bind(username, session.customerId)
      .first();
    const clashOperator = await env.DB.prepare(
      "SELECT 1 AS x FROM customer_users WHERE username = ?"
    )
      .bind(username)
      .first();
    if (clashCustomer || clashOperator) {
      throw new ApiError(409, "این نام کاربری قبلاً استفاده شده است.");
    }
    await env.DB.prepare("UPDATE customers SET username = ? WHERE id = ?")
      .bind(username, session.customerId)
      .run();
    await logAudit(env, "portal.username", `${current} → ${username}`, clientIp(request));
  }
  const stored = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
    .bind(session.customerId)
    .first();
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const cookie = `${PORTAL_COOKIE}=${await createPortalSession(
    env,
    stored || session.customer,
    session.operator?.id ? { id: session.operator.id, username: session.operator.username } : null
  )}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${PORTAL_MAX_AGE}${secure}`;
  return json({ ok: true, customer: customerSummary(stored || session.customer) }, 200, {
    "set-cookie": cookie,
  });
}

async function portalChangePassword(request, env, session) {
  const ip = clientIp(request);
  // Guessing the current password is the only way through here, so it gets a
  // budget of its own instead of unlimited attempts on a live session.
  const gate = await bumpThrottle(env, `portal-password:${ip}`, 6, 10 * 60_000);
  if (!gate.allowed) {
    throw new ApiError(429, "تلاش‌های زیاد برای تغییر رمز؛ چند دقیقه بعد دوباره تلاش کنید.");
  }
  const body = (await readJson(request)) || {};
  const current = String(body.current || "");
  const next = String(body.next || "");
  if (next.length < 6) throw new ApiError(400, "رمز جدید باید حداقل ۶ نویسه باشد.");
  if (next.length > 200) throw new ApiError(400, "رمز جدید بیش از حد بلند است.");
  if (next === current) throw new ApiError(400, "رمز جدید باید با رمز فعلی فرق کند.");
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const cookieFor = async (customer) =>
    `${PORTAL_COOKIE}=${await createPortalSession(
      env,
      customer,
      session.operator?.id ? { id: session.operator.id, username: session.operator.username } : null
    )}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${PORTAL_MAX_AGE}${secure}`;

  if (session.operator?.id) {
    const row = await env.DB.prepare("SELECT * FROM customer_users WHERE id = ?")
      .bind(session.operator.id)
      .first();
    if (!row || !(await verifyPassword(current, row.pass_hash))) {
      throw new ApiError(401, "رمز فعلی درست نیست.");
    }
    await env.DB.prepare(
      "UPDATE customer_users SET pass_hash = ?, session_epoch = COALESCE(session_epoch, 0) + 1 WHERE id = ?"
    )
      .bind(await hashPassword(next), row.id)
      .run();
    const stored = await env.DB.prepare("SELECT * FROM customer_users WHERE id = ?")
      .bind(row.id)
      .first();
    await logAudit(env, "portal.password", session.username, ip);
    return json({ ok: true, otherSessionsSignedOut: true }, 200, {
      "set-cookie":
        PORTAL_COOKIE +
        "=" +
        (await createPortalSession(env, session.customer, {
          id: row.id,
          username: row.username,
          session_epoch: Number(stored?.session_epoch || 0),
        })) +
        "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
        PORTAL_MAX_AGE +
        (new URL(request.url).protocol === "https:" ? "; Secure" : ""),
    });
  }

  if (!(await verifyPassword(current, session.customer.pass_hash))) {
    throw new ApiError(401, "رمز فعلی درست نیست.");
  }
  // Bumping the epoch signs out every other device holding this account's
  // cookie; the caller gets a fresh cookie so this tab stays signed in.
  await env.DB.prepare(
    "UPDATE customers SET pass_hash = ?, session_epoch = COALESCE(session_epoch, 0) + 1 WHERE id = ?"
  )
    .bind(await hashPassword(next), session.customerId)
    .run();
  const stored = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
    .bind(session.customerId)
    .first();
  await logAudit(env, "portal.password", session.username, ip);
  return json({ ok: true, otherSessionsSignedOut: true }, 200, {
    "set-cookie": await cookieFor(stored || session.customer),
  });
}

async function portalOperators(env, session) {
  requirePortalOwner(session);
  const { results } = await env.DB.prepare(
    "SELECT id, username, name, role, created_at, last_login FROM customer_users WHERE customer_id = ? ORDER BY id ASC"
  )
    .bind(session.customerId)
    .all();
  return {
    operators: results || [],
    limit: planOf(session.customer.plan).operators || 1,
  };
}

async function portalOperatorSave(request, env, session) {
  requirePortalOwner(session);
  const body = (await readJson(request)) || {};
  const id = Number(body.id || 0);
  const role = body.role === "viewer" ? "viewer" : "agent";
  const username = String(body.username || "")
    .trim()
    .toLowerCase()
    .slice(0, 40);
  if (!/^[a-z0-9_.-]{2,40}$/.test(username)) {
    throw new ApiError(400, "نام کاربری باید انگلیسی/عدد و حداقل ۲ نویسه باشد.");
  }
  if (username === session.customer.username) {
    throw new ApiError(409, "این نام کاربری متعلق به مالک حساب است.");
  }
  const existing = id
    ? await env.DB.prepare("SELECT * FROM customer_users WHERE id = ? AND customer_id = ?")
        .bind(id, session.customerId)
        .first()
    : null;
  if (id && !existing) throw new ApiError(404, "اپراتور پیدا نشد.");
  const limit = planOf(session.customer.plan).operators || 1;
  if (!existing) {
    const count = await env.DB.prepare("SELECT COUNT(*) AS c FROM customer_users WHERE customer_id = ?")
      .bind(session.customerId)
      .first();
    if (Number(count?.c || 0) + 1 >= limit) {
      throw new ApiError(409, `سقف اپراتورهای پلن شما ${limit} نفر است.`);
    }
  }
  const password = String(body.password || "");
  if (!existing && password.length < 6) {
    throw new ApiError(400, "برای اپراتور جدید رمز حداقل ۶ نویسه لازم است.");
  }
  if (password && password.length < 6) throw new ApiError(400, "رمز باید حداقل ۶ نویسه باشد.");
  const clash = await env.DB.prepare("SELECT 1 AS x FROM customers WHERE username = ?")
    .bind(username)
    .first();
  if (clash) throw new ApiError(409, "این نام کاربری قبلاً استفاده شده است.");
  if (existing) {
    await env.DB.prepare(
      "UPDATE customer_users SET username = ?, name = ?, role = ?, pass_hash = ? WHERE id = ?"
    )
      .bind(
        username,
        String(body.name || existing.name || "")
          .trim()
          .slice(0, 60),
        role,
        password ? await hashPassword(password) : existing.pass_hash,
        existing.id
      )
      .run();
  } else {
    await env.DB.prepare(
      "INSERT INTO customer_users(customer_id, username, name, role, pass_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    )
      .bind(
        session.customerId,
        username,
        String(body.name || "")
          .trim()
          .slice(0, 60),
        role,
        await hashPassword(password),
        Date.now()
      )
      .run();
  }
  await logAudit(env, existing ? "portal.operator_update" : "portal.operator_create", username, clientIp(request));
  return { ok: true, ...(await portalOperators(env, session)) };
}

async function portalOperatorDelete(request, env, session, id) {
  requirePortalOwner(session);
  await env.DB.prepare("DELETE FROM customer_users WHERE id = ? AND customer_id = ?")
    .bind(id, session.customerId)
    .run();
  await logAudit(env, "portal.operator_delete", String(id), clientIp(request));
  return { ok: true, ...(await portalOperators(env, session)) };
}

async function removeCustomerCompletely(env, customer) {
  const { results: bots } = await env.DB.prepare("SELECT * FROM bots WHERE customer_id = ?")
    .bind(customer.id)
    .all();
  const botIds = (bots || []).map((bot) => bot.id);
  if (botIds.length) {
    const holes = botIds.map(() => "?").join(", ");
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM contacts WHERE bot_id IN (${holes})`).bind(...botIds),
      env.DB.prepare(`DELETE FROM messages WHERE bot_id IN (${holes})`).bind(...botIds),
      env.DB.prepare(`DELETE FROM business_connections WHERE bot_id IN (${holes})`).bind(...botIds),
      env.DB.prepare(`DELETE FROM rules WHERE bot_id IN (${holes})`).bind(...botIds),
      env.DB.prepare(`DELETE FROM bot_settings WHERE bot_id IN (${holes})`).bind(...botIds),
    ]);
  }
  for (const bot of bots || []) await removeBotRow(env, bot);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM invoices WHERE customer_id = ?").bind(customer.id),
    env.DB.prepare("DELETE FROM notice_log WHERE customer_id = ?").bind(customer.id),
    env.DB.prepare("DELETE FROM customer_users WHERE customer_id = ?").bind(customer.id),
    env.DB.prepare("UPDATE customers SET parent_id = 0 WHERE parent_id = ?").bind(customer.id),
    env.DB.prepare("UPDATE customers SET referred_by = 0 WHERE referred_by = ?").bind(customer.id),
    env.DB.prepare("DELETE FROM customers WHERE id = ?").bind(customer.id),
  ]);
}

async function portalExport(request, env, session, url) {
  requirePortalOwner(session);
  const format = (url.searchParams.get("format") || "json").toLowerCase();
  if (!["csv", "json"].includes(format)) throw new ApiError(400, "فرمت خروجی پشتیبانی نمی‌شود.");
  const contacts = await env.DB.prepare(
    `SELECT c.* FROM contacts c JOIN bots b ON b.id = c.bot_id WHERE b.customer_id = ? ORDER BY c.last_seen DESC`
  )
    .bind(session.customerId)
    .all();
  const messages = await env.DB.prepare(
    `SELECT m.* FROM messages m JOIN bots b ON b.id = m.bot_id WHERE b.customer_id = ? ORDER BY m.id ASC`
  )
    .bind(session.customerId)
    .all();
  const stamp = new Date().toISOString().slice(0, 10);
  await logAudit(env, "portal.export", `${session.customer.username} · ${format}`, clientIp(request));
  if (format === "json") {
    return new Response(
      JSON.stringify(
        {
          customer: customerSummary(session.customer),
          exportedAt: new Date().toISOString(),
          contacts: contacts.results || [],
          messages: messages.results || [],
        },
        null,
        2
      ),
      {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="monchi-${session.customer.username}-${stamp}.json"`,
          "cache-control": "no-store",
        },
      }
    );
  }
  const header = ["chat_id", "name", "username", "direction", "text", "status", "created_at"];
  const lines = [header.join(",")];
  const byChat = new Map();
  for (const row of contacts.results || []) byChat.set(String(row.chat_id), row);
  for (const message of messages.results || []) {
    const contact = byChat.get(String(message.chat_id)) || {};
    lines.push(
      [
        message.chat_id,
        contact.first_name || "",
        contact.username || "",
        message.direction,
        message.text,
        message.status || "",
        new Date(Number(message.created_at)).toISOString(),
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return new Response(`\uFEFF${lines.join("\r\n")}`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="monchi-${session.customer.username}-${stamp}.csv"`,
      "cache-control": "no-store",
    },
  });
}

async function portalDeleteAccount(request, env, session) {
  requirePortalOwner(session);
  const body = (await readJson(request)) || {};
  if (!(await verifyPassword(String(body.password || ""), session.customer.pass_hash))) {
    throw new ApiError(401, "رمز عبور درست نیست.");
  }
  const username = session.customer.username;
  await removeCustomerCompletely(env, session.customer);
  await logAudit(env, "portal.account_delete", username, clientIp(request));
  return json(
    { ok: true },
    200,
    {
      "set-cookie": `${PORTAL_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    }
  );
}

async function portalRulePack(request, env, session) {
  const body = (await readJson(request)) || {};
  const bot = await portalPickBot(env, session, body.botId);
  const pack = RULE_PACKS[String(body.pack || "")];
  if (!pack) throw new ApiError(400, "بستهٔ آماده پیدا نشد.");
  const { results: existing } = await env.DB.prepare("SELECT name FROM rules WHERE bot_id = ?")
    .bind(bot.id)
    .all();
  const names = new Set((existing || []).map((row) => String(row.name)));
  const missing = pack.rules.filter((rule) => !names.has(rule.name));
  if (missing.length) {
    await env.DB.batch(
      missing.map((rule, index) =>
        env.DB.prepare(
          `INSERT INTO rules(name, keywords, match_type, reply, enabled, priority, window_from, window_to, hits, bot_id, created_at)
           VALUES (?, ?, 'contains', ?, 1, ?, '', '', 0, ?, ?)`
        ).bind(rule.name, rule.keywords, rule.reply, 50 + index, bot.id, Date.now())
      )
    );
  }
  await logAudit(env, "portal.rule_pack", `${bot.id} · ${body.pack}`, clientIp(request));
  const returnUrl = new URL(request.url);
  returnUrl.searchParams.set("botId", bot.id);
  return {
    ok: true,
    added: missing.length,
    pack: { id: String(body.pack), title: pack.title },
    ...(await portalRules(env, session, returnUrl)),
  };
}

async function portalBotSetup(env, session, id, origin) {
  const row = await env.DB.prepare("SELECT * FROM bots WHERE id = ? AND customer_id = ?")
    .bind(id, session.customerId)
    .first();
  if (!row) throw new ApiError(404, "ربات پیدا نشد.");
  const customer = session.customer;
  const token = await openToken(env, row.token_enc);
  const health = token
    ? await webhookHealth(env, token, row.hook_secret)
    : { checked: false, configured: false, stale: false, tokenInvalid: true, issue: "token_unreadable" };
  const connection = await env.DB.prepare(
    "SELECT * FROM business_connections WHERE bot_id = ? ORDER BY updated_at DESC LIMIT 1"
  )
    .bind(id)
    .first();
  const rules = await env.DB.prepare("SELECT COUNT(*) AS c FROM rules WHERE bot_id = ?")
    .bind(id)
    .first();
  const primary = isPrimaryDeployment(env, origin);
  const steps = [
    {
      key: "token",
      title: "توکن ربات از BotFather گرفته شد",
      done: Boolean(token) && !health.tokenInvalid,
      hint: health.tokenInvalid ? "توکن نامعتبر است؛ ربات را حذف و دوباره با توکن تازه اضافه کنید." : "",
    },
    {
      key: "webhook",
      title: "وبهوک روی این نسخه ثبت شد",
      done: primary && Boolean(health.configured) && !health.stale,
      hint: primary ? "اگر نیاز است، «اتصال دوباره» را بزنید." : "وبهوک فقط از نسخهٔ اصلی ثبت می‌شود.",
    },
    {
      key: "business",
      title: "حساب تلگرام به ربات وصل شد",
      done: Boolean(connection && Number(connection.is_enabled) && Number(connection.can_reply)),
      hint: connection
        ? Number(connection.can_reply)
          ? "اتصال برقرار است."
          : "در تلگرام، اجازهٔ «پاسخ به پیام‌ها» را روشن کنید."
        : "در تلگرام: Settings → Chat Automation → ربات را اضافه کنید.",
    },
    {
      key: "notify",
      title: "اعلان تلگرامی برای هشدارها ثبت شد",
      done: /^-?\d{3,20}$/.test(String(customer.telegram_chat_id || "")),
      hint: "شناسهٔ عددی خود را در بخش «اشتراک» ثبت کنید؛ با دستور /id در ربات قابل دریافت است.",
    },
    {
      key: "rules",
      title: "حداقل یک قاعدهٔ پاسخ ساخته شد",
      done: Number(rules?.c || 0) > 0,
      hint: "از بخش «قواعد پاسخ» شروع کنید یا یک بستهٔ آماده نصب کنید.",
    },
  ];
  return {
    ok: true,
    bot: { id: row.id, username: row.username || "", label: row.label || "" },
    steps,
    done: steps.filter((step) => step.done).length,
    total: steps.length,
  };
}

async function portalBotTest(request, env, session) {
  const body = (await readJson(request)) || {};
  const row = await env.DB.prepare("SELECT * FROM bots WHERE id = ? AND customer_id = ?")
    .bind(String(body.botId || ""), session.customerId)
    .first();
  if (!row) throw new ApiError(404, "ربات پیدا نشد.");
  const chat = String(session.customer.telegram_chat_id || "").trim();
  if (!/^-?\d{3,20}$/.test(chat)) {
    throw new ApiError(409, "اول شناسهٔ تلگرام خود را در بخش «اشتراک» ثبت کنید.");
  }
  const token = await openToken(env, row.token_enc);
  if (!token) throw new ApiError(409, "توکن ربات قابل خواندن نیست.");
  const result = await tg(
    env,
    "sendMessage",
    {
      chat_id: chat,
      text: `✅ پیام آزمایشی منشی\nربات @${row.username || row.id} آماده است. اگر این پیام را می‌بینید، اتصال درست کار می‌کند.`,
    },
    token
  );
  if (!result.ok) {
    throw new ApiError(
      502,
      `ارسال نشد: ${String(result.description || result.status).slice(0, 160)}. اول در تلگرام به ربات /start بدهید.`
    );
  }
  await logAudit(env, "portal.bot_test", row.id, clientIp(request));
  return { ok: true };
}

async function portalClients(env, session) {
  requirePortalOwner(session);
  const plan = planOf(session.customer.plan);
  const { results } = await env.DB.prepare(
    `SELECT id, username, name, plan, status, expires_at, created_at FROM customers
     WHERE parent_id = ? ORDER BY created_at DESC LIMIT 100`
  )
    .bind(session.customerId)
    .all();
  return {
    clients: (results || []).map((row) => ({
      id: Number(row.id),
      username: row.username,
      name: row.name || row.username,
      plan: row.plan,
      planTitle: planOf(row.plan).title,
      status: Number(row.expires_at || 0) > 0 && Number(row.expires_at) < Date.now() ? "expired" : row.status,
      expiresAt: Number(row.expires_at || 0),
      createdAt: Number(row.created_at || 0),
    })),
    seats: plan.seats || 0,
  };
}

async function portalClientSave(request, env, session) {
  requirePortalOwner(session);
  const plan = planOf(session.customer.plan);
  if (!plan.seats) throw new ApiError(403, "ساخت حساب برای مشتریان فقط در پلن آژانس فعال است.");
  const body = (await readJson(request)) || {};
  const count = await env.DB.prepare("SELECT COUNT(*) AS c FROM customers WHERE parent_id = ?")
    .bind(session.customerId)
    .first();
  if (Number(count?.c || 0) >= plan.seats) {
    throw new ApiError(409, `سقف ${plan.seats} حساب نمایندگی پر شده است.`);
  }
  const username = String(body.username || "")
    .trim()
    .toLowerCase()
    .slice(0, 40);
  if (!/^[a-z0-9_.-]{2,40}$/.test(username)) {
    throw new ApiError(400, "نام کاربری باید انگلیسی/عدد و حداقل ۲ نویسه باشد.");
  }
  const password = String(body.password || "");
  if (password.length < 6) throw new ApiError(400, "رمز عبور حداقل ۶ نویسه باشد.");
  const exists =
    (await env.DB.prepare("SELECT 1 AS x FROM customers WHERE username = ?").bind(username).first()) ||
    (await env.DB.prepare("SELECT 1 AS x FROM customer_users WHERE username = ?").bind(username).first());
  if (exists) throw new ApiError(409, "این نام کاربری قبلاً استفاده شده است.");
  const months = Math.max(1, Math.min(12, Number(body.months) || 1));
  const clientPlan = Object.hasOwn(CUSTOMER_PLANS, body.plan) && body.plan !== "trial" ? body.plan : "pro";
  const info = planOf(clientPlan);
  await env.DB.prepare(
    `INSERT INTO customers(username, name, email, phone, company, pass_hash, plan, status, price,
       bot_limit, expires_at, session_epoch, note, created_at, last_login, parent_id, message_limit)
     VALUES (?, ?, '', '', '', ?, ?, 'active', 0, ?, ?, 0, ?, ?, 0, ?, 0)`
  )
    .bind(
      username,
      String(body.name || username)
        .trim()
        .slice(0, 60),
      await hashPassword(password),
      clientPlan,
      info.botLimit,
      Date.now() + months * PLAN_MONTH_DAYS * 86400_000,
      `نمایندگی ${session.customer.username}`,
      Date.now(),
      session.customerId
    )
    .run();
  await logAudit(env, "portal.client_create", `${session.customer.username} · ${username}`, clientIp(request));
  return { ok: true, ...(await portalClients(env, session)) };
}

async function portalClientDelete(request, env, session, id) {
  requirePortalOwner(session);
  const client = await env.DB.prepare("SELECT * FROM customers WHERE id = ? AND parent_id = ?")
    .bind(id, session.customerId)
    .first();
  if (!client) throw new ApiError(404, "حساب مشتری پیدا نشد.");
  await removeCustomerCompletely(env, client);
  await logAudit(env, "portal.client_delete", `${session.customer.username} · ${client.username}`, clientIp(request));
  return { ok: true, ...(await portalClients(env, session)) };
}

async function publicPlans(env) {
  const settings = await billingSettings(env);
  return {
    plans: Object.entries(settings.plans)
      .filter(([id]) => id !== "trial")
      .map(([id, plan]) => ({ id, ...plan })),
    trialDays: settings.trialDays,
    support: settings.support,
    gatewayReady: settings.gatewayReady,
  };
}

async function siteSignup(request, env, url) {
  const ip = clientIp(request);
  const gate = await bumpThrottle(env, `signup:${ip}`, 6, 60 * 60_000);
  if (!gate.allowed) {
    return json(
      { error: "rate_limited", message: "تعداد ثبت‌نام از این شبکه زیاد بود؛ بعداً تلاش کنید." },
      429
    );
  }
  const body = (await readJson(request)) || {};
  const name = String(body.name || "")
    .trim()
    .slice(0, 60);
  if (name.length < 2) throw new ApiError(400, "نام را کامل وارد کنید.");
  const username = String(body.username || "")
    .trim()
    .toLowerCase()
    .slice(0, 40);
  if (!/^[a-z0-9_.-]{2,40}$/.test(username)) {
    throw new ApiError(400, "نام کاربری باید انگلیسی/عدد و حداقل ۲ نویسه باشد.");
  }
  const password = String(body.password || "");
  if (password.length < 6) throw new ApiError(400, "رمز عبور باید حداقل ۶ نویسه باشد.");
  const planId = Object.hasOwn(CUSTOMER_PLANS, body.plan) ? body.plan : "starter";
  const plan = planOf(planId);
  const phone = String(body.phone || "")
    .trim()
    .slice(0, 40);
  const refCode = String(body.ref || "")
    .trim()
    .toUpperCase()
    .slice(0, 24);
  const clash =
    (await env.DB.prepare("SELECT 1 AS x FROM customers WHERE username = ?").bind(username).first()) ||
    (await env.DB.prepare("SELECT 1 AS x FROM customer_users WHERE username = ?").bind(username).first());
  if (clash) throw new ApiError(409, "این نام کاربری قبلاً استفاده شده است؛ یکی دیگر انتخاب کنید.");
  const settings = await getSettings(env);
  const trialDays = Math.max(1, Math.min(FREE_PLAN_DAYS, Number(settings.trial_days || FREE_PLAN_DAYS) || FREE_PLAN_DAYS));
  const referrer = refCode
    ? await env.DB.prepare("SELECT * FROM customers WHERE referral_code = ?")
        .bind(refCode)
        .first()
    : null;
  const bonusDays = referrer ? 3 : 0;
  const result = await env.DB.prepare(
    `INSERT INTO customers(username, name, email, phone, company, pass_hash, plan, status, price,
       bot_limit, expires_at, session_epoch, note, created_at, last_login, referred_by, message_limit)
     VALUES (?, ?, '', ?, '', ?, ?, 'active', ?, ?, ?, 0, ?, ?, 0, ?, 0)`
  )
    .bind(
      username,
      name,
      phone,
      await hashPassword(password),
      planId,
      plan.price,
      plan.botLimit,
      Date.now() + Math.min(FREE_PLAN_DAYS, trialDays + bonusDays) * 86400_000,
      "ثبت‌نام از سایت",
      Date.now(),
      referrer ? Number(referrer.id) : 0
    )
    .run();
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
    .bind(Number(result.meta?.last_row_id))
    .first();
  if (customer) await ensureReferralCode(env, customer);
  await logAudit(env, "site.signup", `${username} · ${planId}`, ip);
  await notifyOwner(
    env,
    `🎉 ثبت‌نام جدید از سایت\n${name} · @${username}\nپلن: ${plan.title}\n${phone || "بدون شماره"}${referrer ? `\nمعرف: ${referrer.username}` : ""}`
  );
  return {
    ok: true,
    username,
    trialDays: Math.min(FREE_PLAN_DAYS, trialDays + bonusDays),
    plan: { id: planId, title: plan.title, price: plan.price },
    portalPath: `${(env.PANEL_SECRET || "").trim() ? `/u/${encodeURIComponent(env.PANEL_SECRET.trim())}` : ""}`,
  };
}

async function adminAudit(env, url, session = null) {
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
  if (session && session.user && session.user !== "admin") {
    where.push("admin_user = ?");
    binds.push(session.user);
  }
  const sql = `SELECT id, action, detail, ip, admin_user, created_at FROM audit ${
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

// Analytics reads the tables the reply flow already fills (`messages`,
// `contacts`, `rules`, `audit`, `business_connections`), so it never adds a
// duplicate table or a nightly aggregation job for numbers D1 can count on read.
const ANALYTICS_MAX_RANGE_MS = 366 * 86400_000;

function analyticsRange(url) {
  const now = Date.now();
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const parse = (value, fallback, endOfDay) => {
    const text = String(value || "").trim();
    if (!text) return fallback;
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      const start = Date.parse(`${text}T00:00:00Z`);
      if (!Number.isFinite(start)) throw new ApiError(400, "تاریخ بازهٔ آمار معتبر نیست.");
      return endOfDay ? start + 86400_000 - 1 : start;
    }
    const ms = Number(text);
    if (!Number.isFinite(ms) || ms <= 0) throw new ApiError(400, "بازهٔ آمار معتبر نیست.");
    return ms;
  };
  const to = Math.min(parse(url?.searchParams.get("to"), now, true), now);
  const from = parse(url?.searchParams.get("from"), today.getTime() - 6 * 86400_000, false);
  if (from > to) throw new ApiError(400, "شروع بازه باید قبل از پایان آن باشد.");
  if (to - from > ANALYTICS_MAX_RANGE_MS) throw new ApiError(400, "بازهٔ آمار حداکثر یک سال است.");
  return { from, to };
}

function analyticsDayKeys(from, to) {
  const start = new Date(from);
  start.setUTCHours(0, 0, 0, 0);
  const keys = [];
  for (let ms = start.getTime(); ms <= to && keys.length < 366; ms += 86400_000) {
    keys.push(new Date(ms).toISOString().slice(0, 10));
  }
  return keys;
}

async function computeChatSessions(env, from, to, gapMinutes = 30, filter = {}) {
  const gap = Math.max(1, Math.min(1440, Number(gapMinutes) || 30));
  const gapMs = gap * 60 * 1000;
  const binds = [from, to];
  let sql = "SELECT chat_id, bot_id, created_at FROM messages WHERE created_at BETWEEN ? AND ?";
  if (filter.botId) {
    sql += " AND (bot_id = ? OR business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ? AND bot_id = ?))";
    binds.push(filter.botId, filter.customerId || 0, filter.botId);
  }
  if (Array.isArray(filter.botIds) && filter.botIds.length) {
    sql += " AND bot_id IN (" + filter.botIds.map(() => "?").join(",") + ")";
    binds.push(...filter.botIds);
  }
  if (filter.customerId) {
    sql +=
      " AND (bot_id IN (SELECT id FROM bots WHERE customer_id = ?) OR business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))";
    binds.push(filter.customerId, filter.customerId);
  }
  if (filter.excludeCustomers) {
    sql +=
      " AND COALESCE(bot_id, 'main') NOT IN (SELECT id FROM bots WHERE customer_id > 0)" +
      " AND COALESCE(business_connection_id, '') NOT IN (SELECT id FROM business_connections WHERE customer_id > 0)";
  }
  sql += " ORDER BY chat_id, created_at";
  const rows = await env.DB.prepare(sql).bind(...binds).all();
  let contactSql = "SELECT chat_id, first_name, username FROM contacts";
  const contactBinds = [];
  if (filter.customerId) {
    contactSql += " WHERE (bot_id IN (SELECT id FROM bots WHERE customer_id = ?) OR business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))";
    contactBinds.push(filter.customerId, filter.customerId);
  } else if (filter.excludeCustomers) {
    contactSql +=
      " WHERE COALESCE(bot_id, 'main') NOT IN (SELECT id FROM bots WHERE customer_id > 0)" +
      " AND COALESCE(business_connection_id, '') NOT IN (SELECT id FROM business_connections WHERE customer_id > 0)";
  }
  const contacts = await env.DB.prepare(contactSql).bind(...contactBinds).all();
  const nameMap = new Map((contacts.results || []).map((c) => [Number(c.chat_id), c.first_name || c.username || ("#" + c.chat_id)]));

  const byChat = new Map();
  for (const r of rows.results || []) {
    const key = Number(r.chat_id);
    if (!byChat.has(key)) byChat.set(key, []);
    byChat.get(key).push(Number(r.created_at));
  }

  const sessions = [];
  for (const [chatId, times] of byChat) {
    times.sort((a, b) => a - b);
    let current = null;
    for (const t of times) {
      if (!current || t - current.end > gapMs) {
        if (current) sessions.push(current);
        current = { chatId, start: t, end: t, count: 1 };
      } else {
        current.end = Math.max(current.end, t);
        current.count += 1;
      }
    }
    if (current) sessions.push(current);
  }

  const byChatSessions = new Map();
  for (const s of sessions) {
    if (!byChatSessions.has(s.chatId)) byChatSessions.set(s.chatId, []);
    byChatSessions.get(s.chatId).push(s);
  }
  for (const arr of byChatSessions.values()) {
    arr.sort((a, b) => a.start - b.start);
    arr.forEach((s, i) => {
      s.restart = i > 0;
    });
  }

  for (const s of sessions) {
    s.name = nameMap.get(s.chatId) || ("#" + s.chatId);
    s.durationMs = Math.max(0, s.end - s.start);
    s.date = new Date(s.start).toISOString().slice(0, 10);
  }

  const byDayMap = new Map();
  const byChatMap = new Map();
  for (const s of sessions) {
    if (!byDayMap.has(s.date)) {
      byDayMap.set(s.date, { date: s.date, sessions: 0, minutes: 0, restarts: 0 });
    }
    const d = byDayMap.get(s.date);
    d.sessions += 1;
    d.minutes += s.durationMs / 60000;
    if (s.restart) d.restarts += 1;

    if (!byChatMap.has(s.chatId)) {
      byChatMap.set(s.chatId, {
        chatId: s.chatId,
        name: s.name,
        sessions: 0,
        minutes: 0,
        restarts: 0,
        longestMinutes: 0,
      });
    }
    const c = byChatMap.get(s.chatId);
    c.sessions += 1;
    c.minutes += s.durationMs / 60000;
    if (s.restart) c.restarts += 1;
    c.longestMinutes = Math.max(c.longestMinutes, s.durationMs / 60000);
  }

  const totalMinutes = sessions.reduce((sum, s) => sum + s.durationMs / 60000, 0);
  const totalRestarts = sessions.filter((s) => s.restart).length;
  const longestSessionMinutes = sessions.reduce((max, s) => Math.max(max, s.durationMs / 60000), 0);

  const summary = {
    gapMinutes: gap,
    totalSessions: sessions.length,
    totalMinutes,
    totalRestarts,
    longestSessionMinutes,
    byDay: [...byDayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    byChat: [...byChatMap.values()].sort((a, b) => b.minutes - a.minutes),
  };

  const outSessions = sessions
    .sort((a, b) => b.start - a.start)
    .map((s) => ({
      chatId: s.chatId,
      name: s.name,
      date: s.date,
      start: s.start,
      end: s.end,
      durationMinutes: s.durationMs / 60000,
      messages: s.count,
      restart: s.restart,
    }));

  return { sessions: outSessions, summary };
}

async function adminUsageStats(env) {
  const settings = await getSettings(env);
  const rows = await env.DB.prepare(
    `SELECT v.chat_id, v.bot_id, v.robot_used, v.own_used, v.updated_at,
            c.first_name, c.username
     FROM voice_usage v LEFT JOIN contacts c ON c.chat_id = v.chat_id AND c.bot_id = v.bot_id
     ORDER BY (v.robot_used + v.own_used) DESC LIMIT 50`
  ).all();
  const list = [];
  for (const r of (rows.results || [])) {
    let plan = "free";
    const adminId = String(settings.admin_chat_id || "").trim();
    if (adminId && String(r.chat_id) === adminId) plan = "business";
    const cust = await customerForTelegramUser(env, r.chat_id);
    if (cust?.plan) plan = String(cust.plan).toLowerCase();
    list.push({
      chatId: r.chat_id,
      botId: r.bot_id,
      name: r.first_name || r.username || r.chat_id,
      robotUsed: Number(r.robot_used || 0),
      ownUsed: Number(r.own_used || 0),
      updated: Number(r.updated_at || 0),
      plan,
    });
  }
  // totals
  const totals = list.reduce((a, r) => ({ robot: a.robot + r.robotUsed, own: a.own + r.ownUsed }), { robot: 0, own: 0 });
  return { ok: true, totals, users: list };
}

async function adminConversions(env) {
  const since = Date.now() - 24 * 3600 * 1000;
  const results = await env.DB.batch([
    env.DB.prepare("SELECT kind, status, COUNT(*) AS c FROM conversions GROUP BY kind, status"),
    env.DB.prepare(
      `SELECT v.id, v.kind, v.status, v.chat_id, v.bot_id, v.detail, v.created_at, c.first_name, c.username
       FROM conversions v LEFT JOIN contacts c ON c.chat_id = v.chat_id
       ORDER BY v.created_at DESC, v.id DESC LIMIT 20`
    ),
    env.DB.prepare("SELECT COUNT(*) AS c FROM conversions WHERE status = 'ok' AND created_at >= ?").bind(since),
    env.DB.prepare("SELECT COUNT(*) AS c FROM conversions WHERE status = 'failed' AND created_at >= ?").bind(since),
  ]);
  const kinds = {
    tts: { ok: 0, failed: 0, total: 0 },
    clone: { ok: 0, failed: 0, total: 0 },
    video: { ok: 0, failed: 0, total: 0 },
  };
  for (const row of (results[0]?.results || [])) {
    const entry = kinds[row.kind];
    if (!entry) continue;
    const count = Number(row.c || 0);
    if (row.status === "ok") entry.ok += count;
    else entry.failed += count;
    entry.total += count;
  }
  const totals = { ok: 0, failed: 0, total: 0 };
  for (const entry of Object.values(kinds)) {
    totals.ok += entry.ok;
    totals.failed += entry.failed;
    totals.total += entry.total;
  }
  const latest = (results[1]?.results || []).map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    chatId: r.chat_id,
    botId: r.bot_id,
    name: r.first_name || r.username || (r.chat_id ? String(r.chat_id) : ""),
    detail: r.detail || "",
    createdAt: Number(r.created_at || 0),
  }));
  return {
    ok: true,
    totals: { ...totals, todayOk: Number(results[2]?.results?.[0]?.c || 0), todayFailed: Number(results[3]?.results?.[0]?.c || 0) },
    kinds,
    latest,
  };
}

async function adminAnalytics(env, url) {
  const { from, to } = analyticsRange(url);
  const gapMinutes = Number(url?.searchParams?.get("gap") || url?.searchParams?.get("gapMinutes") || 30);
  const results = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS c FROM contacts"),
    env.DB.prepare("SELECT COUNT(*) AS c FROM contacts WHERE blocked = 0"),
    env.DB.prepare("SELECT COUNT(*) AS c FROM messages WHERE created_at BETWEEN ? AND ?").bind(from, to),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM messages WHERE direction = 'in' AND created_at BETWEEN ? AND ?"
    ).bind(from, to),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM messages WHERE direction = 'out' AND created_at BETWEEN ? AND ?"
    ).bind(from, to),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM messages WHERE direction = 'auto' AND created_at BETWEEN ? AND ?"
    ).bind(from, to),
    env.DB.prepare(
      "SELECT COUNT(DISTINCT chat_id) AS c FROM messages WHERE created_at BETWEEN ? AND ?"
    ).bind(from, to),
    // Unanswered means the latest message of that chat still came from them.
    env.DB.prepare(
      `SELECT COUNT(*) AS c FROM (
         SELECT chat_id, bot_id, MAX(id) AS last_id FROM messages GROUP BY chat_id, bot_id
       ) t JOIN messages m ON m.id = t.last_id WHERE m.direction = 'in'`
    ),
    env.DB.prepare(
      `SELECT COALESCE(r.name, '') AS name, COUNT(*) AS c
       FROM messages m LEFT JOIN rules r ON r.id = m.rule_id
       WHERE m.direction = 'auto' AND m.rule_id IS NOT NULL AND m.created_at BETWEEN ? AND ?
       GROUP BY m.rule_id ORDER BY c DESC LIMIT 10`
    ).bind(from, to),
    env.DB.prepare(
      `SELECT action, COUNT(*) AS c FROM audit
       WHERE created_at BETWEEN ? AND ?
         AND (action LIKE '%error%' OR action LIKE '%failed%' OR action LIKE '%invalid%')
       GROUP BY action ORDER BY c DESC LIMIT 10`
    ).bind(from, to),
    env.DB.prepare(
      `SELECT date(created_at / 1000, 'unixepoch') AS d,
         SUM(direction = 'in') AS incoming,
         SUM(direction = 'out') AS outgoing,
         SUM(direction = 'auto') AS auto
       FROM messages WHERE created_at BETWEEN ? AND ? GROUP BY d ORDER BY d`
    ).bind(from, to),
    env.DB.prepare(
      `SELECT strftime('%Y-%W', created_at / 1000, 'unixepoch') AS w, COUNT(*) AS c
       FROM messages WHERE direction = 'in' AND created_at BETWEEN ? AND ? GROUP BY w ORDER BY w`
    ).bind(from, to),
    env.DB.prepare(
      `SELECT strftime('%Y-%m', created_at / 1000, 'unixepoch') AS m, COUNT(*) AS c
       FROM messages WHERE direction = 'in' AND created_at BETWEEN ? AND ? GROUP BY m ORDER BY m`
    ).bind(from, to),
    env.DB.prepare(
      "SELECT * FROM business_connections WHERE is_enabled = 1 ORDER BY updated_at DESC LIMIT 1"
    ),
    env.DB.prepare(
      "SELECT last_checked_at, check_error FROM business_connections ORDER BY last_checked_at DESC LIMIT 1"
    ),
    env.DB.prepare(
      "SELECT id, action, detail, ip, created_at FROM audit WHERE created_at BETWEEN ? AND ? ORDER BY id DESC LIMIT 10"
    ).bind(from, to),
  ]);

  const settings = await getSettings(env);
  const tokenConfigured = Boolean(await resolveMainBotToken(env));
  const business = results[13]?.results?.[0];
  const businessCheck = results[14]?.results?.[0];

  const dailyMap = new Map((results[10]?.results || []).map((row) => [String(row.d), row]));
  const daily = analyticsDayKeys(from, to).map((date) => {
    const row = dailyMap.get(date) || {};
    return {
      date,
      incoming: Number(row.incoming || 0),
      outgoing: Number(row.outgoing || 0),
      auto: Number(row.auto || 0),
    };
  });
  const topRules = (results[8]?.results || []).map((row) => ({
    name: row.name || "بدون نام",
    count: Number(row.c || 0),
  }));
  const errors = (results[9]?.results || []).map((row) => ({
    action: row.action,
    count: Number(row.c || 0),
  }));

  const chatSessionData = await computeChatSessions(env, from, to, gapMinutes, { excludeCustomers: true });
  return {
    range: { from, to, days: daily.length },
    stats: {
      contacts: countOf(results[0]),
      activeContacts: countOf(results[1]),
      messages: countOf(results[2]),
      incoming: countOf(results[3]),
      outgoing: countOf(results[4]),
      auto: countOf(results[5]),
      manual: countOf(results[4]),
      conversations: countOf(results[6]),
      unanswered: countOf(results[7]),
      rulesRun: topRules.reduce((sum, row) => sum + row.count, 0),
    },
    series: {
      daily,
      weekly: (results[11]?.results || []).map((row) => ({
        week: String(row.w),
        count: Number(row.c || 0),
      })),
      monthly: (results[12]?.results || []).map((row) => ({
        month: String(row.m),
        count: Number(row.c || 0),
      })),
    },
    topRules,
    errors,
    errorTotal: errors.reduce((sum, row) => sum + row.count, 0),
    recent: results[15]?.results || [],
    chatSessions: chatSessionData.sessions.slice(0, 100),
    chatSessionSummary: chatSessionData.summary,
    status: {
      tokenConfigured,
      botUsername: settings.bot_username || "",
      businessConnected: tokenConfigured && Boolean(business && Number(business.is_enabled) === 1),
      businessAccount: business?.user_name || "",
      businessCanReply: Boolean(business && Number(business.can_reply) === 1),
      businessLastCheckedAt:
        Number(businessCheck?.last_checked_at || 0) || Number(settings.business_checked_at || 0),
      businessCheckError: businessCheck?.check_error || "",
      secretary: settings.secretary_enabled === "1",
      withinHours: isWithinWorkHours(settings.work_hours, settings.timezone, Date.now()),
    },
  };
}

async function adminAnalyticsExport(request, env, url) {
  const format = (url.searchParams.get("format") || "csv").toLowerCase();
  if (format !== "csv" && format !== "json") {
    throw new ApiError(400, "فرمت خروجی پشتیبانی نمی‌شود؛ csv یا json.");
  }
  const data = await adminAnalytics(env, url);
  const stamp = new Date().toISOString().slice(0, 10);
  const rangeLabel = `${new Date(data.range.from).toISOString().slice(0, 10)}..${new Date(
    data.range.to
  )
    .toISOString()
    .slice(0, 10)}`;
  await logAudit(env, "analytics.export", `${format} ${rangeLabel}`, clientIp(request));

  if (format === "json") {
    return new Response(JSON.stringify({ exportedAt: Date.now(), ...data }, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="monchi-analytics-${stamp}.json"`,
        "cache-control": "no-store",
      },
    });
  }

  const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = [["section", "key", "incoming", "outgoing", "auto", "value"].join(",")];
  const push = (section, key, counts = {}, value = "") =>
    lines.push(
      [section, key, counts.incoming ?? "", counts.outgoing ?? "", counts.auto ?? "", value]
        .map(cell)
        .join(",")
    );
  for (const [key, value] of Object.entries(data.stats)) push("stats", key, {}, value);
  push("range", "days", {}, data.range.days);
  for (const row of data.series.daily) push("daily", row.date, row);
  for (const row of data.series.weekly) push("weekly", row.week, {}, row.count);
  for (const row of data.series.monthly) push("monthly", row.month, {}, row.count);
  for (const row of data.topRules) push("rules", row.name, {}, row.count);
  for (const row of data.errors) push("errors", row.action, {}, row.count);
  for (const event of data.recent) {
    push("recent", event.action, {}, new Date(Number(event.created_at)).toISOString());
  }
  // The BOM keeps Excel from garbling Persian labels.
  return new Response(`\ufeff${lines.join("\r\n")}\r\n`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="monchi-analytics-${stamp}.csv"`,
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

  if (!(await resolveMainBotToken(env))) {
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

  // The menu follows the switches: voice appears when TTS is on, the admin
  // list appears only in the owner's chat.
  await syncBotCommands(env, await getSettings(env), await resolveMainBotToken(env));

  await logAudit(env, "bot.connect", username || "connected", ip);
  return json({ ok: true, simulated: false, username, webhookUrl });
}

async function maybeUpdateBioClock(env) {
  try {
    const settings = await getSettings(env);
    if (String(settings.feature_bio_clock || "0") !== "1") return;
    if (Date.now() - Number(settings.bio_clock_last_run || 0) < 60_000) return;
    // Claim the slot first to avoid concurrent runs from multiple visitors.
    await saveSettings(env, { bio_clock_last_run: String(Date.now()) });
    await updateBioClock(env).catch(() => {});
  } catch {
    /* never break the request */
  }
}

async function updateBioClockForBot(env, token, settings) {
  if (!token) return [];
  const tz = settings.timezone || "Asia/Tehran";
  let nowStr = "";
  try {
    nowStr = new Date().toLocaleString("fa-IR", { timeZone: tz, hour: "2-digit", minute: "2-digit", weekday: "long" });
  } catch {
    nowStr = new Date().toLocaleString("fa-IR", { hour: "2-digit", minute: "2-digit" });
  }
  const base = String(settings.bot_description || "").slice(0, 400);
  const description = base + "\n⏰ " + nowStr;
  const about = (String(settings.bot_about || "") + " · " + nowStr).slice(0, 120);
  const results = [];
  for (const [method, payload] of [
    ["setMyDescription", { description: description.slice(0, 512) }],
    ["setMyShortDescription", { short_description: about }],
  ]) {
    const r = await tg(env, method, payload, token);
    results.push({ method, ok: !!r.ok, simulated: !!r.simulated, description: r.description || "" });
  }
  return results;
}

async function updateBioClock(env) {
  const settings = await getSettings(env);
  if (String(settings.feature_bio_clock || "0") !== "1") return { ok: true, skipped: true };
  const results = [];
  const mainToken = await resolveMainBotToken(env);
  results.push({ botId: "main", results: await updateBioClockForBot(env, mainToken, settings) });
  const { results: bots } = await env.DB.prepare("SELECT id, token_enc FROM bots WHERE status != 'disabled'").all();
  for (const bot of bots || []) {
    const token = await openToken(env, bot.token_enc);
    if (!token) continue;
    results.push({ botId: bot.id, results: await updateBioClockForBot(env, token, settings) });
  }
  await logAudit(env, "bot.bio_clock", new Date().toISOString(), "cron");
  return { ok: true, results };
}

async function adminBioClock(request, env) {
  const result = await updateBioClock(env);
  return { ok: true, ...result };
}

async function adminBotProfile(request, env) {
  const body = await readJson(request);
  const patch = sanitizeSettings(body?.profile ?? body);
  const profileKeys = ["bot_name", "bot_about", "bot_description", "bot_commands", "bot_menu_button", "timezone"];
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
    [
      "setChatMenuButton",
      { menu_button: { type: settings.bot_menu_button === "default" ? "default" : "commands" } },
    ],
  ];

  // Every Telegram call runs at the same time, so the panel does not wait for
  // five round trips in a row.
  const [callResults, menu] = await Promise.all([
    Promise.all(
      calls.map(async ([method, payload]) => {
        const result = await tg(env, method, payload);
        return {
          method,
          ok: !!result.ok,
          simulated: !!result.simulated,
          description: result.description || "",
        };
      })
    ),
    syncBotCommands(env, await getSettings(env), await resolveMainBotToken(env)),
  ]);
  results.push(...callResults);
  // A skipped sync (no token, commands off) must not turn the whole reply from
  // "simulated" into "live".
  if (!menu.skipped) {
    results.push({ method: "setMyCommands", ok: !!menu.ok, simulated: !!menu.simulated, description: menu.summary || "" });
  }
  const simulated = results.every((item) => item.simulated);
  let syncedAt = Number(settings.bot_profile_synced_at || 0) || 0;
  if (results.some((item) => item.ok && !item.simulated)) {
    syncedAt = Date.now();
    await saveSettings(env, { bot_profile_synced_at: String(syncedAt) });
  }
  await logAudit(env, "bot.profile", Object.keys(filtered).join(", "), clientIp(request));
  return json({
    ok: true,
    simulated,
    results,
    syncedAt,
    profile: {
      name: String(settings.bot_name || ""),
      about: String(settings.bot_about || ""),
      description: String(settings.bot_description || ""),
      commands,
      menuButton: settings.bot_menu_button === "default" ? "default" : "commands",
    },
  });
}

async function fetchBotPhotoDataUrl(env, token, me) {
  let fileId = me?.photo?.small_file_id || me?.photo?.big_file_id;
  if (!fileId && me?.id) {
    const photos = await tg(env, "getUserProfilePhotos", { user_id: me.id, limit: 1 }, token, 6000);
    if (photos.ok && photos.result?.photos?.length) {
      fileId = photos.result.photos[0]?.[0]?.file_id;
    }
  }
  if (!fileId) return "";
  const file = await tg(env, "getFile", { file_id: fileId }, token, 6000);
  if (!file.ok || !file.result?.file_path) return "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch("https://api.telegram.org/file/bot" + token + "/" + file.result.file_path, {
      signal: controller.signal,
    });
    if (!res.ok) return "";
    const buffer = await res.arrayBuffer();
    if (!buffer || buffer.byteLength > 400000) return "";
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    const type = String(res.headers.get("content-type") || "");
    return `data:${type.startsWith("image/") ? type : "image/jpeg"};base64,${btoa(binary)}`;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

// One request that shows the real Telegram profile: identity, photo and the
// text fields as Telegram stores them, with the saved settings as fallback.
async function adminBotProfileLive(env) {
  const settings = await getSettings(env);
  let savedCommands = [];
  try {
    savedCommands = JSON.parse(settings.bot_commands || "[]");
  } catch {
    savedCommands = [];
  }
  if (!Array.isArray(savedCommands)) savedCommands = [];
  const saved = {
    name: String(settings.bot_name || ""),
    about: String(settings.bot_about || ""),
    description: String(settings.bot_description || ""),
    commands: savedCommands.map((item) => ({
      command: String(item?.command || ""),
      description: String(item?.description || ""),
    })),
    menuButton: settings.bot_menu_button === "default" ? "default" : "commands",
  };

  const token = await resolveMainBotToken(env);
  let me = { ok: false, simulated: !token };
  let liveName = null;
  let liveAbout = null;
  let liveDescription = null;
  let liveCommands = null;
  let photo = "";
  if (token) {
    const [meRes, nameRes, aboutRes, descRes, cmdRes] = await Promise.all([
      tg(env, "getMe", {}, token, 6000),
      tg(env, "getMyName", {}, token, 6000),
      tg(env, "getMyShortDescription", {}, token, 6000),
      tg(env, "getMyDescription", {}, token, 6000),
      tg(env, "getMyCommands", {}, token, 6000),
    ]);
    me = meRes;
    if (nameRes.ok && typeof nameRes.result?.name === "string") liveName = nameRes.result.name;
    if (aboutRes.ok && typeof aboutRes.result?.short_description === "string") liveAbout = aboutRes.result.short_description;
    if (descRes.ok && typeof descRes.result?.description === "string") liveDescription = descRes.result.description;
    if (cmdRes.ok && Array.isArray(cmdRes.result)) {
      liveCommands = cmdRes.result.map((item) => ({
        command: String(item?.command || ""),
        description: String(item?.description || ""),
      }));
    }
    if (me.ok) photo = await fetchBotPhotoDataUrl(env, token, me.result);
  }

  const pickText = (liveValue, savedValue) =>
    typeof liveValue === "string" && liveValue.trim() ? liveValue : savedValue;
  const pickCommands = Array.isArray(liveCommands) && liveCommands.length ? liveCommands : saved.commands;
  const connected = !!(me.ok && !me.simulated);
  const hasLive =
    connected &&
    ((typeof liveName === "string" && liveName.trim()) ||
      (typeof liveAbout === "string" && liveAbout.trim()) ||
      (typeof liveDescription === "string" && liveDescription.trim()) ||
      (Array.isArray(liveCommands) && liveCommands.length > 0));

  return json({
    ok: true,
    connected,
    simulated: !token || !!me.simulated,
    source: hasLive ? "live" : "saved",
    botId: me.ok ? Number(me.result?.id) || 0 : 0,
    username: me.ok ? String(me.result?.username || "") : "",
    firstName: me.ok ? String(me.result?.first_name || "") : "",
    photo,
    profile: {
      name: pickText(liveName, saved.name),
      about: pickText(liveAbout, saved.about),
      description: pickText(liveDescription, saved.description),
      commands: pickCommands,
      menuButton: saved.menuButton,
    },
    saved,
    syncedAt: Number(settings.bot_profile_synced_at || 0) || 0,
    fetchedAt: Date.now(),
  });
}

async function adminBotPhoto(request, env) {
  const me = await tg(env, "getMe", {});
  if (!me.ok) throw new ApiError(502, "اطلاعات ربات دریافت نشد.");
  const botId = me.result?.id;
  let photoUrl = null;
  if (me.result?.photo?.small_file_id) {
    const file = await tg(env, "getFile", { file_id: me.result.photo.small_file_id });
    if (file.ok && file.result?.file_path) {
      const token = await resolveMainBotToken(env);
      photoUrl = `https://api.telegram.org/file/bot${token}/${file.result.file_path}`;
    }
  }
  if (!photoUrl && botId) {
    const photos = await tg(env, "getUserProfilePhotos", { user_id: botId, limit: 1 });
    if (photos.ok && photos.result?.photos?.length) {
      const fileId = photos.result.photos[0]?.[0]?.file_id;
      if (fileId) {
        const file = await tg(env, "getFile", { file_id: fileId });
        if (file.ok && file.result?.file_path) {
          const token = await resolveMainBotToken(env);
          photoUrl = `https://api.telegram.org/file/bot${token}/${file.result.file_path}`;
        }
      }
    }
  }
  return json({ ok: true, photoUrl, username: me.result?.username || "" });
}

async function adminBotPhotoFile(request, env) {
  const me = await tg(env, "getMe", {});
  if (!me.ok) throw new ApiError(502, "اطلاعات ربات دریافت نشد.");
  let fileId = me.result?.photo?.small_file_id || me.result?.photo?.big_file_id;
  if (!fileId) {
    const photos = await tg(env, "getUserProfilePhotos", { user_id: me.result.id, limit: 1 });
    if (photos.ok && photos.result?.photos?.length) {
      fileId = photos.result.photos[0]?.[0]?.file_id;
    }
  }
  if (!fileId) throw new ApiError(404, "تصویر پروفایل یافت نشد.");
  const file = await tg(env, "getFile", { file_id: fileId });
  if (!file.ok || !file.result?.file_path) throw new ApiError(404, "فایل تصویر یافت نشد.");
  const token = await resolveMainBotToken(env);
  const response = await fetch("https://api.telegram.org/file/bot" + token + "/" + file.result.file_path);
  if (!response.ok) throw new ApiError(502, "دریافت تصویر ناموفق بود.");
  const buffer = await response.arrayBuffer();
  let contentType = response.headers.get("content-type") || "";
  if (!contentType || contentType === "application/octet-stream") {
    const ext = String(file.result.file_path || "").toLowerCase().split(".").pop();
    contentType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
  }
  return new Response(buffer, {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": "public, max-age=300",
    },
  });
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
    env.DB.prepare("DELETE FROM contacts WHERE bot_id = ?").bind(row.id),
    env.DB.prepare("DELETE FROM messages WHERE bot_id = ?").bind(row.id),
    env.DB.prepare("DELETE FROM business_connections WHERE bot_id = ?").bind(row.id),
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
  const tokenReady = Boolean(await resolveMainBotToken(env));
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

async function collectBotHealth(env, settings = null) {
  const { results } = await env.DB.prepare("SELECT * FROM bots ORDER BY created_at DESC").all();
  // The dashboard already read the settings; a second read is a wasted trip.
  const source = settings || (await getSettings(env));
  const mainUsername = String(source.bot_username || "").toLowerCase();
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
  const resolvedToken = await resolveMainBotToken(env);
  const tokenConfigured = Boolean(resolvedToken);
  const hook = tokenConfigured
    ? await webhookHealth(env, resolvedToken, settings.webhook_secret)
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

// Promote one of the saved bots to be the main bot: store its token, point the
// main webhook at this deployment and drop the now-duplicate row.
async function botPromote(request, env, id) {
  assertPrimary(env, new URL(request.url).origin);
  const row = await env.DB.prepare("SELECT * FROM bots WHERE id = ?").bind(id).first();
  if (!row) throw new ApiError(404, "ربات پیدا نشد.");
  const token = await openToken(env, row.token_enc);
  if (!token) throw new ApiError(409, "توکن این ربات قابل خواندن نیست؛ حذفش کنید و دوباره اضافه کنید.");
  const me = await tg(env, "getMe", {}, token);
  if (!me.ok) throw new ApiError(502, `توکن این ربات معتبر نیست: ${String(me.description || "getMe").slice(0, 200)}`);

  const origin = new URL(request.url).origin;
  const username = String(me.result?.username || row.username || "");
  const settings = await getSettings(env);
  const secret = settings.webhook_secret || randomHex(24);
  await saveSettings(env, { main_bot_token: token, bot_username: username, webhook_secret: secret, public_origin: origin });

  const webhook = await tg(env, "setWebhook", {
    url: `${origin}/api/tg/${secret}`,
    secret_token: secret,
    allowed_updates: ALLOWED_UPDATES,
    drop_pending_updates: false,
  });
  if (!webhook.ok) throw new ApiError(502, `وبهوک ست نشد: ${String(webhook.description || "setWebhook").slice(0, 200)}`);

  await env.DB.prepare("DELETE FROM bots WHERE id = ?").bind(id).run();
  await clearRuntimeCaches(env);
  await logAudit(env, "bot.promote", `${id} @${username}`, clientIp(request));
  return { ok: true, username, ...(await botList(env, origin)) };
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

const SITE_SLIDE_KINDS = ["announce", "discount", "ad", "intro"];
const SITE_SLIDE_TONES = ["mint", "violet", "amber", "rose", "sky"];
const SITE_SLIDE_LIMIT = 12;
const DEFAULT_SITE_SLIDES = [
  {
    id: "welcome",
    kind: "announce",
    tone: "mint",
    badge: "تازه",
    title: "منشی حالا از حساب خودت جواب می‌دهد",
    text: "پیام‌های تلگرام Business را می‌گیرد و با هویت خودت پاسخ می‌دهد؛ نه از یک ربات جدا.",
    ctaLabel: "شروع در تلگرام",
    ctaLink: "",
    code: "",
    active: true,
  },
  {
    id: "intro",
    kind: "intro",
    tone: "violet",
    badge: "معرفی",
    title: "پاسخ خودکار، ساعات کاری و قواعد دلخواه",
    text: "سوال‌های تکراری را خودکار جواب بده؛ بیرون از ساعت کاری پیام را نگه دار تا خودت برسی.",
    ctaLabel: "امکانات را ببین",
    ctaLink: "/#features",
    code: "",
    active: true,
  },
  {
    id: "portal",
    kind: "ad",
    tone: "amber",
    badge: "پنل مشتری",
    title: "اشتراک و تمدید را از پنل خودت مدیریت کن",
    text: "وضعیت اشتراک، مصرف ماه و تمدید با کد تخفیف، همه در یک صفحهٔ ساده.",
    ctaLabel: "ورود به پنل",
    ctaLink: "/#login",
    code: "",
    active: true,
  },
];

function cleanSlideText(value, max) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function sanitizeSlide(raw, index, strict = false) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    if (strict) throw new ApiError(400, `اسلاید شمارهٔ ${index + 1} نامعتبر است.`);
    return null;
  }
  const kind = SITE_SLIDE_KINDS.includes(raw.kind) ? raw.kind : "announce";
  const tone = SITE_SLIDE_TONES.includes(raw.tone) ? raw.tone : "mint";
  const title = cleanSlideText(raw.title, 90);
  if (!title) {
    if (strict) throw new ApiError(400, `عنوان اسلاید شمارهٔ ${index + 1} را بنویسید.`);
    return null;
  }
  const ctaLink = String(raw.ctaLink ?? "").trim().slice(0, 300);
  if (ctaLink && !validSiteLink(ctaLink)) {
    if (strict) throw new ApiError(400, "لینک دکمهٔ اسلاید باید با https:// یا / شروع شود.");
    return {
      id: String(raw.id ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || `slide-${index + 1}`,
      kind,
      tone,
      badge: cleanSlideText(raw.badge, 24),
      title,
      text: cleanSlideText(raw.text, 260),
      ctaLabel: cleanSlideText(raw.ctaLabel, 24),
      ctaLink: "",
      code: kind === "discount" ? cleanSlideText(raw.code, 24).toUpperCase().replace(/[^A-Z0-9_-]/g, "") : "",
      active: raw.active === undefined ? true : raw.active === true || raw.active === "1" || raw.active === 1,
    };
  }
  return {
    id: String(raw.id ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || `slide-${index + 1}`,
    kind,
    tone,
    badge: cleanSlideText(raw.badge, 24),
    title,
    text: cleanSlideText(raw.text, 260),
    ctaLabel: cleanSlideText(raw.ctaLabel, 24),
    ctaLink,
    code: kind === "discount" ? cleanSlideText(raw.code, 24).toUpperCase().replace(/[^A-Z0-9_-]/g, "") : "",
    active: raw.active === undefined ? true : raw.active === true || raw.active === "1" || raw.active === 1,
  };
}

function parseSiteSlides(value) {
  const text = String(value ?? "").trim();
  if (!text) return DEFAULT_SITE_SLIDES.map((slide, index) => sanitizeSlide(slide, index)).filter(Boolean);
  try {
    const list = JSON.parse(text);
    if (!Array.isArray(list)) return [];
    return list
      .slice(0, SITE_SLIDE_LIMIT)
      .map((slide, index) => sanitizeSlide(slide, index))
      .filter(Boolean);
  } catch {
    return [];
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
    slides: parseSiteSlides(settings.site_slides)
      .filter((slide) => slide.active)
      .map(({ active, ...slide }) => slide),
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
  if (input.site_slides !== undefined) {
    if (!Array.isArray(input.site_slides)) throw new ApiError(400, "فهرست اسلایدها نامعتبر است.");
    if (input.site_slides.length > SITE_SLIDE_LIMIT) {
      throw new ApiError(400, `حداکثر ${SITE_SLIDE_LIMIT} اسلاید مجاز است.`);
    }
    out.site_slides = JSON.stringify(
      input.site_slides.map((slide, index) => sanitizeSlide(slide, index, true))
    );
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
  site.slides = parseSiteSlides(settings.site_slides);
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
  // Bump the cache epoch so the new site content (including slides) reaches
  // visitors on every isolate without waiting for the 30s public cache TTL.
  patch.cache_epoch = randomHex(16);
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
        (await resolveMainBotToken(env)) || null
      );
    } catch {
      /* notification is best effort */
    }
  }
  return json({ ok: true, id });
}

// Someone reloading the page five times is one visitor. A hit is counted once
// per address and path per minute, which keeps the report's shape intact while
// removing the write storm a refresh-happy audience creates.
const recentHits = new Map();
const HIT_DEDUPE_MS = 60_000;

async function recordSiteHit(request, env, url) {
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return;
  const gate = await bumpThrottle(env, `hit:${clientIp(request)}`, 240, 60_000);
  if (!gate.allowed) return;
  let body = {};
  try {
    body = (await request.json()) || {};
  } catch {
    return;
  }
  const settings = await getSettingsCached(env);
  if (settings.site_analytics !== "1") return;
  let path = String(body.path || "/").split("?")[0].slice(0, 120);
  if (!path.startsWith("/")) path = "/";
  if (path.startsWith("/api/") || path.startsWith("/p/") || path.startsWith("/assets/")) return;
  const now = Date.now();
  const hitKey = `${clientIp(request)}|${path}`;
  if (now - Number(recentHits.get(hitKey) || 0) < HIT_DEDUPE_MS) return;
  if (recentHits.size > 5000) recentHits.clear();
  recentHits.set(hitKey, now);
  let referrer = "";
  try {
    const parsed = new URL(String(body.referrer || ""));
    if (parsed.hostname && parsed.hostname !== url.hostname) referrer = parsed.hostname.slice(0, 120);
  } catch {
    referrer = "";
  }
  const day = dayKey(now, settings.timezone || "Asia/Tehran");
  await env.DB.prepare(
    `INSERT INTO site_visits(day, path, referrer, hits) VALUES (?, ?, ?, 1)
     ON CONFLICT(day, path, referrer) DO UPDATE SET hits = hits + 1`
  )
    .bind(day, path, referrer)
    .run();
}

// The visitor always gets its 204 immediately; the counting happens behind the
// response through waitUntil.
function trackSiteHit(request, env, url, ctx) {
  const work = recordSiteHit(request, env, url).catch(() => {});
  if (ctx?.waitUntil) {
    ctx.waitUntil(work);
    return new Response(null, { status: 204 });
  }
  return work.then(() => new Response(null, { status: 204 }));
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
  const settings = await getSettingsCached(env);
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
      "cache-control": "public, max-age=30, stale-while-revalidate=120",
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
  const settings = await getSettingsCached(env);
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

async function handleAdminApi(request, env, url, session = null, ctx = null) {
  const method = request.method.toUpperCase();
  const path = url.pathname;
  const isAdmin = session?.role === "admin";
  let match;

  if (path === "/api/admin/overview" && method === "GET") return json(await adminOverview(env, url.origin));
  if (path === "/api/admin/analytics" && method === "GET") return json(await adminAnalytics(env, url));
  if (path === "/api/admin/usage-stats" && method === "GET") return json(await adminUsageStats(env));
  if (path === "/api/admin/conversions" && method === "GET") return json(await adminConversions(env));
  if (path === "/api/admin/analytics/export" && method === "GET") {
    return adminAnalyticsExport(request, env, url);
  }
  if (path === "/api/admin/server" && method === "GET") {
    if (!isAdmin) throw new ApiError(403, "وضعیت سرور فقط برای نقش مدیر مجاز است.");
    return json(await adminServerStatus(env, request));
  }
  if (path === "/api/admin/server/check" && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "بررسی سرور فقط برای نقش مدیر مجاز است.");
    await checkBotHealth(env).catch(() => {});
    await logAudit(env, "server.check", "manual health check", clientIp(request));
    return json(await adminServerStatus(env, request));
  }
  if (path === "/api/admin/cache" && method === "GET") return json({ ok: true, ...runtimeCacheStats() });
  if (path === "/api/admin/backup/run" && method === "POST") return json(await runDailyBackup(env));
  if (path === "/api/admin/cache/clear" && method === "POST") {
    const epoch = await clearRuntimeCaches(env);
    await logAudit(env, "cache.clear", "all", clientIp(request));
    return json({ ok: true, clearedAt: Date.now(), epoch, ...runtimeCacheStats() });
  }
  if (path === "/api/admin/outbound/requeue" && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "مدیریت صف خروجی فقط برای نقش مدیر مجاز است.");
    return json(await adminRequeueDeadLetters(request, env));
  }
  if (path === "/api/admin/outbound/clear" && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "مدیریت صف خروجی فقط برای نقش مدیر مجاز است.");
    return json(await adminClearDeadLetters(request, env));
  }
  if (path === "/api/admin/settings" && method === "GET") return json(await adminSettings(env));
  if (path === "/api/admin/2fa/status" && method === "GET") return json(await adminTotpStatus(env));
  if (path === "/api/admin/2fa/setup" && method === "POST") return json(await adminTotpSetup(env));
  if (path === "/api/admin/2fa/enable" && method === "POST") return json(await adminTotpEnable(request, env));
  if (path === "/api/admin/2fa/disable" && method === "POST") return json(await adminTotpDisable(request, env));
  if (path === "/api/admin/settings" && method === "PUT") return json(await adminSaveSettings(request, env));
  if (path === "/api/admin/bio-clock" && method === "POST") return json(await adminBioClock(request, env));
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
  if ((match = path.match(/^\/api\/admin\/media\/(.+)$/)) && method === "GET") {
    return await adminMedia(env, decodeURIComponent(match[1]), url);
  }
  if ((match = path.match(/^\/api\/admin\/conversations\/(-?\d+)\/read$/)) && method === "POST") {
    await env.DB.prepare("UPDATE contacts SET unread = 0 WHERE chat_id = ?").bind(Number(match[1])).run();
    return json({ ok: true });
  }
  if ((match = path.match(/^\/api\/admin\/contacts\/(-?\d+)\/avatar$/)) && method === "GET") {
    const avatarChatId = Number(match[1]);
    const avatarContact = await env.DB.prepare("SELECT * FROM contacts WHERE chat_id = ?")
      .bind(avatarChatId)
      .first();
    if (!avatarContact) throw new ApiError(404, "مخاطب پیدا نشد.");
    return contactAvatarResponse(env, avatarContact, {
      force: url.searchParams.get("refresh") === "1",
    });
  }
  if ((match = path.match(/^\/api\/admin\/contacts\/(-?\d+)\/block$/)) && method === "POST") {
    return json(await adminBlock(request, env, Number(match[1])));
  }
  if ((match = path.match(/^\/api\/admin\/contacts\/(-?\d+)\/approve$/)) && method === "POST") {
    return json(await adminApprove(request, env, Number(match[1])));
  }
  if ((match = path.match(/^\/api\/admin\/contacts\/(-?\d+)\/meta$/)) && method === "POST") {
    return json(await adminContactMeta(request, env, Number(match[1])));
  }
  if ((match = path.match(/^\/api\/admin\/contacts\/(-?\d+)$/)) && method === "DELETE") {
    return json(await adminDeleteContact(request, env, Number(match[1])));
  }
  if (path === "/api/admin/contacts" && method === "GET") return json(await adminContacts(env, url));
  if (path === "/api/admin/contacts" && method === "POST") return json(await adminAddContact(request, env, ctx));
  if (path === "/api/admin/broadcast" && method === "POST") return json(await adminBroadcast(request, env));
  if (path === "/api/admin/broadcasts" && method === "GET") return json(await adminBroadcasts(env));
  if ((match = path.match(/^\/api\/admin\/broadcasts\/(\d+)\/cancel$/)) && method === "POST") {
    return json(await adminCancelBroadcast(request, env, Number(match[1])));
  }
  if (path === "/api/admin/templates" && method === "GET") return json(await adminTemplates(env));
  if (path === "/api/admin/templates" && method === "POST") {
    return json(await adminCreateTemplate(request, env));
  }
  if ((match = path.match(/^\/api\/admin\/templates\/(\d+)\/use$/)) && method === "POST") {
    return json(await adminUseTemplate(request, env, Number(match[1])));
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
  if (path === "/api/admin/billing") {
    if (!isAdmin) throw new ApiError(403, "تنظیمات پرداخت فقط برای نقش مدیر مجاز است.");
    if (method === "GET") return json(await adminBilling(env));
    if (method === "PUT") return json(await adminSaveBilling(request, env));
  }
  if (path === "/api/admin/sales") {
    if (!isAdmin) throw new ApiError(403, "مدیریت فروش فقط برای نقش مدیر مجاز است.");
    if (method === "GET") return json(await adminSales(env));
  }
  if ((match = path.match(/^\/api\/admin\/sales\/(\d+)\/(approve|reject)$/)) && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "مدیریت فروش فقط برای نقش مدیر مجاز است.");
    return json(await adminSaleAction(request, env, Number(match[1]), match[2]));
  }
  if (path === "/api/admin/receipts") {
    if (!isAdmin) throw new ApiError(403, "مدیریت رسیدها فقط برای نقش مدیر مجاز است.");
    if (method === "GET") return json(await adminReceipts(env));
  }
  if ((match = path.match(/^\/api\/admin\/receipts\/(\d+)\/(approve|reject)$/)) && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "مدیریت رسیدها فقط برای نقش مدیر مجاز است.");
    return json(await adminReceiptAction(request, env, Number(match[1]), match[2]));
  }
  if (path === "/api/admin/bot-users" && method === "GET") {
    if (!isAdmin) throw new ApiError(403, "دیدن کاربران ربات فقط برای نقش مدیر مجاز است.");
    return json(await adminBotUsers(env, url));
  }
  if (path === "/api/admin/ai-tokens") {
    if (!isAdmin) throw new ApiError(403, "مدیریت توکن‌های هوش مصنوعی فقط برای نقش مدیر مجاز است.");
    if (method === "GET") return json(await adminAiTokens(env));
    if (method === "POST") return json(await adminAiTokenAdd(request, env));
  }
  if (path === "/api/admin/ai-tokens/test" && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "مدیریت توکن‌های هوش مصنوعی فقط برای نقش مدیر مجاز است.");
    return json(await adminAiTokenTest(request, env, 0));
  }
  if ((match = path.match(/^\/api\/admin\/ai-tokens\/(\d+)\/test$/)) && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "مدیریت توکن‌های هوش مصنوعی فقط برای نقش مدیر مجاز است.");
    return json(await adminAiTokenTest(request, env, Number(match[1])));
  }
  if ((match = path.match(/^\/api\/admin\/ai-tokens\/(\d+)$/))) {
    if (!isAdmin) throw new ApiError(403, "مدیریت توکن‌های هوش مصنوعی فقط برای نقش مدیر مجاز است.");
    const aiTokenId = Number(match[1]);
    if (method === "PUT" || method === "POST") return json(await adminAiTokenUpdate(request, env, aiTokenId));
    if (method === "DELETE") return json(await adminAiTokenDelete(request, env, aiTokenId));
  }
  if (path === "/api/admin/invoices" && method === "GET") {
    if (!isAdmin) throw new ApiError(403, "مدیریت فاکتورها فقط برای نقش مدیر مجاز است.");
    return json(await adminInvoices(env, url));
  }
  if ((match = path.match(/^\/api\/admin\/invoices\/(\d+)\/(approve|reject)$/)) && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "مدیریت فاکتورها فقط برای نقش مدیر مجاز است.");
    return json(await adminInvoiceAction(request, env, Number(match[1]), match[2]));
  }
  if (path === "/api/admin/discounts") {
    if (!isAdmin) throw new ApiError(403, "مدیریت تخفیف‌ها فقط برای نقش مدیر مجاز است.");
    if (method === "GET") return json(await adminDiscounts(env));
    if (method === "POST") return json(await adminSaveDiscount(request, env));
  }
  if ((match = path.match(/^\/api\/admin\/discounts\/([A-Za-z0-9_-]{2,24})$/))) {
    if (!isAdmin) throw new ApiError(403, "مدیریت تخفیف‌ها فقط برای نقش مدیر مجاز است.");
    if (method === "DELETE") return json(await adminDeleteDiscount(request, env, match[1]));
  }
  if (path === "/api/admin/gift-codes") {
    if (!isAdmin) throw new ApiError(403, "مدیریت کدهای هدیه فقط برای مدیر مجاز است.");
    if (method === "GET") return json(await adminGiftCodes(env));
    if (method === "POST") return json(await adminCreateGiftCode(request, env));
  }
  if ((match = path.match(/^\/api\/admin\/gift-codes\/([A-Za-z0-9_-]{2,24})$/))) {
    if (!isAdmin) throw new ApiError(403, "مدیریت کدهای هدیه فقط برای مدیر مجاز است.");
    if (method === "DELETE") return json(await adminDeleteGiftCode(request, env, match[1]));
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
  if (path === "/api/admin/audit" && method === "GET") return json(await adminAudit(env, url, session));
  if (path === "/api/admin/export" && method === "GET") return adminExport(request, env, url);
  if (path === "/api/admin/bot/connect" && method === "POST") return adminBotConnect(request, env);
  if (path === "/api/admin/bot/profile" && method === "POST") return adminBotProfile(request, env);
  if (path === "/api/admin/bot/profile/live" && method === "GET") return adminBotProfileLive(env);
  if (path === "/api/admin/bot/photo" && method === "GET") return adminBotPhoto(request, env);
  if (path === "/api/admin/bot/photo/file" && method === "GET") return adminBotPhotoFile(request, env);
  if (path === "/api/admin/business" && method === "GET") return json(await adminBusiness(env));
  if (path === "/api/admin/business/refresh" && method === "POST") {
    return json(await refreshBusinessConnections(env));
  }
  if (path === "/api/admin/profiles" && method === "GET") return json(await adminProfiles(env));
  if (path.startsWith("/api/admin/main-bot-users")) {
    if (!isAdmin) throw new ApiError(403, "مدیریت کاربران ربات اصلی فقط برای نقش مدیر مجاز است.");
    if (path === "/api/admin/main-bot-users" && method === "GET") return json(await adminMainBotUsers(env));
    if (path === "/api/admin/main-bot-users" && method === "POST") return json(await adminMainBotUserAdd(request, env));
    if ((match = path.match(/^\/api\/admin\/main-bot-users\/(-?\d{1,20})$/)) && method === "DELETE") return json(await adminMainBotUserRemove(env, match[1]));
    // Group chats have a negative id; accepting only digits made every save
    // for a group user answer 404 even though the add route accepted it.
    if ((match = path.match(/^\/api\/admin\/main-bot-users\/(-?\d{1,20})\/settings$/)) && method === "POST") return json(await adminMainBotUserSettings(request, env, match[1]));
  }
  if ((match = path.match(/^\/api\/admin\/profiles\/([^/]{3,120})\/state$/)) && method === "POST") {
    return json(await adminProfileState(request, env, decodeURIComponent(match[1])));
  }
  if (path === "/api/admin/bots" && method === "GET") return json(await botList(env, url.origin));
  if (path === "/api/admin/bots" && method === "POST") return json(await botAdd(request, env));
  if ((match = path.match(/^\/api\/admin\/bots\/([A-Za-z0-9_-]{3,40})\/(connect|disable)$/))) {
    if (method === "POST") return json(await botAction(request, env, match[1], match[2]));
  }
  if ((match = path.match(/^\/api\/admin\/bots\/([A-Za-z0-9_-]{3,40})\/promote$/))) {
    if (method === "POST") return json(await botPromote(request, env, match[1]));
  }
  if ((match = path.match(/^\/api\/admin\/bots\/([A-Za-z0-9_-]{3,40})$/))) {
    if (method === "DELETE") return json(await botRemove(request, env, match[1]));
  }

  if (path === "/api/admin/chats" && method === "GET") {
    return json(await adminChats(env, String(url.searchParams.get("botId") || "main"), url));
  }
  if (path === "/api/admin/chats/cleanup" && method === "POST") {
    return json(await adminChatCleanup(request, env));
  }
  if ((match = path.match(/^\/api\/admin\/chats\/(-?\d{3,20})\/(keep|leave|delete)$/))) {
    if (method === "POST" || method === "DELETE") {
      return json(await adminChatAction(request, env, match[1], match[2]));
    }
  }
  if (path === "/api/admin/subscriptions" && method === "GET") {
    return json(await adminSubscriptions(env));
  }
  if ((match = path.match(/^\/api\/admin\/customers\/(\d+)\/subscription$/)) && method === "POST") {
    if (!isAdmin) throw new ApiError(403, "مدیریت اشتراک فقط برای نقش مدیر مجاز است.");
    return json(await adminSubscriptionAction(request, env, Number(match[1])));
  }
  throw new ApiError(404, "مسیر پیدا نشد.");
}

const EXPIRED_PORTAL_PATHS = [
  "/api/portal/overview",
  "/api/portal/billing",
  "/api/portal/account",
  "/api/portal/export",
  "/api/portal/logout",
];

function portalPathAllowed(path) {
  return EXPIRED_PORTAL_PATHS.some((allowed) => path === allowed || path.startsWith(`${allowed}/`));
}

async function handlePortalApi(request, env, url, session) {
  const method = request.method.toUpperCase();
  const path = url.pathname;
  let match;
  const role = session.operator?.role || "owner";
  if (role === "viewer" && method !== "GET" && method !== "HEAD") {
    throw new ApiError(403, "این حساب فقط اجازهٔ مشاهده دارد.");
  }
  if (session.expired && !portalPathAllowed(path)) {
    throw new ApiError(402, "اشتراک شما به پایان رسیده است؛ برای ادامه، از بخش «اشتراک و پرداخت» تمدید کنید.");
  }
  if (path === "/api/portal/overview" && method === "GET") return json(await portalOverview(env, session, url.origin));
  if (path === "/api/portal/billing" && method === "GET") return json(await portalBilling(env, session, url.origin));
  if (path === "/api/portal/billing/invoice" && method === "POST") {
    requirePortalOwner(session);
    return json(await portalInvoiceCreate(request, env, session));
  }
  if (path === "/api/portal/billing/proof" && method === "POST") {
    requirePortalOwner(session);
    return json(await portalInvoiceProof(request, env, session));
  }
  if (path === "/api/portal/billing/checkout" && method === "POST") {
    requirePortalOwner(session);
    return json(await portalCheckout(request, env, session, url));
  }
  if (path === "/api/portal/billing/coin" && method === "POST") {
    requirePortalOwner(session);
    return json(await portalCoinSubscribe(request, env, session));
  }
  if (path === "/api/portal/account" && method === "PUT") {
    return json(await portalSaveAccount(request, env, session));
  }
  if (path === "/api/portal/account/username" && method === "PUT") {
    return portalChangeUsername(request, env, session);
  }
  if (path === "/api/portal/account/password" && method === "PUT") {
    // The handler answers with its own Response because a password change also
    // has to set a fresh cookie for the tab that made the request.
    return portalChangePassword(request, env, session);
  }
  if (path === "/api/portal/account/delete" && method === "POST") {
    return portalDeleteAccount(request, env, session);
  }
  if (path === "/api/portal/export" && method === "GET") {
    return portalExport(request, env, session, url);
  }
  if (path === "/api/portal/operators") {
    if (method === "GET") return json(await portalOperators(env, session));
    if (method === "POST") return json(await portalOperatorSave(request, env, session));
  }
  if ((match = path.match(/^\/api\/portal\/operators\/(\d+)$/)) && method === "DELETE") {
    return json(await portalOperatorDelete(request, env, session, Number(match[1])));
  }
  if (path === "/api/portal/clients") {
    if (method === "GET") return json(await portalClients(env, session));
    if (method === "POST") return json(await portalClientSave(request, env, session));
  }
  if ((match = path.match(/^\/api\/portal\/clients\/(\d+)$/)) && method === "DELETE") {
    return json(await portalClientDelete(request, env, session, Number(match[1])));
  }
  if (path === "/api/portal/bots/test" && method === "POST") {
    return json(await portalBotTest(request, env, session));
  }
  if ((match = path.match(/^\/api\/portal\/bots\/([A-Za-z0-9_-]{3,40})\/setup$/)) && method === "GET") {
    return json(await portalBotSetup(env, session, match[1], url.origin));
  }
  if (path === "/api/portal/rules/pack" && method === "POST") {
    return json(await portalRulePack(request, env, session));
  }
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
  if ((match = path.match(/^\/api\/portal\/conversations\/(-?\d+)\/avatar$/)) && method === "GET") {
    const avatarChatId = Number(match[1]);
    const avatarBotId = String(url.searchParams.get("botId") || "").trim();
    const avatarContact = await env.DB.prepare(
      `SELECT * FROM contacts WHERE chat_id = ?
         AND (bot_id IN (SELECT id FROM bots WHERE customer_id = ?)
              OR business_connection_id IN (SELECT id FROM business_connections WHERE customer_id = ?))
       ${avatarBotId ? "AND bot_id = ?" : ""} LIMIT 1`
    )
      .bind(...(avatarBotId ? [avatarChatId, session.customerId, session.customerId, avatarBotId] : [avatarChatId, session.customerId, session.customerId]))
      .first();
    if (!avatarContact) throw new ApiError(404, "گفتگو پیدا نشد.");
    return contactAvatarResponse(env, avatarContact);
  }
  if (path === "/api/portal/chat-sessions" && method === "GET") {
    return json(await portalChatSessions(env, session, url));
  }
  if (path === "/api/portal/conversations" && method === "GET") {
    return json(await portalConversations(env, session, url));
  }
  if ((match = path.match(/^\/api\/portal\/conversations\/(-?\d+)\/messages$/)) && method === "GET") {
    return json(await portalMessages(env, session, Number(match[1]), url));
  }
  if ((match = path.match(/^\/api\/portal\/conversations\/(-?\d+)\/meta$/)) && method === "PUT") {
    return json(await portalContactMeta(request, env, session, Number(match[1])));
  }
  if ((match = path.match(/^\/api\/portal\/conversations\/(-?\d+)\/reply$/)) && method === "POST") {
    return json(await portalReply(request, env, session, Number(match[1])));
  }
  throw new ApiError(404, "مسیر پیدا نشد.");
}

/* ------------------------------------------------------------------ */
/* public API + webhook                                                */
/* ------------------------------------------------------------------ */

async function handleWebhook(request, env, secret, ctx = null) {
  // Telegram always echoes setWebhook's secret_token in this header, so a
  // request without it cannot be a real update: reject before touching D1.
  const headerSecret = request.headers.get("x-telegram-bot-api-secret-token");
  if (!headerSecret || !safeEqual(headerSecret, secret)) {
    return new Response("Unauthorized", { status: 401 });
  }
  // Settings are memoised per isolate (with an epoch stamp), so a burst of
  // updates does not scan the settings table once per message.
  const settings = await getSettingsCached(env);
  // Maintenance stops processing without unregistering the webhook: Telegram
  // gets a fast 200, so no update piles up as pending and nothing is lost in a
  // retry loop while the owner is working on the bot.
  if (String(settings.server_maintenance || "0") === "1") return json({ ok: true, paused: true });
  let botId = "main";
  let token = null;
  let touchBot = null;
  const isMain = Boolean(settings.webhook_secret) && safeEqual(secret, settings.webhook_secret);
  if (!isMain) {
    const row = await env.DB.prepare("SELECT id, token_enc FROM bots WHERE hook_secret = ?")
      .bind(secret)
      .first();
    if (!row) return new Response("Not found", { status: 404 });
    token = await openToken(env, row.token_enc);
    if (!token) return new Response("Not found", { status: 404 });
    botId = row.id;
    // Last-seen bookkeeping is not needed to route the update; it runs next
    // to the handler instead of delaying the reply to Telegram.
    touchBot = env.DB.prepare("UPDATE bots SET updated_at = ? WHERE id = ?")
      .bind(Date.now(), botId)
      .run()
      .catch(() => {});
  }
  let update;
  try {
    update = await request.json();
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }
  const processUpdate = async () => {
    try {
      await Promise.all([
        handleTelegramUpdate(env, update, { botId, token, origin: new URL(request.url).origin }),
        touchBot || Promise.resolve(),
      ]);
    } catch (error) {
      // Telegram retries an update only when the webhook itself fails, but the
      // duplicate guard would then drop it. Freeing the id lets the retry do
      // the work instead of losing the customer's message.
      if (update.update_id != null) {
        await env.DB.prepare("DELETE FROM processed_updates WHERE update_id = ?")
          .bind(update.update_id)
          .run()
          .catch(() => {});
      }
      await logAudit(env, "webhook.error", String(error?.message || error), "telegram");
    }
  };
  // Answering Telegram before the rules run keeps the webhook quick, so a slow
  // D1 query never becomes a Telegram timeout and a resent update. Workers keep
  // the request alive through waitUntil; the plain node runtime used by the
  // local preview has none and simply waits, which keeps it deterministic.
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(processUpdate());
    return json({ ok: true });
  }
  await processUpdate();
  return json({ ok: true });
}

async function publicConfigPayload(env) {
  const settings = await getSettingsCached(env);
  // One settings read answers both "is a token set" and the landing switches;
  // the two status probes share a single round-trip.
  const tokenConfigured = Boolean(
    String(settings.main_bot_token || "").trim() || String(env.TELEGRAM_BOT_TOKEN || "").trim()
  );
  // Single source of truth: the main bot lives in settings/env (main_bot_token /
  // TELEGRAM_BOT_TOKEN) and is never a row in the bots table (promote deletes
  // the duplicate). Extra bots live in the bots table. botsOnline therefore
  // counts the main bot when its token is configured, plus online extras.
  const [business, extraBotsOnline] = await env.DB.batch([
    env.DB.prepare("SELECT 1 AS ok FROM business_connections WHERE is_enabled = 1 LIMIT 1"),
    env.DB.prepare("SELECT COUNT(*) AS c FROM bots WHERE status = 'online'"),
  ]);
  const extraOnline = Number((extraBotsOnline.results || [])[0]?.c || 0);
  return {
    brand: settings.site_brand || "منشی",
    botUsername: settings.bot_username || "",
    tokenConfigured,
    businessConnected: tokenConfigured && Boolean((business.results || [])[0]),
    botsOnline: (tokenConfigured ? 1 : 0) + extraOnline,
    secretary: settings.secretary_enabled === "1",
    demoMode: String(env.DEMO_MODE || "").trim() === "1",
    site: sitePublicSettings(settings),
  };
}

async function handleApi(request, env, url, ctx) {
  await ensureSchema(env);
  const method = request.method.toUpperCase();
  const path = url.pathname;

  // سلف‌بات: موتور پایتون با ENGINE_TOKEN به صف کارها وصل می‌شود و پنل مالک
  // با نشست پنل مادر. هیچ مسیر مشتری/مستأجر در این بخش وجود ندارد.
  if (path.startsWith("/api/selfbot/")) {
    await ensureSelfBotSchema(env);
    const engineRoute = path.startsWith("/api/selfbot/engine/");
    const session = engineRoute ? null : await isAuthed(request, env);
    if (!engineRoute && !session) {
      return json({ error: "unauthorized", message: "ابتدا وارد شوید." }, 401);
    }
    if (!engineRoute && method !== "GET" && method !== "HEAD") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) return json({ error: "forbidden_origin" }, 403);
    }
    return handleSelfBotRequest(request, env, url, { isOwner: Boolean(session) });
  }

  if (path === "/api/public/config" && method === "GET") {
    if (ctx?.waitUntil) ctx.waitUntil(maybeUpdateBioClock(env));
    else maybeUpdateBioClock(env).catch(() => {});
    // The landing strip must never fail because of an optional cache layer.
    try {
      return await edgeCachedJson(env, request, ctx, 30, () => publicConfigPayload(env));
    } catch (error) {
      console.error("public config failed:", error?.message || error);
      return json(await publicConfigPayload(env), 200, { "cache-control": "no-store" });
    }
  }

  if (path === "/api/public/gift" && method === "POST") return json(await giftLookup(request, env, url));

  if (path === "/api/public/plans" && method === "GET") {
    try {
      return await edgeCachedJson(env, request, ctx, 60, () => publicPlans(env));
    } catch (error) {
      console.error("public plans failed:", error?.message || error);
      return json(await publicPlans(env), 200, { "cache-control": "no-store" });
    }
  }
  if (path === "/api/billing/callback" && method === "GET") {
    return billingCallback(request, env, url);
  }
  if (path === "/api/site/hit" && method === "POST") return trackSiteHit(request, env, url, ctx);
  if (path === "/api/site/lead" && method === "POST") return createSiteLead(request, env, url);
  if (path === "/api/site/signup" && method === "POST") return json(await siteSignup(request, env, url));

  if (path === "/api/auth/login" && method === "POST") return handleLogin(request, env, url);
  if (path === "/api/auth/session" && method === "GET") return handleSession(request, env);
  if (path === "/api/portal/login" && method === "POST") return handlePortalLogin(request, env, url);
  if (path === "/api/portal/auth/forgot" && method === "POST") return json(await portalForgotPassword(request, env));
  if (path === "/api/portal/auth/reset" && method === "POST") return json(await portalResetPassword(request, env));
  if (path === "/api/portal/session" && method === "GET") return handlePortalSession(request, env);
  if (path === "/api/portal/logout" && method === "POST") {
    return json({ ok: true }, 200, {
      "set-cookie": `${PORTAL_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    });
  }
  if (path === "/api/auth/logout" && method === "POST") {
    const logoutSession = await isAuthed(request, env);
    if (logoutSession) {
      await saveSettings(env, { session_epoch: randomHex(12) });
      await logAudit(env, "auth.logout", "خروج از پنل", clientIp(request), logoutSession.user || "admin");
    }
    return json({ ok: true }, 200, {
      "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    });
  }

  const webhookMatch = path.match(/^\/api\/tg\/([A-Za-z0-9_-]{8,128})$/);
  if (webhookMatch && method === "POST") return handleWebhook(request, env, webhookMatch[1], ctx);

  if (path.startsWith("/api/portal/")) {
    const session = await portalAuthed(request, env);
    if (!session) {
      return json({ error: "unauthorized", message: "ابتدا وارد پنل مشتری شوید." }, 401);
    }
    if (method !== "GET" && method !== "HEAD") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) return json({ error: "forbidden_origin" }, 403);
    }
    // Sites preview has no cron, so reminders and weekly reports also run while a
    // customer has the portal open (the job itself is throttled to once/hour).
    if (method === "GET") {
      const billing = runBillingJobs(env).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(billing);
      else await billing;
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
    if (method === "GET") {
      const billing = runBillingJobs(env).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(billing);
      else await billing;
    }
    // Subscription expiry, follow-ups, digests and the daily cleanup also run
    // here so hosts without a cron trigger still enforce the plan.
    maybeUpdateBioClock(env).catch(() => {});
    const featureSweep = runFeatureJobs(env).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(featureSweep);
    else await featureSweep;
    return handleAdminApi(request, env, url, session, ctx);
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
  // The self-bot dashboard is its own page; link it from the secret panel only.
  const html = (await asset.text()).replace(
    "{{SELFBOT_LINK}}",
    `/p/${encodeURIComponent((env.PANEL_SECRET || "").trim())}/selfbot`
  );
  return new Response(html, { status: 200, headers });
}

async function serveSelfBotPanel(request, env) {
  const assetUrl = new URL(request.url);
  assetUrl.pathname = "/selfbot.html";
  assetUrl.search = "";
  const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
  if (!asset.ok) {
    return new Response("پنل سلف‌بات ساخته نشده است. ابتدا build بگیرید.", { status: 503 });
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


async function checkCustomerBotsHealth(env) {
  const settings = await getSettings(env);
  const adminId = Number(settings.admin_chat_id || 0);
  const alertToken = await resolveMainBotToken(env);
  const { results } = await env.DB.prepare("SELECT * FROM bots ORDER BY created_at").all();
  const rows = results || [];
  const now = Date.now();
  for (const row of rows) {
    const botId = String(row.id || "");
    if (!botId) continue;
    const token = await openToken(env, row.token_enc).catch(() => null);
    let health;
    if (!token) {
      health = {
        checked: false,
        configured: false,
        tokenInvalid: true,
        stale: false,
        issue: "token_unreadable",
        error: "",
        lastError: "توکن این ربات قابل خواندن نیست.",
        pending: 0,
      };
    } else {
      health = await webhookHealth(env, token, row.hook_secret).catch((error) => ({
        checked: false,
        configured: false,
        tokenInvalid: false,
        stale: true,
        issue: "check_failed",
        error: String(error?.message || error).slice(0, 300),
        lastError: String(error?.message || error).slice(0, 300),
        pending: 0,
      }));
    }
    const tokenInvalid = Boolean(health.tokenInvalid) || !token;
    const stale = Boolean(health.stale) || Boolean(health.issue);
    const pending = Number(health.pending || 0);
    const problem =
      tokenInvalid ||
      stale ||
      pending > HEALTH_PENDING_BACKLOG_THRESHOLD;
    const lastError = String(health.lastError || health.error || health.issue || "").slice(0, 300);
    if (String(row.last_error || "") !== lastError) {
      await env.DB.prepare("UPDATE bots SET last_error = ?, updated_at = ? WHERE id = ?")
        .bind(lastError, now, botId)
        .run()
        .catch(() => {});
    }
    if (!problem) {
      if (Number(row.health_alerted_at || 0) !== 0) {
        await env.DB.prepare("UPDATE bots SET health_alerted_at = 0 WHERE id = ?")
          .bind(botId)
          .run()
          .catch(() => {});
      }
      continue;
    }
    const lastAlerted = Number(row.health_alerted_at || 0);
    if (now - lastAlerted < HEALTH_ALERT_COOLDOWN_MS) continue;
    if (adminId && alertToken) {
      const label = row.username ? "@" + String(row.username) : String(row.label || botId);
      const text =
        "⚠️ سلامت ربات مشتری\n" +
        "ربات: " + label + "\n" +
        "توکن: " + (tokenInvalid ? "نامعتبر/خوانده‌نشده" : "معتبر") + "\n" +
        "وبهوک: " + (health.configured ? "ثبت شده" : "ثبت نشده/خطا") + "\n" +
        "مشکل: " + (lastError || "نامشخص") + "\n" +
        "pending: " + pending;
      try {
        await tg(env, "sendMessage", { chat_id: adminId, text }, alertToken);
      } catch {}
    }
    await env.DB.prepare("UPDATE bots SET health_alerted_at = ? WHERE id = ?")
      .bind(now, botId)
      .run()
      .catch(() => {});
    await logAudit(env, "bot.customer_health", botId + " " + lastError, "cron").catch(() => {});
  }
  return { ok: true, checked: rows.length };
}

async function checkBotHealth(env) {
  const settings = await getSettings(env);
  const token = await resolveMainBotToken(env);
  const hookSecret = String(settings.webhook_secret || "").trim();
  const adminId = Number(settings.admin_chat_id || 0);
  const now = Date.now();
  const pendingThreshold = HEALTH_PENDING_BACKLOG_THRESHOLD;

  let status = "ok";
  let tokenInvalid = false;
  let webhookConfigured = false;
  let pending = 0;
  let lastError = "";
  let issue = "";
  let meOk = false;
  let meUsername = String(settings.bot_username || "").trim();
  let meId = String(settings.bot_health_me_id || "").trim();
  let meFirstName = String(settings.bot_health_me_first_name || "").trim();

  if (!token) {
    status = "degraded";
    issue = "missing_token";
    lastError = "توکن ربات اصلی تنظیم نشده است.";
  } else {
    const me = await tg(env, "getMe", {}, token);
    if (!me.ok) {
      status = "degraded";
      const error = String(me.description || "بررسی توکن با خطا روبه‌رو شد.").slice(0, 300);
      lastError = error;
      tokenInvalid =
        Number(me.code) === 401 ||
        Number(me.code) === 404 ||
        /unauthorized|not found/i.test(error);
      issue = tokenInvalid ? "invalid_token" : "check_failed";
    } else {
      meOk = true;
      meUsername = String(me.result?.username || meUsername).trim();
      meId = String(me.result?.id || meId).trim();
      meFirstName = String(me.result?.first_name || meFirstName).trim();
      const health = await webhookHealth(env, token, hookSecret);
      webhookConfigured = Boolean(health.checked && health.configured);
      pending = Number(health.pending || 0);
      lastError = String(health.lastError || health.error || "").slice(0, 300);
      issue = String(health.issue || "");

      // Auto-repair: a stale webhook (url mismatch / missing secret / 401) is
      // the most common silent-failure mode. Try to re-register it from the
      // saved public origin instead of only paging the admin. Throttled so we
      // do not hammer Telegram on every cron tick.
      const repairOrigin = String(settings.public_origin || "").trim().replace(/\/+$/, "");
      const lastRepairAt = Number(settings.bot_health_repaired_at || 0);
      const repairDue = !lastRepairAt || now - lastRepairAt > HEALTH_REPAIR_COOLDOWN_MS;
      let autoRepaired = false;
      if (health.stale && !health.tokenInvalid && hookSecret && repairOrigin && repairDue) {
        await saveSettings(env, { bot_health_repaired_at: String(now) });
        try {
          const webhook = await tg(
            env,
            "setWebhook",
            {
              url: `${repairOrigin}/api/tg/${hookSecret}`,
              secret_token: hookSecret,
              allowed_updates: ALLOWED_UPDATES,
              drop_pending_updates: false,
            },
            token
          );
          if (webhook.ok) {
            const me2 = await tg(env, "getMe", {}, token);
            const uname = me2.ok ? String(me2.result?.username || "").trim() : "";
            if (uname) {
              meUsername = uname;
              await saveSettings(env, { bot_username: uname });
            }
            const uid2 = me2.ok ? String(me2.result?.id || "").trim() : "";
            const fname2 = me2.ok ? String(me2.result?.first_name || "").trim() : "";
            if (uid2) meId = uid2;
            if (fname2) meFirstName = fname2;
            if (uid2 || fname2) {
              await saveSettings(env, {
                ...(uid2 ? { bot_health_me_id: uid2 } : {}),
                ...(fname2 ? { bot_health_me_first_name: fname2 } : {}),
              });
            }
            const recheck = await webhookHealth(env, token, hookSecret);
            webhookConfigured = Boolean(recheck.checked && recheck.configured);
            pending = Number(recheck.pending || 0);
            lastError = String(recheck.lastError || recheck.error || "").slice(0, 300);
            issue = String(recheck.issue || "");
            autoRepaired =
              !recheck.tokenInvalid &&
              !(recheck.stale || recheck.issue) &&
              !(pending > pendingThreshold);
            await logAudit(
              env,
              "bot.health.repair",
              autoRepaired ? "auto-repaired stale webhook" : `repair incomplete: ${lastError || issue}`,
              "cron"
            );
          } else {
            lastError = String(webhook.description || "setWebhook ناموفق بود.").slice(0, 300);
            await logAudit(env, "bot.health.repair", `setWebhook failed: ${lastError}`, "cron");
          }
        } catch (err) {
          await logAudit(env, "bot.health.repair", `error: ${String(err?.message || err).slice(0, 200)}`, "cron");
        }
      }

      if (health.tokenInvalid) {
        tokenInvalid = true;
        status = "degraded";
      } else if (autoRepaired) {
        status = "ok";
      } else if (health.stale || issue) {
        status = "degraded";
      } else if (pending > pendingThreshold) {
        status = "degraded";
        issue = "pending_backlog";
      }
    }
  }

  const previousStatus = String(settings.bot_health_status || "unknown");
  const lastAlerted = Number(settings.bot_health_alerted_at || 0);
  const cooldownMs = HEALTH_ALERT_COOLDOWN_MS;

  await saveSettings(env, {
    bot_health_status: status,
    bot_health_checked_at: String(now),
    bot_health_token_invalid: tokenInvalid ? "1" : "0",
    bot_health_webhook_configured: webhookConfigured ? "1" : "0",
    bot_health_pending: String(pending),
    bot_health_last_error: lastError,
    bot_health_issue: issue,
    bot_health_me_ok: meOk ? "1" : "0",
    bot_health_me_username: meUsername,
    bot_health_me_id: meId,
    bot_health_me_first_name: meFirstName,
  }, { reread: false });

  const becameUnhealthy = status !== "ok" && previousStatus === "ok";
  const stillUnhealthyDue = status !== "ok" && now - lastAlerted > cooldownMs;
  const recovered = status === "ok" && previousStatus !== "ok" && previousStatus !== "unknown";

  if (adminId && token && (becameUnhealthy || stillUnhealthyDue || recovered)) {
    const text =
      status !== "ok"
        ? `⚠️ نگهبان سلامت ربات
وضعیت: ${status}
توکن: ${tokenInvalid ? "نامعتبر" : "معتبر"}
وبهوک: ${webhookConfigured ? "ثبت شده" : "ثبت نشده/خطا"}
مشکل: ${lastError || issue || "نامشخص"}
pending: ${pending}`
        : "✅ ربات اصلی دوباره سالم شد (توکن و وبهوک OK).";
    try {
      await tg(env, "sendMessage", { chat_id: adminId, text }, token);
    } catch {}
    await saveSettings(env, { bot_health_alerted_at: String(now) });
  }

  await logAudit(env, "bot.health", `${status} tokenInvalid=${tokenInvalid} pending=${pending} issue=${issue}`, "cron");
}

// One snapshot feeds /healthz and the panel card, so the JSON probe and the
// dashboard can never disagree about whether the bot is healthy.
function healthSnapshot(settings, { d1Ok = true, tokenConfigured = false } = {}) {
  const checkedAt = Number(settings.bot_health_checked_at || 0);
  const status = String(settings.bot_health_status || "unknown");
  const overall =
    !d1Ok ? "degraded" : status === "ok" ? "ok" : status === "unknown" ? "unknown" : "degraded";
  return {
    status: overall,
    d1: d1Ok,
    tokenConfigured,
    tokenInvalid: String(settings.bot_health_token_invalid || "") === "1",
    webhookConfigured: String(settings.bot_health_webhook_configured || "") === "1",
    webhookPending: Number(settings.bot_health_pending || 0),
    lastError: String(settings.bot_health_last_error || "").slice(0, 300),
    issue: String(settings.bot_health_issue || ""),
    checkedAt: checkedAt || null,
    botUsername: String(settings.bot_username || ""),
    botId: String(settings.bot_health_me_id || ""),
    botFirstName: String(settings.bot_health_me_first_name || ""),
  };
}

/* ------------------------------------------------------------------ */
/* daily D1 backup                                                     */
/* ------------------------------------------------------------------ */
/* D1 has Time Travel, but it only covers 30 days and it lives on the
   same platform. Once a day the cron writes a plain SQL file to the R2
   bucket in the BACKUPS binding, so a bad deploy, a bulk delete or a
   broken migration can be undone with one `wrangler d1 execute --file`.
   The file is self-contained: it creates no schema (ensureSchema does
   that on boot), it just inserts every row. */
const BACKUP_PREFIX = "d1/sina_fxi/";
const BACKUP_PAGE = 400;
const BACKUP_DEFAULT_KEEP_DAYS = 14;
// D1 keeps its own bookkeeping tables; a restore must not touch them.
const BACKUP_TABLE_SKIP = /^(sqlite_|d1_|_cf_)/;

function backupSqlValue(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "bigint") return String(value);
  // A message can hold a line break. A literal one would split the INSERT
  // across lines, so control characters become char(n) parts and every row
  // stays on one line, which keeps the file safe for `wrangler d1 execute`.
  const text = String(value)
    .replace(/'/g, "''")
    .replace(/[\u0000-\u001f]/g, (ch) => `' || char(${ch.charCodeAt(0)}) || '`);
  return `'${text}'`;
}

async function buildBackupSql(env, day) {
  const { results: tableRows } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
  ).all();
  const tables = (tableRows || [])
    .map((row) => String(row.name || ""))
    .filter((name) => name && !BACKUP_TABLE_SKIP.test(name));
  const lines = [`-- monchi-bot backup ${day}`, "PRAGMA foreign_keys = OFF;"];
  let rows = 0;
  for (const table of tables) {
    let offset = 0;
    for (;;) {
      const page = await env.DB.prepare(`SELECT * FROM "${table}" LIMIT ? OFFSET ?`)
        .bind(BACKUP_PAGE, offset)
        .all();
      const batch = page.results || [];
      for (const row of batch) {
        const columns = Object.keys(row);
        lines.push(
          `INSERT OR REPLACE INTO "${table}" (${columns.map((name) => `"${name}"`).join(", ")}) ` +
            `VALUES (${columns.map((name) => backupSqlValue(row[name])).join(", ")});`
        );
        rows += 1;
      }
      if (batch.length < BACKUP_PAGE) break;
      offset += BACKUP_PAGE;
    }
  }
  return { sql: `${lines.join("\n")}\n`, tables: tables.length, rows };
}

// Until an R2 bucket is bound, the same file goes to the owner's chat as a
// document. That keeps a copy off the server on day one, and it needs no
// dashboard change because the admin chat id already exists.
async function sendBackupToTelegram(env, sql, day, adminId) {
  const token = await resolveMainBotToken(env);
  if (!token || !adminId) return false;
  const form = new FormData();
  form.append("chat_id", String(adminId));
  form.append("caption", `🗄 پشتیبان روزانه ${day}`);
  form.append("document", new Blob([sql], { type: "application/sql" }), `sina_fxi-${day}.sql`);
  const response = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
    method: "POST",
    body: form,
  });
  const data = await response.json().catch(() => null);
  return Boolean(data?.ok);
}

async function runDailyBackup(env) {
  const day = new Date().toISOString().slice(0, 10);
  const settings = await getSettings(env);
  if (String(settings.backup_last_day || "") === day) return { skipped: "done-today" };
  const hasBucket = Boolean(env.BACKUPS);
  try {
    const { sql, tables, rows } = await buildBackupSql(env, day);
    const key = `${BACKUP_PREFIX}${day}.sql`;
    let where = key;
    let removed = 0;
    if (hasBucket) {
      await env.BACKUPS.put(key, sql, { httpMetadata: { contentType: "application/sql; charset=utf-8" } });
      const keepDays = Math.max(
        3,
        Number(settings.backup_keep_days || BACKUP_DEFAULT_KEEP_DAYS) || BACKUP_DEFAULT_KEEP_DAYS
      );
      const cutoff = new Date(Date.now() - keepDays * 86400000).toISOString().slice(0, 10);
      const listed = await env.BACKUPS.list({ prefix: BACKUP_PREFIX });
      for (const object of listed?.objects || []) {
        const stamp = String(object.key || "").slice(BACKUP_PREFIX.length, BACKUP_PREFIX.length + 10);
        if (stamp && stamp < cutoff) {
          await env.BACKUPS.delete(object.key);
          removed += 1;
        }
      }
    } else {
      const adminId = Number(settings.admin_chat_id || 0);
      const sent = await sendBackupToTelegram(env, sql, day, adminId).catch(() => false);
      if (!sent) {
        await logAudit(env, "backup.failed", "نه باکت R2 وصل است و نه ارسال فایل به مدیر انجام شد.", "cron");
        return { error: "no destination" };
      }
      where = `telegram:${adminId}`;
    }
    await saveSettings(env, {
      backup_last_day: day,
      backup_last_at: String(Date.now()),
      backup_last_rows: String(rows),
      backup_last_key: where,
      backup_last_bytes: String(sql.length),
    });
    await logAudit(
      env,
      "backup.done",
      `${where} · ${tables} جدول · ${rows} ردیف · ${sql.length} بایت · ${removed} فایل قدیمی پاک شد`,
      "cron"
    );
    return { key: where, tables, rows, bytes: sql.length, removed };
  } catch (error) {
    await logAudit(env, "backup.failed", String(error?.message || error), "cron");
    return { error: String(error?.message || error) };
  }
}

async function healthzPayload(env) {
  const settings = await getSettingsCached(env);
  const token = await resolveMainBotToken(env);
  let d1Ok = false;
  try {
    await env.DB.prepare("SELECT 1").first();
    d1Ok = true;
  } catch {}
  return healthSnapshot(settings, { d1Ok, tokenConfigured: Boolean(token) });
}
export default {
  // Cloudflare Cron Trigger (see wrangler.jsonc). Freebuff Sites has no cron, so
  // the dashboard also refreshes a stale connection lazily in adminOverview.
  async scheduled(event, env) {
    const startedAt = Date.now();
    try {
      await ensureSchema(env);
      const settings = await getSettingsCached(env);
      const maintenance = String(settings.server_maintenance || "0") === "1";
      const outboundPaused = maintenance || String(settings.server_pause_outbound || "0") === "1";
      // The queue and the outbound retry replay run on every tick so messages
      // are not delayed. Every other job is heavy on D1, so it runs once per
      // HEAVY_JOB_INTERVAL_MS. Read straight from D1 (one row) so a value
      // written by another isolate is seen at once.
      const heavyRow = await env.DB.prepare(
        "SELECT value FROM settings WHERE key = 'server_heavy_at'"
      ).first();
      const heavyDue = startedAt - Number(heavyRow?.value || 0) >= HEAVY_JOB_INTERVAL_MS;
      // Independent jobs run together so one tick finishes sooner.
      const jobs = [];
      if (!maintenance) jobs.push(processPendingBroadcasts(env));
      if (heavyDue && !maintenance) {
        jobs.push(runBillingJobs(env));
        jobs.push(runFeatureJobs(env));
        jobs.push(refreshBusinessConnections(env, { notify: true }));
        jobs.push(updateBioClock(env).catch(() => {}));
      }
      // Replay outbound messages Telegram rejected transiently on an earlier tick.
      if (!outboundPaused) jobs.push(processOutboundRetries(env));
      if (heavyDue) {
        jobs.push(runDailyBackup(env));
        // Health stays on in maintenance so the panel keeps reporting live state.
        jobs.push(
          checkBotHealth(env).catch((error) =>
            logAudit(env, "bot.health_failed", String(error?.message || error), "cron")
          )
        );
        jobs.push(
          checkCustomerBotsHealth(env).catch((error) =>
            logAudit(env, "bot.customer_health_failed", String(error?.message || error), "cron")
          )
        );
      }
      await Promise.all(jobs);
      const doneAt = Date.now();
      const statusPatch = {
        server_cron_at: String(doneAt),
        server_cron_last_ms: String(doneAt - startedAt),
        ...(heavyDue
          ? { business_checked_at: String(doneAt), server_heavy_at: String(startedAt) }
          : {}),
      };
      // Only clear a stored cron error when one is there, so a normal tick
      // writes two rows instead of four.
      if (String(settings.server_cron_error || "")) statusPatch.server_cron_error = "";
      await saveSettings(env, statusPatch, { reread: false });
    } catch (error) {
      const message = String(error?.message || error).slice(0, 300);
      await logAudit(env, "business.check_failed", message, "cron");
      const failedAt = Date.now();
      await saveSettings(env, {
        server_cron_at: String(failedAt),
        server_cron_last_ms: String(failedAt - startedAt),
        server_cron_error: message,
      }, { reread: false }).catch(() => {});
    }
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/healthz" && (request.method === "GET" || request.method === "HEAD")) {
      return json(await healthzPayload(env));
    }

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
        const selfBotPath = `${panelPath}/selfbot`;
        if (path === selfBotPath || path === `${selfBotPath}/`) {
          return await serveSelfBotPanel(request, env);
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
        path === "/customer" ||
        path === "/selfbot.html" ||
        path === "/selfbot"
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

export { maybeUpdateBioClock, conciseText, isProtectedReply, clearRuntimeCaches, runtimeCacheStats, mediaReplyFor, mediaReplyPlan, replyButtonsFrom, editedNoticePlan, ensureContactShape };
