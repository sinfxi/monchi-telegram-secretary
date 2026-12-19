import "./admin.css";
import "./squish.css";
import { initSquish } from "./squish.js";
import { installLiquidSave, liquidNotifyToast } from "./liquidSave.js";

initSquish();

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const faNum = new Intl.NumberFormat("fa-IR");
const DAY_NAMES = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
const VIEW_TITLES = {
  dashboard: ["داشبورد", "نمای کلی ربات منشی"],
  server: ["وضعیت سرور", "پایش زنده و مدیریت سرور"],
  analytics: ["تحلیل", "آمار پیام‌ها، قواعد و خطاها در بازهٔ انتخابی"],
  secretary: ["حالت منشی", "ساعات کاری، سکوت و متن پاسخ‌ها"],
  rules: ["خودکارسازی", "قواعد پاسخ کلیدی"],
  inbox: ["گفتگوها", "پیام‌های مخاطبین"],
  contacts: ["مخاطبین", "افرادی که با ربات صحبت کرده‌اند"],
  events: ["رویدادها", "تاریخچهٔ کامل عملیات و خطاها"],
  users: ["کاربران", "حساب‌ها، نقش‌ها و دسترسی پنل"],
  customers: ["مشتریان", "حساب‌های اشتراکی، پلن‌ها و درآمد"],
  receipts: ["رسیدها", "عکس‌های رسید مشتریان و تأیید پرداخت"],
  botusers: ["همهٔ کاربران ربات", "کاربران تلگرام، پیام‌ها و رسیدها"],
  bot: ["ربات و اتصال", "وبهوک، پروفایل و ارسال گروهی"],
  profiles: ["پروفایل‌ها", "چند اتصال مجاز، وضعیت و تنظیمات هر پروفایل"],
  bots: ["ساخت ربات", "توکن بدهید، ربات آنلاین می‌شود"],
  site: ["مدیریت سایت", "محتوا، سئو، آمار و سرنخ‌ها"],
};
const AUDIT_LABELS = {
  "auth.login": "ورود موفق",
  "auth.failed": "تلاش ناموفق ورود",
  "settings.update": "تغییر تنظیمات",
  "rule.create": "ساخت قاعده",
  "rule.update": "ویرایش قاعده",
  "rule.delete": "حذف قاعده",
  "message.reply": "پاسخ دستی",
  "contact.block": "مسدودسازی مخاطب",
  "contact.unblock": "رفع مسدودی",
  broadcast: "ارسال گروهی",
  "bot.connect": "اتصال ربات",
  "bot.profile": "به‌روزرسانی پروفایل",
  "bot.command": "دستور تلگرام",
  "webhook.error": "خطای وبهوک",
  "business.connected": "اتصال Business",
  "business.disabled": "قطع اتصال Business",
  "business.no_reply": "پیام بدون اجازه پاسخ",
  "business.update": "به‌روزرسانی پیام Business",
  "business.profile": "تغییر وضعیت پروفایل اتصال",
  "contact.meta": "برچسب و یادداشت مخاطب",
  "contact.delete": "حذف مخاطب",
  "template.create": "ساخت قالب پاسخ",
  "template.use": "استفاده از قالب پاسخ",
  "template.update": "ویرایش قالب پاسخ",
  "template.delete": "حذف قالب پاسخ",
  "broadcast.schedule": "زمان‌بندی ارسال گروهی",
  "broadcast.cancel": "لغو ارسال زمان‌بندی‌شده",
  "broadcast.sent": "ارسال زمان‌بندی‌شده انجام شد",
  "broadcast.failed": "ارسال زمان‌بندی‌شده شکست خورد",
  "broadcast.retry": "ارسال زمان‌بندی‌شدهٔ گیرکرده دوباره در صف قرار گرفت",
  "user.create": "ساخت کاربر پنل",
  "user.update": "ویرایش کاربر پنل",
  "user.delete": "حذف کاربر پنل",
  "auth.logout": "خروج از پنل",
  "analytics.export": "خروجی آمار",
  "site.update": "تغییر تنظیمات سایت",
  "site.lead": "سرنخ تازه از سایت",
  "site.lead_update": "به‌روزرسانی سرنخ",
  "site.lead_delete": "حذف سرنخ",
  "site.leads_export": "خروجی سرنخ‌ها",
  "server.check": "بررسی دستی سرور",
  "cache.clear": "پاک‌کردن کش",
};
const ROLE_LABELS = { admin: "مدیر", operator: "اپراتور", viewer: "فقط‌خواندنی" };

const state = {
  loggedIn: false,
  settings: null,
  aiTokens: null,
  overview: null,
  server: null,
  rules: [],
  conversations: [],
  contacts: [],
  activeContact: null,
  view: "dashboard",
  webhookUrl: "",
  business: null,
  profiles: null,
  dashboardResult: null,
  bots: null,
  mainUsers: [],
  convQuery: "",
  chatQuery: "",
  chatOffset: 0,
  chatSearchTimer: null,
  refreshing: false,
  templates: [],
  broadcasts: [],
  users: [],
  customers: [],
  receipts: [],
  botUsers: null,
  botUserQuery: "",
  botUserStatus: "",
  portalPath: "",
  role: "",
  user: "",
  eventQuery: "",
  eventAction: "",
  eventBefore: 0,
  events: [],
  analytics: null,
  analyticsFrom: "",
  analyticsTo: "",
  site: null,
  siteSlides: [],
  discounts: [],
  leads: [],
  leadCounts: null,
  leadQuery: "",
  leadStatus: "",
  selectedContacts: new Set(),
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function formatNumber(value) {
  return faNum.format(Number(value) || 0);
}

function timeZone() {
  return state.settings?.timezone || "Asia/Tehran";
}

function formatDate(ms) {
  const value = Number(ms);
  if (!value) return "—";
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: timeZone(),
    }).format(new Date(value));
  } catch {
    return new Date(value).toLocaleString("fa-IR");
  }
}

function relativeTime(ms) {
  const value = Number(ms);
  if (!value) return "—";
  const diff = Date.now() - value;
  if (diff < 60_000) return "همین حالا";
  if (diff < 3600_000) return `${formatNumber(Math.floor(diff / 60_000))} دقیقه پیش`;
  if (diff < 86400_000) return `${formatNumber(Math.floor(diff / 3600_000))} ساعت پیش`;
  if (diff < 7 * 86400_000) return `${formatNumber(Math.floor(diff / 86400_000))} روز پیش`;
  return formatDate(value);
}

function weekdayLabel(date) {
  try {
    return new Intl.DateTimeFormat("fa-IR", { weekday: "short", timeZone: "UTC" }).format(
      new Date(`${date}T12:00:00Z`)
    );
  } catch {
    return date;
  }
}

function initials(name) {
  return esc(String(name || "؟").trim().charAt(0) || "؟");
}

// Contact avatars: the initial letter stays as a fallback and is covered by
// the Telegram profile photo when the worker can fetch one. A failed load is
// remembered so the same missing photo is not requested again this session.
const failedAvatars = new Set();
function contactAvatar(chatId, name) {
  const id = Number(chatId);
  const fallback = `<span class="avatar">${initials(name)}</span>`;
  if (!Number.isFinite(id) || failedAvatars.has(id)) return fallback;
  return `<span class="avatar avatar-photo"><span class="avatar-txt">${initials(name)}</span><img src="/api/admin/contacts/${id}/avatar" alt="" loading="lazy" decoding="async" data-contact-avatar="${id}" /></span>`;
}
document.addEventListener(
  "error",
  (event) => {
    const img = event.target;
    if (!img || img.tagName !== "IMG" || !img.dataset.contactAvatar) return;
    failedAvatars.add(Number(img.dataset.contactAvatar));
    img.remove();
  },
  true
);

function setSwitch(element, on) {
  if (!element) return;
  element.setAttribute("aria-pressed", String(!!on));
  element.setAttribute("aria-checked", String(!!on));
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/ـ/g, "")
    .replace(/[\u064b-\u065f\u0670]/g, "")
    .replace(/[\u200c\u200f\u200e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// 0 means no match, otherwise how many keywords matched. The panel mirrors the
// bot so its preview never promises a reply the bot would not send.
function ruleMatchScore(text, rule) {
  const keywords = parseJson(rule.keywords, []);
  if (!Array.isArray(keywords)) return 0;
  const patterns = keywords.map((keyword) => String(keyword || "").trim()).filter(Boolean);
  if (!patterns.length) return 0;
  if (rule.match_type === "regex") {
    const hit = patterns.find((pattern) => {
      try {
        return new RegExp(pattern, "iu").test(String(text || ""));
      } catch {
        return false;
      }
    });
    return hit ? 1 : 0;
  }
  const haystack = normalizeText(text);
  const needles = patterns.map(normalizeText).filter(Boolean);
  if (!needles.length) return 0;
  if (rule.match_type === "exact") return needles.some((needle) => haystack === needle) ? 1 : 0;
  if (rule.match_type === "starts") return needles.some((needle) => haystack.startsWith(needle)) ? 1 : 0;
  if (rule.match_type === "all") {
    return needles.every((needle) => haystack.includes(needle)) ? needles.length : 0;
  }
  return needles.filter((needle) => haystack.includes(needle)).length;
}

function ruleMatches(text, rule) {
  return ruleMatchScore(text, rule) > 0;
}

function toast(message, type = "success") {
  liquidNotifyToast(type === "error" ? "error" : "ok");
  const wrap = $("#toast");
  const node = document.createElement("div");
  node.className = `toast ${type === "error" ? "error" : ""}`;
  node.textContent = message;
  wrap.appendChild(node);
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transform = "translateY(6px)";
    setTimeout(() => node.remove(), 220);
  }, 4200);
}

// In-flight dedup + short-lived GET cache to cut duplicate server hits.
const __adminApiCache = new Map();
const __adminApiInFlight = new Map();
function __adminCacheKey(path) { return `GET ${path}`; }

async function api(path, { method = "GET", body, cacheTtl = 0 } = {}) {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const key = `${method} ${path}`;
  // Only GETs are cacheable/dedupable; mutations must always reach the server.
  if (method === "GET" && __adminApiInFlight.has(key)) {
    return __adminApiInFlight.get(key);
  }
  if (method === "GET" && cacheTtl > 0) {
    const cached = __adminApiCache.get(key);
    if (cached && cached.exp > Date.now()) return cached.data;
  }
  const promise = (async () => {
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body && !isForm
        ? { "content-type": "application/json", accept: "application/json" }
        : { accept: "application/json" },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const ct = String(response.headers.get("content-type") || "");
    let data = {};
    try {
      data = ct.includes("application/json") ? await response.json() : { message: await response.text() };
    } catch {
      data = {};
    }
    if (response.status === 401 && path !== "/api/auth/login") {
      showLogin();
      throw new Error("نشست شما منقضی شده است. دوباره وارد شوید.");
    }
    if (!response.ok) {
      const error = new Error(data.message || data.error || "خطای سرور");
      error.status = response.status;
      throw error;
    }
    // Any successful mutation can change the lists we cache; drop it now so
    // the next load call reflects the save instead of a stale snapshot.
    if (method !== "GET") __adminApiCache.clear();
    if (method === "GET" && cacheTtl > 0) {
      __adminApiCache.set(key, { data, exp: Date.now() + cacheTtl });
    }
    return data;
  })();
  if (method === "GET") __adminApiInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (method === "GET") __adminApiInFlight.delete(key);
  }
}

/* ------------------------------------------------------------------ */
/* auth / boot                                                         */
/* ------------------------------------------------------------------ */

function showLogin() {
  state.loggedIn = false;
  $("#boot").classList.add("hidden");
  $("#panelView").classList.add("hidden");
  $("#loginView").classList.remove("hidden");
  document.title = "ورود · منشی";
  $("#loginError").textContent = "";
  setTimeout(() => $("#loginPassword")?.focus(), 60);
}

function applyRole() {
  const viewer = state.role === "viewer";
  const admin = state.role === "admin";
  $("#roleBanner")?.classList.toggle("hidden", !viewer);
  $("#navUsers")?.classList.toggle("hidden", !admin);
  $("#navCustomers")?.classList.toggle("hidden", !admin);
  $("#navReceipts")?.classList.toggle("hidden", !admin);
  $("#navBotUsers")?.classList.toggle("hidden", !admin);
  $("#navSite")?.classList.toggle("hidden", !admin);
  $("#navServer")?.classList.toggle("hidden", !admin);
  $$("[data-page='users']").forEach((page) => page.classList.toggle("hidden", !admin));
  $$("[data-page='customers']").forEach((page) => page.classList.toggle("hidden", !admin));
  $$("[data-page='receipts']").forEach((page) => page.classList.toggle("hidden", !admin));
  $$("[data-page='botusers']").forEach((page) => page.classList.toggle("hidden", !admin));
  $$("[data-page='site']").forEach((page) => page.classList.toggle("hidden", !admin));
  $$("[data-page='server']").forEach((page) => page.classList.toggle("hidden", !admin));
  $("#mainUsersCard")?.classList.toggle("hidden", !admin);
  if (!admin && ["site", "customers", "receipts", "botusers", "server"].includes(state.view)) switchView("dashboard");
}

async function startPanel() {
  state.loggedIn = true;
  $("#loginView").classList.add("hidden");
  $("#boot").classList.add("hidden");
  $("#panelView").classList.remove("hidden");
  applyRole();
  await Promise.all([loadOverview(), loadSettings(), loadRules(), loadTemplates()]);
  switchView("dashboard");
}

async function init() {
  fetch("/api/public/config")
    .then((response) => response.json())
    .then((config) => {
      if (config.demoMode) $("#demoHint")?.classList.remove("hidden");
    })
    .catch(() => {});
  try {
    const session = await api("/api/auth/session");
    if (!session.authenticated) throw new Error("unauthorized");
    state.role = session.role || "admin";
    state.user = session.user || "admin";
    state.portalPath = session.portalPath || "";
    await startPanel();
  } catch {
    showLogin();
  }
}

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#loginBtn");
  const password = $("#loginPassword").value;
  const username = $("#loginUsername").value.trim();
  $("#loginError").textContent = "";
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال بررسی…";
  try {
    const totp = ($("#loginTotp")?.value || "").trim();
    try {
      await api("/api/auth/login", { method: "POST", body: { username, password, totp } });
    } catch (err) {
      if (err && (err.code === "totp_required" || /دو مرحله/.test(err.message || ""))) {
        const field = $("#loginTotpField");
        if (field) field.hidden = false;
        $("#loginTotp")?.focus();
      }
      throw err;
    }
    const session = await api("/api/auth/session");
    state.role = session.role || "admin";
    state.user = session.user || "admin";
    state.portalPath = session.portalPath || "";
    $("#loginPassword").value = "";
    await startPanel();
  } catch (error) {
    $("#loginError").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "ورود امن";
  }
});


/* 2FA setup */
async function loadTwofaStatus() {
  try {
    const data = await api("/api/admin/2fa/status", { cacheTtl: 0 });
    const badge = $("#twofaBadge");
    if (badge) badge.textContent = data.enabled ? "فعال" : "غیرفعال";
    if ($("#twofaDisableBox")) $("#twofaDisableBox").hidden = !data.enabled;
    if ($("#twofaSetupBtn")) $("#twofaSetupBtn").hidden = Boolean(data.enabled);
  } catch (e) { /* ignore */ }
}
if ($("#twofaSetupBtn")) $("#twofaSetupBtn").addEventListener("click", async () => {
  try {
    const data = await api("/api/admin/2fa/setup", { method: "POST" });
    if ($("#twofaSecret")) $("#twofaSecret").textContent = data.secret || "";
    if ($("#twofaOtp")) $("#twofaOtp").textContent = data.otpauthUrl || "";
    if ($("#twofaSetupBox")) $("#twofaSetupBox").hidden = false;
  } catch (e) { if ($("#twofaError")) $("#twofaError").textContent = e.message || e; }
});
if ($("#twofaEnableBtn")) $("#twofaEnableBtn").addEventListener("click", async () => {
  try {
    await api("/api/admin/2fa/enable", { method: "POST", body: { code: ($("#twofaCode")?.value || "").trim() } });
    if ($("#twofaSetupBox")) $("#twofaSetupBox").hidden = true;
    await loadTwofaStatus();
  } catch (e) { if ($("#twofaError")) $("#twofaError").textContent = e.message || e; }
});
if ($("#twofaDisableBtn")) $("#twofaDisableBtn").addEventListener("click", async () => {
  try {
    await api("/api/admin/2fa/disable", { method: "POST", body: { code: ($("#twofaDisableCode")?.value || "").trim() } });
    await loadTwofaStatus();
  } catch (e) { if ($("#twofaError")) $("#twofaError").textContent = e.message || e; }
});

$("#logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {
    /* ignore */
  }
  state.settings = null;
  state.overview = null;
  showLogin();
});

/* ------------------------------------------------------------------ */
/* navigation                                                          */
/* ------------------------------------------------------------------ */

function setPageTitle(view) {
  const [title, subtitle] = VIEW_TITLES[view] || VIEW_TITLES.dashboard;
  $("#pageTitle").textContent = title;
  $("#pageSubtitle").textContent = subtitle;
  document.title = `${title} · منشی`;
}

/* ------------------------------------------------------------------ */
/* loading skeletons                                                   */
/* ------------------------------------------------------------------ */

const skLine = (width = "100%") => `<span class="sk sk-line" style="width:${width}"></span>`;

function skHead() {
  return (
    `<div class="sk-head">` +
    `<span class="sk sk-line sk-title"></span>` +
    `<span class="sk sk-line sk-sub"></span>` +
    `</div>`
  );
}

function skSettingRow() {
  return (
    `<div class="sk-setting">` +
    `<div class="sk-copy"><span class="sk sk-line"></span><span class="sk sk-line"></span></div>` +
    `<span class="sk sk-pill"></span>` +
    `</div>`
  );
}

function skSettings(count) {
  return Array.from({ length: count }, skSettingRow).join("");
}

function skFields(count) {
  return (
    `<div class="sk-grid">` +
    Array.from(
      { length: count },
      () =>
        `<div class="sk-field-wrap"><span class="sk sk-line sk-mini"></span><span class="sk sk-field"></span></div>`
    ).join("") +
    `</div>`
  );
}

function skTable(cols, rows) {
  return (
    `<div class="sk-table" style="--cols:${cols}">` +
    Array.from(
      { length: rows },
      () => `<div class="sk-tr">${Array.from({ length: cols }, () => skLine("80%")).join("")}</div>`
    ).join("") +
    `</div>`
  );
}

function skTextareas(rows) {
  return (
    `<div class="sk-rows">` +
    Array.from(
      { length: rows },
      () =>
        `<div class="sk-field-wrap"><span class="sk sk-line sk-mini"></span><span class="sk sk-field" style="height:64px"></span></div>`
    ).join("") +
    `</div>`
  );
}

function skCard(inner) {
  return `<div class="card sk-card">${skHead()}${inner}</div>`;
}

/* Each shape mirrors its real page: same cards, same order, same rows. */
const SKELETON_VIEWS = {
  secretary: () =>
    skCard(skSettings(3) + skFields(3)) +
    skCard(skSettings(7)) +
    skCard(skSettings(6)) +
    skCard(skFields(2) + skTable(4, 3)) +
    skCard(skTable(5, 3)) +
    skCard(skTable(6, 4)) +
    skCard(skSettings(8) + skFields(6)) +
    skCard(skTextareas(3)),
  dashboard: () =>
    `<div class="sk-tile-grid">` +
    Array.from(
      { length: 4 },
      () =>
        `<div class="card sk-card"><div class="sk-tile"><span class="sk sk-line sk-mini"></span><span class="sk sk-value"></span></div></div>`
    ).join("") +
    `</div>` +
    skCard(skTable(4, 5)) +
    skCard(skSettings(6)),
  rules: () => skCard(skTable(5, 6)),
  inbox: () => `<div class="sk-split">${skCard(skSettings(6))}${skCard(skTextareas(4))}</div>`,
  contacts: () => skCard(skTable(5, 7)),
  events: () => skCard(skSettings(8)),
  users: () => skCard(skTable(5, 4)),
  customers: () => skCard(skTable(5, 5)),
  bot: () => skCard(skSettings(4) + skFields(2)) + skCard(skTable(4, 3)),
  bots: () => skCard(skFields(2)) + skCard(skTable(4, 3)),
  site: () => skCard(skSettings(3) + skFields(3)) + skCard(skTable(4, 4)),
  server: () => skCard(skSettings(6)) + skCard(skTable(4, 4)),
};

function showPageSkeleton(page, view) {
  if (!page || page.querySelector(".page-skeleton")) return;
  const build = SKELETON_VIEWS[view] || SKELETON_VIEWS.dashboard;
  page.insertAdjacentHTML(
    "afterbegin",
    `<div class="page-skeleton" aria-hidden="true" aria-busy="true">${build()}</div>`
  );
  page.dataset.loading = "1";
}

function hidePageSkeleton(page) {
  if (!page) return;
  page.querySelector(".page-skeleton")?.remove();
  delete page.dataset.loading;
}

async function switchView(view) {
  state.view = view;
  if (view !== "server") stopServerAuto();
  $$(".nav-item").forEach((item) => item.classList.toggle("is-active", item.dataset.view === view));
  $$(".page").forEach((page) => page.classList.toggle("is-active", page.dataset.page === view));
  document.body.classList.remove("nav-open");
  setPageTitle(view);

  const page = $$(".page").find((item) => item.dataset.page === view);
  // The skeleton appears only when the request is actually slow, so a fast
  // panel does not flash. `?skeleton=1` pins it for design review.
  const forceSkeleton = new URLSearchParams(window.location.search).get("skeleton") === "1";
  if (forceSkeleton) showPageSkeleton(page, view);
  const skeletonTimer = forceSkeleton ? null : setTimeout(() => showPageSkeleton(page, view), 120);

  try {
    if (view === "dashboard") {
      await Promise.all([loadOverview(), loadAudit(), loadUsageStats(), loadConversions(), loadTwofaStatus(), loadPortalNotice()]);
    } else if (view === "server") {
      await loadServerPage();
      startServerAuto();
    } else if (view === "analytics") {
      await loadAnalytics();
    } else if (view === "secretary") {
      await loadSettings();
      await loadGiftCodes();
      await loadChats();
      await loadSubscriptions();
    } else if (view === "rules") {
      await loadRules();
    } else if (view === "inbox") {
      await loadConversations();
      if (state.activeContact) await loadMessages(state.activeContact.chatId, true);
    } else if (view === "contacts") {
      await loadContacts();
    } else if (view === "events") {
      await loadEvents();
    } else if (view === "users") {
      await loadUsers();
    } else if (view === "bot") {
      await loadBotPage();
    } else if (view === "profiles") {
      await loadProfiles();
    } else if (view === "bots") {
      await loadBots();
    } else if (view === "site") {
      await loadSitePage();
    } else if (view === "customers") {
      await loadCustomers();
    } else if (view === "receipts") {
      await loadReceipts();
    } else if (view === "botusers") {
      await loadBotUsers();
    }
  } catch (error) {
    toast(error.message, "error");
  } finally {
    if (skeletonTimer) clearTimeout(skeletonTimer);
    if (!forceSkeleton) hidePageSkeleton(page);
  }
}

$$(".nav-item").forEach((item) =>
  item.addEventListener("click", () => switchView(item.dataset.view))
);

$("#sidebarToggle").addEventListener("click", () => document.body.classList.toggle("nav-open"));
document.addEventListener("click", (event) => {
  if (document.body.classList.contains("nav-open") && !event.target.closest("#sidebar") && !event.target.closest("#sidebarToggle")) {
    document.body.classList.remove("nav-open");
  }
});

$("#refreshBtn").addEventListener("click", async () => {
  const icon = $("#refreshBtn svg");
  icon?.animate?.([{ transform: "rotate(0)" }, { transform: "rotate(360deg)" }], { duration: 500 });
  try {
    await Promise.all([loadOverview(), loadAudit()]);
    await switchView(state.view);
    toast("به‌روزرسانی شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

/* ------------------------------------------------------------------ */
/* dashboard                                                           */
/* ------------------------------------------------------------------ */

function updateChips() {
  const status = state.overview?.status;
  if (!status) return;
  const botChip = $("#chipBot");
  const secretaryChip = $("#chipSecretary");
  const hoursChip = $("#chipHours");

  botChip.className = `chip ${status.tokenConfigured ? "ok" : "warn"}`;
  botChip.innerHTML = `<span class="dot"></span> ${
    status.tokenConfigured ? (status.botUsername ? `@${esc(status.botUsername)}` : "توکن متصل") : "حالت آزمایشی"
  }`;

  secretaryChip.className = `chip ${status.secretary ? "ok" : "off"}`;
  secretaryChip.innerHTML = `<span class="dot"></span> ${status.secretary ? "منشی روشن" : "منشی خاموش"}`;

  const away = Number(status.awayUntil) > Date.now();
  hoursChip.className = `chip ${away ? "warn" : status.withinHours ? "ok" : "off"}`;
  hoursChip.innerHTML = `<span class="dot"></span> ${
    away ? "حالت سکوت" : status.withinHours ? "داخل ساعات کاری" : "خارج از ساعت"
  }`;
}

function renderOnboarding(data) {
  const card = $("#onboardingCard");
  if (!card) return;
  const status = data.status || {};
  const rules = Number(data.stats?.activeRules || 0);
  const tokenReady = Boolean(status.tokenConfigured) && !status.tokenInvalid;
  const webhookReady =
    Boolean(status.webhookRemote) || (Boolean(status.webhookConfigured) && !status.webhookStale);
  const steps = [
    {
      done: tokenReady,
      title: "اتصال ربات تلگرام",
      hint: "توکن BotFather را در بخش «ربات و اتصال» ثبت کنید.",
      label: "اتصال ربات",
      action: "go-view",
      view: "bot",
    },
    {
      done: tokenReady && webhookReady,
      waiting: !tokenReady,
      title: "ثبت وبهوک",
      hint: "تا وبهوک ثبت نشود پیام‌های تلگرام به منشی نمی‌رسند.",
      label: status.webhookStale ? "ثبت دوبارهٔ وبهوک" : "بررسی وبهوک",
      action: "dashboard-webhook",
    },
    {
      done: Boolean(status.businessConnected),
      waiting: !tokenReady,
      title: "اتصال حساب Business",
      hint: "حساب تلگرام Business را وصل کنید تا منشی پاسخ دهد.",
      label: "بررسی اتصال",
      action: "dashboard-business",
    },
    {
      done: Boolean(status.secretary),
      title: "روشن کردن حالت منشی",
      hint: "پاسخ خودکار فقط وقتی منشی روشن باشد ارسال می‌شود.",
      label: "روشن کردن",
      action: "onboarding-secretary",
    },
    {
      done: rules > 0,
      title: "ساخت اولین قاعدهٔ پاسخ",
      hint: "برای پاسخ خودکار به کلیدواژه‌ها حداقل یک قاعده بسازید.",
      label: "ساخت قاعده",
      action: "go-view",
      view: "rules",
    },
  ];
  const done = steps.filter((step) => step.done).length;
  card.classList.toggle("hidden", done === steps.length);
  $("#onboardingProgress").textContent = `${formatNumber(done)} از ${formatNumber(steps.length)}`;
  const bar = $("#onboardingBar");
  if (bar) bar.style.width = `${Math.round((done / steps.length) * 100)}%`;
  $("#onboardingList").innerHTML = steps
    .map((step) => {
      const attrs =
        step.action === "go-view"
          ? `data-action="go-view" data-view="${step.view}"`
          : `data-action="${step.action}"`;
      const trailing = step.done
        ? `<span class="onboarding-done">انجام شد</span>`
        : step.waiting
          ? `<span class="onboarding-wait">در انتظار اتصال ربات</span>`
          : `<button class="notice-btn" type="button" ${attrs}>${step.label}</button>`;
      return `<div class="onboarding-item ${step.done ? "is-done" : ""}">
        <span class="onboarding-check" aria-hidden="true">${step.done ? "✓" : ""}</span>
        <span class="onboarding-text"><strong>${step.title}</strong><small>${step.hint}</small></span>
        ${trailing}
      </div>`;
    })
    .join("");
}

function healthLabel(health) {
  if (!health || health.status === "unknown") return { text: "در انتظار بررسی", tone: "warn" };
  return health.status === "ok"
    ? { text: "سالم", tone: "ok" }
    : { text: "نیازمند بررسی", tone: "warn" };
}

function renderHealth(data) {
  const health = data.health || {};
  const outbound = data.outbound || {};
  const badge = $("#healthBadge");
  if (badge) {
    const label = healthLabel(health);
    badge.className = `badge ${label.tone}`;
    badge.textContent = label.text;
  }

  const probe = health.status === "ok" ? "سالم" : health.status === "unknown" ? "در انتظار بررسی" : "مشکل دارد";
  const rows = [
    ["/healthz", probe],
    ["دیتابیس D1", health.d1 ? "در دسترس" : "خطا در دسترسی"],
    ["آخرین بررسی", health.checkedAt ? relativeTime(health.checkedAt) : "انجام نشده"],
    [
      "توکن ربات",
      health.tokenInvalid ? "نامعتبر" : health.tokenConfigured ? "تنظیم شده" : "تنظیم نشده",
    ],
    [
      "وبهوک",
      health.tokenInvalid
        ? "بررسی نشد · توکن نامعتبر"
        : health.webhookConfigured
          ? "ثبت شده"
          : "ثبت نشده",
    ],
    ["آپدیت‌های در انتظار تلگرام", formatNumber(Number(health.webhookPending) || 0)],
  ];
  const list = $("#healthStatus");
  if (list)
    list.innerHTML = rows
      .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
      .join("");

  const queued = Number(outbound.pending || 0) + Number(outbound.sending || 0);
  const tiles = [
    {
      label: "در انتظار بازپخش",
      value: formatNumber(queued),
      hint: queued
        ? outbound.nextDueAt
          ? `تلاش بعدی ${relativeTime(outbound.nextDueAt)}`
          : "در حال ارسال"
        : "صف خالی است",
    },
    {
      label: "dead-letter هفتهٔ اخیر",
      value: formatNumber(Number(outbound.dead) || 0),
      hint: outbound.lastDeadAt ? `آخرین ${relativeTime(outbound.lastDeadAt)}` : "خطای بازپخش‌نشده‌ای نیست",
    },
    {
      label: "آخرین خطای سلامت",
      value: health.lastError || health.issue || "—",
      hint: health.checkedAt ? "از آخرین اجرای نگهبان" : "نگهبان هنوز اجرا نشده",
      wide: true,
    },
  ];
  const queue = $("#healthQueue");
  const dead = Number(outbound.dead) || 0;
  const deadActions = dead
    ? `<div class="health-actions">
          <button class="btn btn-soft" type="button" data-action="outbound-requeue">بازپخش دوبارهٔ ${formatNumber(dead)} پیام</button>
          <button class="btn btn-soft" type="button" data-action="outbound-clear">پاک‌کردن dead-letter</button>
        </div>`
    : "";
  if (queue)
    queue.innerHTML = tiles
      .map(
        (tile) => `<div class="health-tile ${tile.wide ? "is-wide" : ""}">
          <span>${tile.label}</span>
          <strong dir="auto">${esc(tile.value)}</strong>
          <small>${esc(tile.hint)}</small>
        </div>`
      )
      .join("") + deadActions;
}

function renderDashboard() {
  const data = state.overview;
  if (!data) return;
  const stats = data.stats;
  $("#statContacts").textContent = formatNumber(stats.contacts);
  $("#statContactsSub").textContent = `${formatNumber(stats.activeContacts)} فعال`;
  $("#statMessages").textContent = formatNumber(stats.incoming24h);
  $("#statMessagesSub").textContent = `کل: ${formatNumber(stats.messages)}`;
  $("#statAuto").textContent = formatNumber(stats.auto24h);
  $("#statAutoSub").textContent = `مجموع پاسخ قواعد: ${formatNumber(stats.ruleHits)}`;
  $("#statRules").textContent = formatNumber(stats.activeRules);

  const total = data.series.reduce((sum, item) => sum + Number(item.count || 0), 0);
  $("#chartTotal").textContent = `${formatNumber(total)} پیام`;
  const max = Math.max(1, ...data.series.map((item) => Number(item.count) || 0));
  $("#chart").innerHTML = data.series
    .map((item) => {
      const count = Number(item.count) || 0;
      const height = count === 0 ? 4 : Math.max(10, Math.round((count / max) * 118));
      return `<div class="chart-col">
        <span class="chart-value">${count ? formatNumber(count) : ""}</span>
        <div class="chart-bar ${count ? "" : "zero"}" style="height:${height}px"></div>
        <span class="chart-label">${weekdayLabel(item.date)}</span>
      </div>`;
    })
    .join("");

  const status = data.status;
  $("#demoWarning")?.classList.toggle("hidden", !status.demoMode);
  const away = Number(status.awayUntil) > Date.now();
  $("#systemStatus").innerHTML = [
    [
      "اتصال تلگرام",
      status.tokenInvalid
        ? "توکن نامعتبر · Unauthorized"
        : status.tokenConfigured
          ? (status.botUsername ? `@${esc(status.botUsername)}` : "توکن تنظیم شده")
          : "تنظیم نشده",
    ],
    [
      "وبهوک",
      status.webhookRemote
        ? "روی نسخهٔ اصلی"
        : status.tokenInvalid
        ? "بررسی نشد · توکن نامعتبر"
        : status.webhookStale
          ? "ثبت شده · نیازمند به‌روزرسانی"
          : status.webhookConfigured
            ? "ثبت شده"
            : status.webhookError
              ? "خطا در بررسی با تلگرام"
              : status.webhookSimulated
                ? "فقط محلی · بدون توکن"
                : "ثبت نشده",
    ],
    [
      "اتصال Business",
      status.tokenInvalid
        ? "در انتظار توکن معتبر"
        : !status.tokenConfigured
          ? "در انتظار توکن"
          : status.businessCheckError
            ? "خطا در بررسی"
        : status.businessConnected
          ? (status.businessAccount || "برقرار") + (status.businessCanReply ? " · اجازه پاسخ" : " · بدون اجازه پاسخ")
          : "برقرار نیست",
    ],
    ["حالت منشی", status.secretary ? "روشن" : "خاموش"],
    ["حالت سکوت", away ? `تا ${formatDate(Number(status.awayUntil))}` : "غیرفعال"],
    ["ساعات کاری", status.withinHours ? "باز" : "بسته"],
    ["منطقه زمانی", esc(status.timezone)],
  ]
    .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");

  const alertBox = $("#dashboardAlert");
  if (alertBox) {
    const blocks = [];
    if (status.webhookRemote) {
      blocks.push(`<div class="notice-block">
        <strong>وبهوک روی نسخهٔ اصلی ثبت شده است</strong>
        <span>این نسخه پشتیبان است و عمداً وبهوک را جابه‌جا نمی‌کند؛ فقط نسخهٔ اصلی پیام‌های تلگرام را دریافت می‌کند. برای مدیریت وبهوک از آدرس اصلی استفاده کنید.</span>
        <span class="notice-meta"><code dir="ltr">${esc(status.primaryOrigin || "PRIMARY_ORIGIN")}</code></span>
      </div>`);
    } else if (status.tokenInvalid) {
      blocks.push(`<div class="notice-block">
        <strong>توکن ربات معتبر نیست · Unauthorized</strong>
        <span>تلگرام درخواست‌های این ربات را رد می‌کند؛ تا توکن عوض نشود هیچ پیامی دریافت یا پاسخ داده نمی‌شود و ثبت وبهوک هم شکست می‌خورد.</span>
        ${status.webhookError ? `<span class="notice-meta">پاسخ تلگرام: <code dir="ltr">${esc(status.webhookError)}</code></span>` : ""}
        <span class="notice-meta">در BotFather → @${esc(status.botUsername || "ربات")} → API Token توکن را Revoke و توکن جدید را در Secrets با نام <code dir="ltr">TELEGRAM_BOT_TOKEN</code> ذخیره کنید، سپس اتصال را دوباره بزنید.</span>
      </div>`);
    } else if (status.webhookStale) {
      blocks.push(`<div class="notice-block">
        <strong>وبهوک تلگرام نیازمند به‌روزرسانی است</strong>
        <span>${webhookIssueReason(status)}</span>
        <span class="notice-meta">${formatNumber(Number(status.webhookPending) || 0)} به‌روزرسانی در انتظار پردازش</span>
        <div class="notice-actions"><button class="notice-btn" type="button" data-action="dashboard-webhook">ثبت دوبارهٔ وبهوک</button></div>
      </div>`);
    } else if (status.webhookError) {
      blocks.push(`<div class="notice-block">
        <strong>بررسی وبهوک با تلگرام ناموفق بود</strong>
        <span>وضعیت وبهوک قابل تأیید نیست؛ ممکن است مشکل شبکه یا پاسخ نامعتبر تلگرام باشد.</span>
        <span class="notice-meta">پاسخ تلگرام: <code dir="ltr">${esc(status.webhookError)}</code></span>
        <div class="notice-actions"><button class="notice-btn" type="button" data-action="dashboard-webhook">بررسی و ثبت دوبارهٔ وبهوک</button></div>
      </div>`);
    }
    for (const bot of status.botIssues || []) {
      const name = bot.username ? `@${bot.username}` : bot.label || bot.id;
      if (bot.tokenInvalid) {
        blocks.push(`<div class="notice-block">
          <strong>توکن ${esc(name)} معتبر نیست · Unauthorized</strong>
          <span>تلگرام توکن این ربات را رد می‌کند؛ تا توکن عوض نشود وبهوکی ثبت نمی‌شود و پیام‌ها دریافت نمی‌شوند.</span>
          ${bot.webhookError ? `<span class="notice-meta">پاسخ تلگرام: <code dir="ltr">${esc(bot.webhookError)}</code></span>` : ""}
        </div>`);
        continue;
      }
      if (!bot.webhookStale) continue;
      blocks.push(`<div class="notice-block">
        <strong>وبهوک ${esc(name)} نیازمند به‌روزرسانی است</strong>
        <span>${webhookIssueReason(bot)}</span>
        <span class="notice-meta">${formatNumber(Number(bot.webhookPending) || 0)} به‌روزرسانی در انتظار پردازش</span>
        <div class="notice-actions"><button class="notice-btn" type="button" data-action="bot-webhook-refresh" data-id="${esc(bot.id)}">ثبت دوبارهٔ وبهوک این ربات</button></div>
      </div>`);
    }
    const businessIssues = status.tokenInvalid
      ? []
      : (status.businessIssues || []).filter((item) => item.error);
    for (const item of businessIssues) {
      blocks.push(`<div class="notice-block">
        <strong>بررسی خودکار اتصال Business ناموفق بود${item.botName ? ` · ${esc(item.botName)}` : ""}</strong>
        <span>تلگرام برای این اتصال خطا برگرداند: <code dir="ltr">${esc(item.error)}</code></span>
        <span class="notice-meta">آخرین بررسی خودکار: ${formatDate(item.checkedAt)}</span>
        <div class="notice-actions"><button class="notice-btn" type="button" data-action="dashboard-business">بررسی دوبارهٔ اتصال Business</button></div>
      </div>`);
    }
    if (!businessIssues.length && !status.tokenInvalid && status.businessCheckError) {
      blocks.push(`<div class="notice-block">
        <strong>بررسی خودکار اتصال Business ناموفق بود</strong>
        <span>تلگرام برای این اتصال خطا برگرداند: <code dir="ltr">${esc(status.businessCheckError)}</code></span>
        <span class="notice-meta">آخرین بررسی خودکار: ${formatDate(status.businessLastCheckedAt)}</span>
        <div class="notice-actions"><button class="notice-btn" type="button" data-action="dashboard-business">بررسی دوبارهٔ اتصال Business</button></div>
      </div>`);
    }
    alertBox.classList.toggle("hidden", blocks.length === 0);
    alertBox.innerHTML = blocks.join("");
  }

  const resultBox = $("#dashboardResult");
  if (resultBox) {
    const result = state.dashboardResult;
    resultBox.classList.toggle("hidden", !result);
    resultBox.classList.toggle("notice-ok", Boolean(result?.ok));
    resultBox.innerHTML = result
      ? `<strong>${result.ok ? "انجام شد" : "انجام نشد"}</strong>` +
        `<span>${esc(result.text)}</span>` +
        `<div class="notice-actions"><button class="notice-btn" type="button" data-action="dismiss-dashboard-result">بستن</button></div>`
      : "";
  }

  renderOnboarding(data);
  renderHealth(data);
  renderHealthScore(data);
  updateChips();

  const feed = $("#recentMessages");
  if (!data.recent.length) {
    feed.innerHTML = `<div class="empty"><strong>پیامی ثبت نشده</strong><span>به‌محض دریافت اولین پیام، اینجا نمایش داده می‌شود.</span></div>`;
  } else {
    feed.innerHTML = data.recent
      .map((message) => {
        const chatId = Number(message.chat_id);
        const name = message.first_name || (message.username ? `@${message.username}` : `کاربر ${chatId}`);
        const direction = message.direction === "in" ? "دریافتی" : message.direction === "auto" ? "خودکار" : "ارسالی";
        return `<button class="feed-item" type="button" data-action="open-chat" data-chat="${chatId}" style="background:none;border:0;border-bottom:1px solid var(--line);width:100%;text-align:start;color:inherit">
          ${contactAvatar(chatId, name)}
          <span class="feed-body">
            <span class="feed-top"><strong>${esc(name)}</strong><span class="kw">${direction}</span><time>${relativeTime(message.created_at)}</time></span>
            <span class="feed-text">${esc(message.text || "")}</span>
          </span>
        </button>`;
      })
      .join("");
  }

  const ranks = $("#topRules");
  ranks.innerHTML = data.topRules.length
    ? data.topRules
        .map(
          (rule, index) => `<div class="rank-item">
            <span class="rank-index">${formatNumber(index + 1)}</span>
            <strong>${esc(rule.name)}</strong>
            <span>${formatNumber(rule.hits)} اجرا</span>
          </div>`
        )
        .join("")
    : `<div class="empty"><strong>قاعده‌ای وجود ندارد</strong><span>از بخش خودکارسازی اولین قاعده را بسازید.</span></div>`;
}

async function loadOverview() {
  state.overview = await api("/api/admin/overview", { cacheTtl: 30000 });
  updateSiteLink();
  renderDashboard();
}

let serverRefreshTimer = null;

function stopServerAuto() {
  if (serverRefreshTimer) clearInterval(serverRefreshTimer);
  serverRefreshTimer = null;
}

function startServerAuto() {
  stopServerAuto();
  serverRefreshTimer = setInterval(() => {
    if (state.view === "server" && !document.hidden) loadServer(false).catch(() => {});
  }, 15000);
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (!value) return "—";
  if (value < 1024) return `${formatNumber(value)} بایت`;
  if (value < 1024 * 1024) return `${formatNumber(Math.round(value / 1024))} کیلوبایت`;
  return `${formatNumber(Math.round(value / (1024 * 1024)))} مگابایت`;
}

function formatMs(ms) {
  if (ms === null || ms === undefined) return "—";
  const value = Number(ms);
  if (!Number.isFinite(value)) return "—";
  return value < 1 ? "زیر ۱ میلی‌ثانیه" : `${formatNumber(Math.round(value))} میلی‌ثانیه`;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${formatNumber(days)} روز و ${formatNumber(hours)} ساعت`;
  if (hours) return `${formatNumber(hours)} ساعت و ${formatNumber(minutes)} دقیقه`;
  return `${formatNumber(minutes)} دقیقه`;
}

const SERVER_FLAGS = [
  ["server_maintenance", "#serverMaintenanceToggle"],
  ["server_pause_outbound", "#serverOutboundToggle"],
  ["feature_auto_reply", "#serverAutoReplyToggle"],
  ["secretary_enabled", "#serverSecretaryToggle"],
  ["notify_admin", "#serverNotifyToggle"],
  ["ai_enabled", "#serverAiToggle"],
  ["feature_tts", "#serverTtsToggle"],
  ["feature_commands", "#serverCommandsToggle"],
];

function renderServerPage(data) {
  if (!data) return;
  state.server = data;
  const health = data.health || {};
  const db = data.database || {};
  const runtime = data.runtime || {};
  const telegram = data.telegram || {};
  const cron = data.cron || {};
  const flags = data.flags || {};
  const tables = db.tables || {};

  const badge = $("#serverBadge");
  if (badge) {
    const label = healthLabel(health);
    badge.className = `badge ${label.tone}`;
    badge.textContent = label.text;
  }

  const tiles = [
    { label: "تأخیر D1", value: formatMs(db.latencyMs), hint: "یک دسته پرس‌وجوی هم‌زمان" },
    {
      label: "تأخیر تلگرام",
      value: telegram.configured ? formatMs(telegram.latencyMs) : "—",
      hint: telegram.username ? `@${telegram.username}` : telegram.error || "توکن تنظیم نشده",
    },
    { label: "حجم دیتابیس", value: formatBytes(db.sizeBytes), hint: db.pages ? `${formatNumber(db.pages)} صفحه` : "در دسترس نیست" },
    {
      label: "آپ‌تایم ورکر",
      value: formatDuration(runtime.uptimeMs),
      hint: runtime.colo ? `موقعیت ${runtime.colo}` : "این نسخه",
    },
    {
      label: "آخرین کرون",
      value: cron.lastRunAt ? relativeTime(cron.lastRunAt) : "اجرا نشده",
      hint: cron.lastError
        ? `خطا: ${cron.lastError}`
        : cron.lastMs
          ? `مدت ${formatNumber(cron.lastMs)} میلی‌ثانیه`
          : "در انتظار",
    },
    { label: "پیام‌ها", value: formatNumber(tables.messages), hint: `${formatNumber(tables.contacts)} مخاطب` },
    {
      label: "صف بازپخش",
      value: formatNumber(Number(tables.outboundPending || 0) + Number(tables.outboundDead || 0)),
      hint: `در انتظار: ${formatNumber(tables.outboundPending)} · dead-letter: ${formatNumber(tables.outboundDead)}`,
    },
    {
      label: "صف پخش",
      value: formatNumber(tables.broadcastPending),
      hint: "پیام‌های عمومی در انتظار ارسال",
    },
    {
      label: "کش زنده",
      value: formatNumber(Number(data.cache?.publicJson || 0) + Number(data.cache?.botSettings || 0)),
      hint: data.cache?.epoch ? `نسخه ${String(data.cache.epoch).slice(0, 8)}` : "خالی",
    },
  ];
  const tilesBox = $("#serverTiles");
  if (tilesBox)
    tilesBox.innerHTML = tiles
      .map(
        (tile) => `<div class="health-tile"><span>${esc(tile.label)}</span><strong dir="auto">${esc(tile.value)}</strong><small>${esc(tile.hint)}</small></div>`
      )
      .join("");

  const statusRows = [
    ["وضعیت کلی", health.status === "ok" ? "سالم" : health.status === "unknown" ? "در انتظار بررسی" : "نیازمند بررسی"],
    ["ورکر", runtime.runtime || "—"],
    ["مکان اجرا", runtime.colo ? `${runtime.colo}${runtime.country ? ` · ${runtime.country}` : ""}` : "—"],
    ["آخرین بررسی سلامت", health.checkedAt ? relativeTime(health.checkedAt) : "انجام نشده"],
    ["آخرین کارهای سنگین", cron.heavyAt ? relativeTime(cron.heavyAt) : "انجام نشده"],
    ["حالت تعمیر ربات", flags.server_maintenance ? "روشن" : "خاموش"],
    ["توقف صف بازپخش", flags.server_pause_outbound ? "روشن" : "خاموش"],
  ];
  const statusBox = $("#serverStatus");
  if (statusBox)
    statusBox.innerHTML = statusRows
      .map(([label, value]) => `<div class="status-row"><span>${esc(label)}</span><strong dir="auto">${esc(value)}</strong></div>`)
      .join("");

  const dbBadge = $("#serverDbBadge");
  if (dbBadge) {
    dbBadge.className = `badge ${db.ok ? "ok" : "warn"}`;
    dbBadge.textContent = formatMs(db.latencyMs);
  }
  const dbBox = $("#serverDb");
  if (dbBox)
    dbBox.innerHTML = [
      ["وضعیت D1", db.ok ? "در دسترس" : "خطا"],
      ["تأخیر خواندن", formatMs(db.latencyMs)],
      ["حجم", formatBytes(db.sizeBytes)],
      ["ایندکس‌ها", formatNumber(tables.indexes)],
      ["آپدیت‌های پردازش‌شده", formatNumber(tables.processedUpdates)],
    ]
      .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${esc(String(value))}</strong></div>`)
      .join("");
  const dbTables = $("#serverTables");
  if (dbTables)
    dbTables.innerHTML = [
      ["مخاطبین", tables.contacts],
      ["پیام‌ها", tables.messages],
      ["قواعد", tables.rules],
      ["رویدادها", tables.audit],
      ["مشتریان", tables.customers],
      ["ربات‌ها", tables.bots],
    ]
      .map(([label, value]) => `<div class="health-tile"><span>${label}</span><strong>${formatNumber(value)}</strong></div>`)
      .join("");

  const tgBadge = $("#serverTelegramBadge");
  if (tgBadge) {
    const ok = telegram.configured && telegram.ok;
    tgBadge.className = `badge ${ok ? "ok" : "warn"}`;
    tgBadge.textContent = telegram.configured ? (ok ? "متصل" : "خطا") : "تنظیم نشده";
  }
  const hook = telegram.webhook || {};
  const tgBox = $("#serverTelegram");
  if (tgBox)
    tgBox.innerHTML = [
      ["توکن ربات", telegram.configured ? (telegram.ok ? "معتبر" : "نامعتبر") : "تنظیم نشده"],
      ["نام ربات", telegram.username ? `@${telegram.username}` : "—"],
      ["تأخیر پاسخ", telegram.configured ? formatMs(telegram.latencyMs) : "—"],
      ["وب‌هوک", hook.configured ? "ثبت شده" : "ثبت نشده"],
      ["آپدیت‌های در انتظار", formatNumber(hook.pending)],
      ["خطای وب‌هوک", hook.lastError || telegram.error || "—"],
    ]
      .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong dir="auto">${esc(String(value))}</strong></div>`)
      .join("");

  const errorsBox = $("#serverErrors");
  if (errorsBox) {
    const rows = db.recentErrors || [];
    errorsBox.innerHTML = rows.length
      ? rows
          .map(
            (row) => `<div class="audit-item">
              <span class="audit-action">${esc(AUDIT_LABELS[row.action] || row.action)}</span>
              <span class="audit-detail">${esc(row.detail || "")}</span>
              <time>${relativeTime(row.at)}</time>
            </div>`
          )
          .join("")
      : `<div class="empty"><strong>خطایی ثبت نشده</strong><span>خطاهای وب‌هوک، صف بازپخش و نگهبان سلامت اینجا دیده می‌شوند.</span></div>`;
  }

  for (const [key, selector] of SERVER_FLAGS) {
    const button = $(selector);
    if (button) setSwitch(button, Boolean(flags[key]));
  }
}

async function loadServer(showToast = false) {
  const data = await api("/api/admin/server", { cacheTtl: 0 });
  renderServerPage(data);
  if (showToast) toast("وضعیت سرور به‌روزرسانی شد.");
  return data;
}

async function loadServerPage() {
  await loadServer(false);
}

function showServerResult(ok, text) {
  const box = $("#serverResult");
  if (!box) {
    toast(text, ok ? "success" : "error");
    return;
  }
  box.className = `notice ${ok ? "notice-ok" : ""}`;
  box.textContent = text;
  box.classList.remove("hidden");
}

async function saveServerFlag(key, on, button, revert) {
  if (button) button.disabled = true;
  try {
    const data = await api("/api/admin/settings", { method: "PUT", body: { settings: { [key]: on ? "1" : "0" } } });
    state.settings = data.settings;
    __adminApiCache.clear();
    await loadServer(false);
    await loadOverview().catch(() => {});
    toast("تنظیم سرور ذخیره شد.");
  } catch (error) {
    if (button) setSwitch(button, revert);
    toast(error.message, "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function toggleServerFlag(selector, key) {
  const button = $(selector);
  if (!button || button.disabled) return;
  const next = button.getAttribute("aria-pressed") !== "true";
  setSwitch(button, next);
  saveServerFlag(key, next, button, !next);
}

$("#serverMaintenanceToggle")?.addEventListener("click", () => toggleServerFlag("#serverMaintenanceToggle", "server_maintenance"));
$("#serverOutboundToggle")?.addEventListener("click", () => toggleServerFlag("#serverOutboundToggle", "server_pause_outbound"));
$("#serverAutoReplyToggle")?.addEventListener("click", () => toggleServerFlag("#serverAutoReplyToggle", "feature_auto_reply"));
$("#serverSecretaryToggle")?.addEventListener("click", () => toggleServerFlag("#serverSecretaryToggle", "secretary_enabled"));
$("#serverNotifyToggle")?.addEventListener("click", () => toggleServerFlag("#serverNotifyToggle", "notify_admin"));
$("#serverAiToggle")?.addEventListener("click", () => toggleServerFlag("#serverAiToggle", "ai_enabled"));
$("#serverTtsToggle")?.addEventListener("click", () => toggleServerFlag("#serverTtsToggle", "feature_tts"));
$("#serverCommandsToggle")?.addEventListener("click", () => toggleServerFlag("#serverCommandsToggle", "feature_commands"));

async function runServerAction(action, button) {
  if (button) button.disabled = true;
  try {
    if (action === "server-check") {
      await api("/api/admin/server/check", { method: "POST" });
      await loadServer(false);
      showServerResult(true, "بررسی سلامت انجام شد و وضعیت تازه ثبت شد.");
      toast("بررسی سلامت انجام شد.");
    } else if (action === "server-cache-clear") {
      const data = await api("/api/admin/cache/clear", { method: "POST" });
      await loadServer(false);
      showServerResult(true, `کش پاک شد (نسخهٔ ${String(data.epoch || "").slice(0, 8)}).`);
      toast("کش پاک شد.");
    } else if (action === "server-repair-webhook") {
      const data = await renewWebhook();
      await loadServer(false);
      showServerResult(true, data.message || "وب‌هوک دوباره ثبت شد.");
      toast("وب‌هوک دوباره ثبت شد.");
    } else if (action === "server-requeue" || action === "server-clear-dead") {
      const clear = action === "server-clear-dead";
      if (
        clear &&
        !window.confirm("همهٔ dead-letterها پاک شوند؟ متن خطا در رویدادها می‌ماند، ولی دیگر در صف بازپخش نیستند.")
      )
        return;
      const data = await api(`/api/admin/outbound/${clear ? "clear" : "requeue"}`, { method: "POST" });
      await loadServer(false);
      const count = clear ? Number(data.cleared || 0) : Number(data.requeued || 0);
      showServerResult(
        true,
        clear
          ? `${formatNumber(count)} dead-letter پاک شد.`
          : `${formatNumber(count)} پیام دوباره در صف بازپخش قرار گرفت.`
      );
      toast(clear ? "dead-letterها پاک شدند." : "پیام‌ها دوباره در صف قرار گرفتند.");
    } else if (action === "server-backup") {
      const data = await api("/api/admin/backup/run", { method: "POST" });
      const text = data.skipped
        ? "امروز قبلاً پشتیبان‌گیری شده."
        : `پشتیبان‌گیری انجام شد: ${formatNumber(data.tables)} جدول · ${formatNumber(data.rows)} ردیف · ${formatBytes(data.bytes)}`;
      await loadServer(false);
      showServerResult(true, text);
      toast("پشتیبان‌گیری انجام شد.");
    }
  } catch (error) {
    showServerResult(false, error.message || String(error));
    toast(error.message || String(error), "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function loadUsageStats() {
  try {
    const data = await api("/api/admin/usage-stats", { cacheTtl: 30000 });
    const list = $("#usageStatsList");
    if (!list) return;
    const rows = (data.users || []).map((u) => `
      <div class="glass-stat-row">
        <div><strong>${esc(u.name)}</strong><br><span class="muted">${esc(u.plan)} · ربات: ${u.robotUsed} · خود: ${u.ownUsed}</span></div>
        <span class="muted">${u.robotUsed + u.ownUsed}</span>
      </div>`).join("");
    list.innerHTML = rows || `<span class="muted">مصرفی ثبت نشده.</span>`;
    const totals = data.totals || { robot: 0, own: 0 };
    const head = $("#usageStatsCard")?.querySelector("h2");
    if (head) head.textContent = `آمار استفاده (صدای ربات) — کل: ${totals.robot + totals.own}`;
  } catch (e) { /* ignore */ }
}

const _refreshUsageBtn = $("#refreshUsageStats");
if (_refreshUsageBtn) _refreshUsageBtn.addEventListener("click", () => loadUsageStats());

const CONVERSION_LABELS = { tts: "تبدیل متن به صدا", clone: "کلون صدا", video: "تبدیل ویدئو" };

async function loadConversions() {
  const stats = $("#conversionsStats");
  const list = $("#conversionsList");
  if (!stats || !list) return;
  try {
    const data = await api("/api/admin/conversions", { cacheTtl: 30000 });
    const kinds = data.kinds || {};
    stats.innerHTML = Object.keys(CONVERSION_LABELS)
      .map((key) => {
        const item = kinds[key] || { ok: 0, failed: 0, total: 0 };
        return `<div class="glass-stat-row">
          <div><strong>${CONVERSION_LABELS[key]}</strong><br><span class="muted">موفق: ${formatNumber(item.ok)} · ناموفق: ${formatNumber(item.failed)}</span></div>
          <span class="muted">${formatNumber(item.total)}</span>
        </div>`;
      })
      .join("");
    const rows = (data.latest || []).map((row) => {
      const label = CONVERSION_LABELS[row.kind] || row.kind;
      const status = row.status === "ok" ? "✅ موفق" : "⚠️ ناموفق";
      const who = row.name ? `${esc(row.name)} — ` : "";
      const detail = row.detail ? ` · ${esc(row.detail)}` : "";
      return `<div class="glass-stat-row">
        <div><strong>${label}</strong><br><span class="muted">${who}${status}${detail}</span></div>
        <span class="muted">${relativeTime(row.createdAt)}</span>
      </div>`;
    }).join("");
    list.innerHTML = rows || `<span class="muted">تبدیلی ثبت نشده.</span>`;
    const head = $("#conversionsCard")?.querySelector("h2");
    const totals = data.totals || { ok: 0, failed: 0, total: 0, todayOk: 0 };
    if (head) head.textContent = `تبدیل‌ها — کل: ${formatNumber(totals.total)} · موفق: ${formatNumber(totals.ok)} · ناموفق: ${formatNumber(totals.failed)}`;
  } catch (e) { /* ignore */ }
}

const _refreshConversionsBtn = $("#refreshConversions");
if (_refreshConversionsBtn) _refreshConversionsBtn.addEventListener("click", () => loadConversions());

const _runBackupBtn = $("#runBackupBtn");
if (_runBackupBtn) _runBackupBtn.addEventListener("click", async () => {
  const status = $("#backupStatus");
  if (status) status.textContent = "در حال پشتیبان‌گیری…";
  try {
    const data = await api("/api/admin/backup/run", { method: "POST" });
    if (status) status.textContent = data.skipped ? "امروز قبلاً انجام شده." : `انجام شد: ${data.tables} جدول · ${data.rows} ردیف · ${data.bytes} بایت`;
  } catch (e) { if (status) status.textContent = "خطا: " + (e.message || e); }
});

async function loadAudit() {
  const data = await api("/api/admin/audit", { cacheTtl: 30000 });
  const list = $("#auditList");
  list.innerHTML = data.events.length
    ? data.events
        .map(
          (event) => `<div class="audit-item">
            <span class="audit-action">${esc(AUDIT_LABELS[event.action] || event.action)}</span>
            <span class="audit-detail">${esc(event.detail || "")}</span>
            <time>${relativeTime(event.created_at)}</time>
          </div>`
        )
        .join("")
    : `<div class="empty"><strong>رویدادی ثبت نشده</strong><span>ورودها و تغییرات پنل اینجا ثبت می‌شود.</span></div>`;
}

/* ------------------------------------------------------------------ */
/* analytics                                                           */
/* ------------------------------------------------------------------ */

const ANALYTICS_DEFAULT_DAYS = 7;

function analyticsIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function updateAnalyticsLinks() {
  ["csv", "json"].forEach((format) => {
    const link = $(format === "csv" ? "#analyticsCsv" : "#analyticsJson");
    if (!link) return;
    const query = new URLSearchParams({
      from: state.analyticsFrom || "",
      to: state.analyticsTo || "",
      format,
    });
    link.href = `/api/admin/analytics/export?${query.toString()}`;
  });
}

function analyticsRangeDays(days) {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const span = Math.min(365, Math.max(1, Number(days) || ANALYTICS_DEFAULT_DAYS));
  state.analyticsFrom = analyticsIsoDay(today.getTime() - (span - 1) * 86400_000);
  state.analyticsTo = analyticsIsoDay(today.getTime());
  if ($("#analyticsFrom")) $("#analyticsFrom").value = state.analyticsFrom;
  if ($("#analyticsTo")) $("#analyticsTo").value = state.analyticsTo;
  updateAnalyticsLinks();
}

function renderAnalyticsChart(element, items) {
  if (!element) return;
  if (!items.length) {
    element.innerHTML = `<div class="empty"><strong>داده‌ای نیست</strong><span>در این بازه پیامی ثبت نشده است.</span></div>`;
    return;
  }
  const max = Math.max(1, ...items.map((item) => Number(item.value) || 0));
  const step = Math.max(1, Math.ceil(items.length / 10));
  element.innerHTML = items
    .map((item, index) => {
      const value = Number(item.value) || 0;
      const height = value === 0 ? 4 : Math.max(10, Math.round((value / max) * 118));
      const label = items.length <= 14 || index % step === 0 ? esc(item.label) : "";
      return `<div class="chart-col">
        <span class="chart-value">${value ? formatNumber(value) : ""}</span>
        <div class="chart-bar ${value ? "" : "zero"}" style="height:${height}px"></div>
        <span class="chart-label">${label}</span>
      </div>`;
    })
    .join("");
}

function renderAnalytics() {
  const data = state.analytics;
  if (!data) return;
  const badge = $("#analyticsRangeBadge");
  if (badge) {
    badge.textContent = `${formatNumber(data.range.days)} روز · ${formatDate(
      data.range.from
    )} تا ${formatDate(data.range.to)}`;
  }

  const stats = data.stats;
  const grid = $("#analyticsStats");
  if (grid) {
    grid.innerHTML = [
      ["کل مخاطبین", stats.contacts, `${formatNumber(stats.activeContacts)} فعال`],
      ["گفتگوهای فعال", stats.conversations, "در بازه"],
      ["دریافتی", stats.incoming, `کل پیام: ${formatNumber(stats.messages)}`],
      ["ارسالی", stats.outgoing, "پاسخ دستی"],
      ["پاسخ خودکار", stats.auto, `اجرای قواعد: ${formatNumber(stats.rulesRun)}`],
      ["بدون پاسخ", stats.unanswered, "آخرین پیام از مخاطب"],
    ]
      .map(
        ([label, value, sub]) => `<article class="stat-card"><div>
          <span class="stat-label">${label}</span><strong>${formatNumber(value)}</strong><small>${esc(sub)}</small>
        </div></article>`
      )
      .join("");
  }

  renderAnalyticsChart(
    $("#analyticsDaily"),
    data.series.daily.map((row) => ({ label: row.date.slice(5), value: row.incoming }))
  );
  renderAnalyticsChart(
    $("#analyticsWeekly"),
    data.series.weekly.map((row) => ({
      label: `هفتهٔ ${formatNumber(Number(String(row.week).split("-")[1]) || 0)}`,
      value: row.count,
    }))
  );
  renderAnalyticsChart(
    $("#analyticsMonthly"),
    data.series.monthly.map((row) => ({ label: row.month, value: row.count }))
  );

  const status = data.status;
  const statusList = $("#analyticsStatus");
  if (statusList) {
    statusList.innerHTML = [
      [
        "اتصال تلگرام",
        status.tokenConfigured
          ? status.botUsername
            ? `@${status.botUsername}`
            : "توکن تنظیم شده"
          : "تنظیم نشده",
      ],
      [
        "اتصال Business",
        !status.tokenConfigured
          ? "در انتظار توکن"
          : status.businessCheckError
            ? "خطا در بررسی"
            : status.businessConnected
              ? `${status.businessAccount || "برقرار"}${
                  status.businessCanReply ? " · اجازه پاسخ" : " · بدون اجازه پاسخ"
                }`
              : "برقرار نیست",
      ],
      [
        "آخرین بررسی Business",
        status.businessLastCheckedAt ? formatDate(status.businessLastCheckedAt) : "—",
      ],
      ["منشی", status.secretary ? "روشن" : "خاموش"],
      ["ساعات کاری", status.withinHours ? "باز" : "بسته"],
    ]
      .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${esc(value)}</strong></div>`)
      .join("");
  }

  const rulesBody = $("#analyticsRules");
  if (rulesBody) {
    rulesBody.innerHTML = data.topRules.length
      ? data.topRules
          .map((row) => `<tr><td>${esc(row.name)}</td><td>${formatNumber(row.count)}</td></tr>`)
          .join("")
      : `<tr><td colspan="2"><div class="empty"><strong>پاسخ خودکاری نبود</strong><span>در این بازه هیچ قاعده‌ای اجرا نشد.</span></div></td></tr>`;
  }

  const errors = $("#analyticsErrors");
  if (errors) {
    errors.innerHTML = data.errors.length
      ? data.errors
          .map(
            (row) => `<div class="audit-item">
              <span class="audit-action">${esc(AUDIT_LABELS[row.action] || row.action)}</span>
              <span class="audit-detail">${formatNumber(row.count)} بار</span>
            </div>`
          )
          .join("")
      : `<div class="empty"><strong>خطایی ثبت نشده</strong><span>در این بازه هیچ خطایی در رویدادها نبود.</span></div>`;
  }

  const recent = $("#analyticsRecent");
  if (recent) {
    recent.innerHTML = data.recent.length
      ? data.recent
          .map(
            (event) => `<div class="audit-item">
              <span class="audit-action">${esc(AUDIT_LABELS[event.action] || event.action)}</span>
              <span class="audit-detail">${esc(event.detail || "")}</span>
              <time>${formatDate(event.created_at)}</time>
            </div>`
          )
          .join("")
      : `<div class="empty"><strong>فعالیتی نبود</strong><span>بازهٔ دیگری را امتحان کنید.</span></div>`;
  }

  const summaryNode = $("#chatSessionSummary");
  if (summaryNode && data.chatSessionSummary) {
    const sum = data.chatSessionSummary;
    const fmt = (n) => (Math.round(n * 10) / 10).toLocaleString("fa-IR");
    summaryNode.innerHTML = [
      ["تعداد جلسات", formatNumber(sum.totalSessions)],
      ["کل دقیقهٔ گفت‌وگو", fmt(sum.totalMinutes)],
      ["شروع/پایان دوباره", formatNumber(sum.totalRestarts)],
      ["بلندترین جلسه (دقیقه)", fmt(sum.longestSessionMinutes)],
      ["فاصلهٔ پایان (دقیقه)", formatNumber(sum.gapMinutes)],
    ].map(([label, value]) => "<div class=\"status-row\"><span>" + label + "</span><strong>" + value + "</strong></div>").join("");
  }

  const sessionsBody = $("#chatSessionsBody");
  if (sessionsBody) {
    const rows = data.chatSessions || [];
    const fmtTime = (ms) => new Date(ms).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
    sessionsBody.innerHTML = rows.length
      ? rows.map((row) => "<tr><td>" + esc(row.name) + "</td><td>" + esc(row.date) + "</td><td dir=\"ltr\">" + fmtTime(row.start) + "</td><td dir=\"ltr\">" + fmtTime(row.end) + "</td><td>" + (Math.round(row.durationMinutes * 10) / 10) + "</td><td>" + formatNumber(row.messages) + "</td><td>" + (row.restart ? "بله" : "—") + "</td></tr>").join("")
      : '<tr><td colspan="7"><div class="empty"><strong>جلسه‌ای ثبت نشد</strong><span>در این بازه گفت‌وگویی نبود.</span></div></td></tr>';
  }
}

async function loadAnalytics() {
  if (!state.analyticsFrom || !state.analyticsTo) analyticsRangeDays(ANALYTICS_DEFAULT_DAYS);
  const query = new URLSearchParams({ from: state.analyticsFrom, to: state.analyticsTo });
  const gap = Number($("#chatGapMinutes")?.value) || 30;
  query.set("gap", String(gap));
  state.analytics = await api(`/api/admin/analytics?${query.toString()}`, { cacheTtl: 30000 });
  updateAnalyticsLinks();
  renderAnalytics();
}

$("#analyticsApply")?.addEventListener("click", async () => {
  const from = $("#analyticsFrom")?.value || "";
  const to = $("#analyticsTo")?.value || "";
  if (!from || !to) {
    toast("شروع و پایان بازه را انتخاب کنید.", "error");
    return;
  }
  if (from > to) {
    toast("شروع بازه باید قبل از پایان آن باشد.", "error");
    return;
  }
  state.analyticsFrom = from;
  state.analyticsTo = to;
  updateAnalyticsLinks();
  try {
    await loadAnalytics();
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#chatSessionsApply")?.addEventListener("click", async () => {
  try { await loadAnalytics(); } catch (error) { toast(error.message, "error"); }
});
$$("[data-analytics-range]").forEach((button) =>
  button.addEventListener("click", async () => {
    analyticsRangeDays(Number(button.dataset.analyticsRange) || ANALYTICS_DEFAULT_DAYS);
    try {
      await loadAnalytics();
    } catch (error) {
      toast(error.message, "error");
    }
  })
);

/* ------------------------------------------------------------------ */
/* secretary settings                                                  */
/* ------------------------------------------------------------------ */

function workHoursEntries(raw) {
  const hours = parseJson(raw, []);
  return DAY_NAMES.map((_, index) => {
    const entry = Array.isArray(hours) ? hours[index] : null;
    return {
      on: entry ? !!entry.on : index !== 4 && index !== 5,
      from: entry?.from || "09:00",
      to: entry?.to || "17:00",
    };
  });
}

function workHoursRows(entries) {
  return entries
    .map(
      (entry, index) => `<div class="wh-row" data-day="${index}">
        <button class="switch" type="button" role="switch" aria-pressed="${entry.on}" aria-checked="${entry.on}" aria-label="${DAY_NAMES[index]}"></button>
        <span class="wh-day">${DAY_NAMES[index]}</span>
        <input type="time" value="${esc(entry.from)}" data-from="${index}" ${entry.on ? "" : "disabled"} aria-label="شروع ${DAY_NAMES[index]}" />
        <span class="wh-sep">تا</span>
        <input type="time" value="${esc(entry.to)}" data-to="${index}" ${entry.on ? "" : "disabled"} aria-label="پایان ${DAY_NAMES[index]}" />
      </div>`
    )
    .join("");
}

function renderWorkHours() {
  $("#workHours").innerHTML = workHoursRows(workHoursEntries(state.settings?.work_hours));
}

function renderSettings() {
  const settings = state.settings;
  if (!settings) return;
  setSwitch($("#secretaryToggle"), settings.secretary_enabled === "1");
  setSwitch($("#notifyToggle"), settings.notify_admin === "1");
  setSwitch($("#bioClockToggle"), settings.feature_bio_clock === "1");
  setSwitch($("#welcomeToggle"), settings.feature_welcome === "1");
  setSwitch($("#autoReplyToggle"), settings.feature_auto_reply === "1");
  setSwitch($("#aiToggle"), settings.ai_enabled === "1");
  if ($("#aiModel")) $("#aiModel").value = settings.ai_model || "gpt-4o-mini";
  if ($("#aiMaxChars")) $("#aiMaxChars").value = settings.ai_max_chars || "600";
  if ($("#aiHistory")) $("#aiHistory").value = settings.ai_history || "6";
  if ($("#aiSystemPrompt")) $("#aiSystemPrompt").value = settings.ai_system_prompt || "";
  if ($("#aiStatus")) {
    const panelTokens = Number(settings.aiTokensEnabled || 0);
    $("#aiStatus").textContent = settings.aiConfigured
      ? panelTokens > 0
        ? `${formatNumber(panelTokens)} توکن فعال در پنل ذخیره شده است؛ در صورت خطا، بعدی امتحان می‌شود.`
        : "کلید تنظیم شده است؛ پاسخ‌های هوش مصنوعی آماده‌اند."
      : "کلید تنظیم نشده؛ یک توکن اضافه کنید یا در Secrets مقدار AI_API_KEY را بگذارید.";
  }
  setSwitch($("#workHoursToggle"), settings.feature_work_hours === "1");
  setSwitch($("#commandsToggle"), settings.feature_commands === "1");
  setSwitch($("#firstChatAdToggle"), settings.feature_first_chat_ad === "1");
  setSwitch($("#conciseToggle"), settings.concise_mode === "1");
  setSwitch($("#typingToggle"), settings.typing_indicator === "1");
  setSwitch($("#ttsToggle"), settings.feature_tts === "1");
  setSwitch($("#videoNoteToggle"), settings.feature_video_note === "1");
  if ($("#ttsGender")) $("#ttsGender").value = settings.tts_gender || "female";
  if ($("#ttsSpeed")) $("#ttsSpeed").value = settings.tts_speed || "0";
  if ($("#ttsPitch")) $("#ttsPitch").value = settings.tts_pitch || "0";
  if ($("#ttsStyle")) $("#ttsStyle").value = settings.tts_style || "friendly";
  if ($("#ttsVoice")) $("#ttsVoice").value = settings.tts_voice || "en-US-AvaMultilingualNeural";
  if ($("#voiceCloneUrl")) $("#voiceCloneUrl").value = settings.voice_clone_url || "";
  if ($("#voiceCloneKey")) $("#voiceCloneKey").value = settings.voice_clone_key || "";
  if ($("#videoConvertUrl")) $("#videoConvertUrl").value = settings.video_convert_url || "";
  if ($("#videoConvertKey")) $("#videoConvertKey").value = settings.video_convert_key || "";
  setSwitch($("#inboxForwardToggle"), settings.admin_inbox_forward === "1");
  $("#firstChatAdText").value = settings.first_chat_ad_text || "";
  $("#adminChatId").value = settings.admin_chat_id || "";
  $("#mainBotToken").value = "";
  const tokenStatus = $("#mainBotTokenStatus");
  if (tokenStatus) {
    if (settings.mainBotTokenConfigured) {
      tokenStatus.textContent = "token stored: " + (settings.mainBotTokenMasked || "");
    } else {
      tokenStatus.textContent = "using server env token";
    }
  }
  $("#timezone").value = settings.timezone || "Asia/Tehran";
  $("#awayMessage").value = settings.away_message || "";
  $("#ackMessage").value = settings.ack_message || "";
  $("#greetingMessage").value = settings.greeting_message || "";
  $("#mediaPhotoMessage").value = settings.media_photo_message || "";
  $("#mediaVideoMessage").value = settings.media_video_message || "";
  $("#mediaVoiceMessage").value = settings.media_voice_message || "";
  $("#mediaDocumentMessage").value = settings.media_document_message || "";
  $("#mediaStickerMessage").value = settings.media_sticker_message || "";
  $("#mediaLocationMessage").value = settings.media_location_message || "";
  $("#mediaOtherMessage").value = settings.media_other_message || "";
  $("#deletedNoticeText").value = settings.deleted_notice_text || "";
  $("#editedNoticeText").value = settings.edited_notice_text || "";
  $("#replyButtons").value = settings.reply_buttons || "";
  $("#quickReplies").value = settings.quick_replies || "";
  setSwitch($("#mediaHoursToggle"), settings.media_reply_work_hours_only === "1");
  setSwitch($("#cooldownToggle"), settings.feature_cooldown === "1");
  setSwitch($("#autoTagToggle"), settings.feature_auto_tag === "1");
  setSwitch($("#leadToggle"), settings.feature_lead_capture === "1");
  setSwitch($("#urgentToggle"), settings.feature_urgent === "1");
  setSwitch($("#keywordDeleteToggle"), settings.feature_keyword_delete === "1");
  setSwitch($("#deletedNotifyToggle"), settings.feature_deleted_notify === "1");
  setSwitch($("#editedNotifyToggle"), settings.feature_edited_notify === "1");
  setSwitch($("#followupToggle"), settings.feature_followup === "1");
  setSwitch($("#holidayToggle"), settings.feature_holidays === "1");
  setSwitch($("#quietToggle"), settings.notify_quiet_hours === "1");
  setSwitch($("#digestToggle"), settings.feature_digest === "1");
  $("#cooldownSec").value = settings.reply_cooldown_sec || "15";
  $("#urgentKeywords").value = settings.urgent_keywords || "";
  $("#deleteKeywords").value = settings.delete_keywords || "";
  $("#followupHours").value = settings.followup_hours || "24";
  $("#followupText").value = settings.followup_text || "";
  $("#digestHour").value = settings.digest_hour || "21";
  $("#quietFrom").value = settings.quiet_from || "23:00";
  $("#quietTo").value = settings.quiet_to || "08:00";
  $("#holidayDates").value = settings.holiday_dates || "";
  $("#autoTagRules").value = settings.auto_tag_rules || "";
  $("#cleanupDays").value = settings.cleanup_days || "30";
  $("#cleanupScope").value = settings.cleanup_scope || "both";
  $("#cleanupMode").value = settings.cleanup_mode || "preview";

  const awayUntil = Number(settings.away_until) || 0;
  $("#awayState").textContent =
    awayUntil > Date.now() ? `فعال تا ${formatDate(awayUntil)}` : "غیرفعال";
  renderWorkHours();
}

async function loadSettings() {
  const data = await api("/api/admin/settings", { cacheTtl: 30000 });
  state.settings = data.settings;
  renderSettings();
  refreshCacheStats();
  await loadAiTokens();
}

const AI_TOKEN_STATUS_LABELS = { ok: ["ok", "سالم"], fail: ["warn", "خطا"] };

async function loadAiTokens() {
  const card = $("#aiTokensCard");
  if (!card) return;
  try {
    state.aiTokens = await api("/api/admin/ai-tokens", { cacheTtl: 30000 });
    card.classList.remove("hidden");
    renderAiTokens();
  } catch (error) {
    if (String(error.message || "").includes("مدیر")) {
      card.classList.add("hidden");
      return;
    }
    toast(error.message, "error");
  }
}

function renderAiTokens() {
  const data = state.aiTokens;
  if (!data) return;
  const tokens = data.tokens || [];
  const enabled = tokens.filter((token) => token.enabled).length;
  const badge = $("#aiTokensBadge");
  if (badge) {
    badge.textContent = formatNumber(tokens.length);
    badge.className = `badge ${enabled ? "ok" : ""}`;
  }
  const hint = $("#aiTokenHint");
  if (hint) {
    hint.textContent = data.envConfigured
      ? `کلید محیطی (${data.envMasked}) به‌عنوان آخرین گزینه استفاده می‌شود.`
      : "کلید محیطی تنظیم نشده؛ فقط توکن‌های همین جدول استفاده می‌شوند.";
  }
  const empty = $("#aiTokensEmpty");
  if (empty) empty.classList.toggle("hidden", tokens.length > 0);
  const body = $("#aiTokensBody");
  if (!body) return;
  const rows = tokens.map((token) => {
    const [tone, label] = AI_TOKEN_STATUS_LABELS[token.status] || ["", "بررسی‌نشده"];
    return `<tr>
      <td><div class="cell-title">${esc(token.label || "بدون نام")}</div><div class="cell-sub" dir="ltr">${esc(token.readable ? token.masked : "کلید خوانا نیست")}</div></td>
      <td><div class="cell-title" dir="ltr">${esc(token.model || "مدل پیش‌فرض")}</div><div class="cell-sub" dir="ltr">${esc(token.baseUrl || "آدرس پیش‌فرض")}</div></td>
      <td>${formatNumber(token.priority)}</td>
      <td><span class="badge ${token.enabled ? "ok" : ""}">${token.enabled ? "فعال" : "غیرفعال"}</span>${tone ? ` <span class="badge ${tone}">${label}</span>` : ""}</td>
      <td>${token.lastCheckedAt ? relativeTime(token.lastCheckedAt) : "—"}${token.lastError ? `<div class="cell-sub">${esc(token.lastError)}</div>` : ""}</td>
      <td><div class="inline-actions">
        <button class="btn btn-soft btn-sm" type="button" data-ai-action="test" data-ai-id="${token.id}">تست</button>
        <button class="btn btn-soft btn-sm" type="button" data-ai-action="toggle" data-ai-id="${token.id}">${token.enabled ? "غیرفعال" : "فعال"}</button>
        <button class="btn btn-ghost btn-sm" type="button" data-ai-action="delete" data-ai-id="${token.id}">حذف</button>
      </div></td>
    </tr>`;
  });
  if (data.envConfigured) {
    rows.push(`<tr>
      <td><div class="cell-title">کلید محیطی</div><div class="cell-sub" dir="ltr">${esc(data.envMasked)}</div></td>
      <td><div class="cell-sub">${esc(data.envBaseUrl || "آدرس پیش‌فرض")}</div></td>
      <td>—</td>
      <td><span class="badge">ذخیره‌شده در Secrets</span></td>
      <td>—</td>
      <td><span class="cell-sub">از پنل قابل حذف نیست</span></td>
    </tr>`);
  }
  body.innerHTML = rows.join("");
}

async function addAiToken() {
  const token = $("#aiTokenValue")?.value?.trim() || "";
  if (!token) {
    toast("کلید API را وارد کنید.", "error");
    return;
  }
  const button = $("#addAiTokenBtn");
  if (button.disabled) return;
  button.disabled = true;
  try {
    state.aiTokens = await api("/api/admin/ai-tokens", {
      method: "POST",
      body: {
        label: $("#aiTokenLabel")?.value?.trim() || "",
        token,
        base_url: $("#aiTokenBase")?.value?.trim() || "",
        model: $("#aiTokenModel")?.value?.trim() || "",
        priority: Number($("#aiTokenPriority")?.value || 100),
      },
    });
    renderAiTokens();
    $("#aiTokenValue").value = "";
    await loadSettings().catch(() => {});
    toast("توکن ذخیره شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

$("#addAiTokenBtn")?.addEventListener("click", addAiToken);

$("#testAiTokenBtn")?.addEventListener("click", async () => {
  const button = $("#testAiTokenBtn");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال تست…";
  try {
    const result = await api("/api/admin/ai-tokens/test", {
      method: "POST",
      body: {
        token: $("#aiTokenValue")?.value?.trim() || "",
        base_url: $("#aiTokenBase")?.value?.trim() || "",
        model: $("#aiTokenModel")?.value?.trim() || "",
      },
    });
    toast(
      result.ok
        ? `اتصال برقرار است (${formatNumber(result.latencyMs)}ms).`
        : result.message || "اتصال برقرار نشد.",
      result.ok ? undefined : "error"
    );
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "تست اتصال";
  }
});

$("#aiTokensBody")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-ai-action]");
  if (!button) return;
  const id = Number(button.dataset.aiId) || 0;
  const action = button.dataset.aiAction;
  const token = (state.aiTokens?.tokens || []).find((item) => Number(item.id) === id);
  if (!token) return;
  if (action === "delete" && !window.confirm(`توکن «${token.label || id}» حذف شود؟`)) return;
  if (button.disabled) return;
  button.disabled = true;
  try {
    if (action === "test") {
      const result = await api(`/api/admin/ai-tokens/${id}/test`, { method: "POST" });
      await loadAiTokens();
      toast(
        result.ok
          ? `اتصال برقرار است (${formatNumber(result.latencyMs)}ms).`
          : result.message || "اتصال برقرار نشد.",
        result.ok ? undefined : "error"
      );
      return;
    }
    state.aiTokens =
      action === "delete"
        ? await api(`/api/admin/ai-tokens/${id}`, { method: "DELETE" })
        : await api(`/api/admin/ai-tokens/${id}`, { method: "PUT", body: { enabled: !token.enabled } });
    renderAiTokens();
    await loadSettings().catch(() => {});
    toast(action === "delete" ? "توکن حذف شد." : token.enabled ? "توکن غیرفعال شد." : "توکن فعال شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

const PLAN_TITLES = { starter: "شروع", pro: "حرفه‌ای", business: "کسب‌وکار", agency: "آژانس" };

async function loadGiftCodes() {
  const data = await api("/api/admin/gift-codes", { cacheTtl: 30000 });
  const body = $("#giftCodesBody");
  if (!body) return;
  body.innerHTML = (data.giftCodes || []).length
    ? data.giftCodes.map((g) => `<tr>
        <td dir="ltr">${esc(g.code)}</td>
        <td>${g.days ? `${faNum.format(g.days)} روز` : ""}${g.days && g.amount ? " + " : ""}${g.amount ? `${faNum.format(g.amount)} f-coin` : ""}</td>
        <td>${g.days ? esc(PLAN_TITLES[g.plan] || g.plan) : "—"}</td>
        <td>${g.usedBy ? "استفاده‌شده" : "آماده"}</td>
        <td><button class="btn btn-ghost btn-sm" data-delete-gift="${esc(g.code)}" type="button">حذف</button></td>
      </tr>`).join("")
    : `<tr><td colspan="5" class="empty">کدی وجود ندارد.</td></tr>`;
}

async function loadChats(preview, { append = false } = {}) {
  const body = $("#chatsBody");
  if (!body) return;
  try {
    const params = new URLSearchParams();
    if (state.chatQuery) params.set("q", state.chatQuery);
    params.set("limit", "50");
    if (append) params.set("offset", String(state.chatOffset || 0));
    else state.chatOffset = 0;
    const data = preview || (await api(`/api/admin/chats?${params.toString()}`, { cacheTtl: 30000 }));
    const chats = data.chats || [];
    const rowsHtml = chats.length
      ? chats
          .map(
            (chat) => `<tr>
        <td><input type="checkbox" data-chat-pick="${esc(chat.chatId)}" ${chat.status === "active" ? "" : "disabled"} /></td>
        <td dir="ltr">${esc(chat.title || chat.chatId)}</td>
        <td>${chat.type === "channel" ? "کانال" : "گروه"}</td>
        <td>${chat.lastActivityAt ? `${faNum.format(chat.daysIdle)} روز پیش` : "—"}</td>
        <td>${
          chat.status === "left"
            ? "خارج شده"
            : chat.status === "kept"
              ? "نگه‌داشته"
              : chat.stale
                ? "بی‌استفاده"
                : "فعال"
        }</td>
        <td><button class="btn btn-ghost btn-sm" data-chat-keep="${esc(chat.chatId)}" type="button">${chat.status === "kept" ? "فعال کردن" : "نگه‌داشتن"}</button></td>
      </tr>`
          )
          .join("")
      : `<tr><td colspan="6" class="empty">${
          state.chatQuery
            ? "چتی با این جست‌وجو پیدا نشد."
            : "چتی ثبت نشده است. ربات را به گروه یا کانال اضافه کنید."
        }</td></tr>`;
    if (append) body.insertAdjacentHTML("beforeend", rowsHtml);
    else body.innerHTML = rowsHtml;
    state.chatOffset = Number(data.nextOffset || chats.length || 0);
    const more = $("#chatMoreBtn");
    if (more) more.classList.toggle("hidden", !data.hasMore);
  } catch (error) {
    toast(error.message, "error");
  }
}

async function loadSubscriptions() {
  const body = $("#subsBody");
  if (!body) return;
  try {
    const data = await api("/api/admin/subscriptions", { cacheTtl: 30000 });
    setSwitch($("#subscriptionToggle"), !!data.enforcement);
    body.innerHTML = (data.customers || []).length
      ? data.customers
          .map((customer) => {
            const expires = customer.expiresAt
              ? Number(customer.daysLeft) > 0
                ? `${faNum.format(customer.daysLeft)} روز مانده`
                : "منقضی"
              : "بدون انقضا";
            return `<tr>
        <td>${esc(customer.name || customer.username)}<div class="cell-sub" dir="ltr">${esc(customer.username)}</div></td>
        <td>${esc(customer.plan || "-")}</td>
        <td>${expires}</td>
        <td>${customer.locked ? "متوقف" : "فعال"}</td>
        <td class="seg-actions">
          <button class="btn btn-soft btn-sm" data-sub-action="renew" data-sub-id="${customer.id}" type="button">تمدید ۱ ماه</button>
          <button class="btn btn-ghost btn-sm" data-sub-action="stop" data-sub-id="${customer.id}" type="button">توقف</button>
        </td>
      </tr>`;
          })
          .join("")
      : `<tr><td colspan="5" class="empty">مشتری‌ای ثبت نشده است.</td></tr>`;
  } catch (error) {
    toast(error.message, "error");
  }
}

$("#subsBody")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-sub-action]");
  if (!button) return;
  if (button.disabled) return;
  button.disabled = true;
  try {
    await api(`/api/admin/customers/${button.dataset.subId}/subscription`, {
      method: "POST",
      body: { action: button.dataset.subAction, months: 1 },
    });
    await loadSubscriptions();
    toast(button.dataset.subAction === "stop" ? "اشتراک متوقف شد." : "اشتراک یک ماه تمدید شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("#chatSearch")?.addEventListener("input", (event) => {
  state.chatQuery = event.target.value.trim();
  clearTimeout(state.chatSearchTimer);
  state.chatSearchTimer = setTimeout(() => loadChats(), 250);
});

$("#chatMoreBtn")?.addEventListener("click", () => loadChats(undefined, { append: true }));

$("#chatsBody")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-chat-keep]");
  if (!button) return;
  try {
    const data = await api(`/api/admin/chats/${encodeURIComponent(button.dataset.chatKeep)}/keep`, {
      method: "POST",
    });
    await loadChats(data);
    toast("وضعیت چت ذخیره شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#scanChatsBtn")?.addEventListener("click", async () => {
  try {
    const data = await api("/api/admin/chats/cleanup", {
      method: "POST",
      body: {
        mode: "preview",
        days: Number($("#cleanupDays").value) || 30,
        scope: $("#cleanupScope").value,
      },
    });
    await loadChats(data);
    toast(`${(data.candidates || []).length} چت بی‌استفاده پیدا شد.`);
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#leaveChatsBtn")?.addEventListener("click", async () => {
  const ids = $$("[data-chat-pick]:checked").map((input) => input.dataset.chatPick);
  if (!ids.length) {
    toast("اول چت‌ها را انتخاب کنید.", "error");
    return;
  }
  try {
    const data = await api("/api/admin/chats/cleanup", {
      method: "POST",
      body: { mode: "run", ids, days: Number($("#cleanupDays").value) || 30, scope: $("#cleanupScope").value },
    });
    await loadChats(data);
    toast(`ربات از ${(data.left || []).length} چت خارج شد.`);
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#secretaryToggle").addEventListener("click", () => {
  const button = $("#secretaryToggle");
  setSwitch(button, button.getAttribute("aria-pressed") !== "true");
});

$("#notifyToggle").addEventListener("click", () => {
  const button = $("#notifyToggle");
  setSwitch(button, button.getAttribute("aria-pressed") !== "true");
});

for (const id of ["bioClockToggle","welcomeToggle","autoReplyToggle","aiToggle","workHoursToggle","commandsToggle","firstChatAdToggle","conciseToggle","typingToggle","ttsToggle","videoNoteToggle","inboxForwardToggle","mediaHoursToggle","keywordDeleteToggle","deletedNotifyToggle","editedNotifyToggle","cooldownToggle","autoTagToggle","leadToggle","urgentToggle","followupToggle","holidayToggle","quietToggle","digestToggle","subscriptionToggle"]) {
  const btn = $("#" + id);
  if (btn) btn.addEventListener("click", () => {
    setSwitch(btn, btn.getAttribute("aria-pressed") !== "true");
  });
}

$("#workHours").addEventListener("click", (event) => {
  const button = event.target.closest(".switch");
  if (!button) return;
  const row = button.closest(".wh-row");
  const next = button.getAttribute("aria-pressed") !== "true";
  setSwitch(button, next);
  $$("input[type='time']", row).forEach((input) => {
    input.disabled = !next;
  });
});

$$("[data-away]").forEach((button) =>
  button.addEventListener("click", async () => {
    const value = Number(button.dataset.away);
    const awayUntil = value === 0 ? 0 : Date.now() + value;
    try {
      await api("/api/admin/settings", {
        method: "PUT",
        body: { settings: { away_until: String(awayUntil) } },
      });
      state.settings.away_until = String(awayUntil);
      $("#awayState").textContent =
        awayUntil > Date.now() ? `فعال تا ${formatDate(awayUntil)}` : "غیرفعال";
      await loadOverview();
      toast(value === 0 ? "حالت سکوت غیرفعال شد." : "حالت سکوت فعال شد.");
    } catch (error) {
      toast(error.message, "error");
    }
  })
);

let settingsSaveTimer = null;
let pendingSettings = null;
let settingsSaving = false;

function queueSettingsSave(payload, button) {
  pendingSettings = payload;
  if (button) {
    button.disabled = true;
    button.textContent = "در حال ذخیره…";
  }
  if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(flushSettingsSave, 450);
}

async function flushSettingsSave() {
  settingsSaveTimer = null;
  if (settingsSaving || !pendingSettings) return;
  const payload = pendingSettings;
  pendingSettings = null;
  settingsSaving = true;
  const button = $("#saveSettingsBtn");
  try {
    const data = await api("/api/admin/settings", { method: "PUT", body: { settings: payload } });
    state.settings = data.settings;
    renderSettings();
    __adminApiCache.clear();
    await loadOverview();
    toast("تنظیمات ذخیره شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    settingsSaving = false;
    if (button) {
      button.disabled = false;
      button.textContent = "ذخیره تنظیمات";
    }
    // A save arrived while the previous one was in flight: send the newest now.
    if (pendingSettings) queueSettingsSave(pendingSettings, button);
  }
}

$("#settingsForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const button = $("#saveSettingsBtn");
  const workHours = $$("#workHours .wh-row").map((row) => ({
    on: row.querySelector(".switch").getAttribute("aria-pressed") === "true",
    from: row.querySelector("[data-from]").value,
    to: row.querySelector("[data-to]").value,
  }));

  const newToken = $("#mainBotToken").value.trim();
  const payload = {
    secretary_enabled: $("#secretaryToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    notify_admin: $("#notifyToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    feature_bio_clock: $("#bioClockToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    feature_welcome: $("#welcomeToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    feature_auto_reply: $("#autoReplyToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    ai_enabled: $("#aiToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    ai_model: $("#aiModel").value.trim(),
    ai_max_chars: $("#aiMaxChars").value,
    ai_history: $("#aiHistory").value,
    ai_system_prompt: $("#aiSystemPrompt").value,
    feature_work_hours: $("#workHoursToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    feature_commands: $("#commandsToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    feature_first_chat_ad: $("#firstChatAdToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    concise_mode: $("#conciseToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    typing_indicator: $("#typingToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
     feature_tts: $("#ttsToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
   feature_video_note: $("#videoNoteToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
                   tts_voice: $("#ttsVoice")?.value || "en-US-AvaMultilingualNeural",
      tts_pitch: $("#ttsPitch")?.value || "0",
      tts_gender: $("#ttsGender")?.value || "female",
     voice_clone_url: $("#voiceCloneUrl")?.value || "",
     voice_clone_key: $("#voiceCloneKey")?.value || "",
     video_convert_url: $("#videoConvertUrl")?.value || "",
     video_convert_key: $("#videoConvertKey")?.value || "",
    tts_speed: $("#ttsSpeed")?.value || "0",
    tts_style: $("#ttsStyle")?.value || "friendly",
    admin_inbox_forward: $("#inboxForwardToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    first_chat_ad_text: $("#firstChatAdText").value,
    admin_chat_id: $("#adminChatId").value.trim(),
    timezone: $("#timezone").value.trim(),
    away_message: $("#awayMessage").value,
    ack_message: $("#ackMessage").value,
    greeting_message: $("#greetingMessage").value,
    media_photo_message: $("#mediaPhotoMessage").value,
    media_video_message: $("#mediaVideoMessage").value,
    media_voice_message: $("#mediaVoiceMessage").value,
    media_document_message: $("#mediaDocumentMessage").value,
    media_sticker_message: $("#mediaStickerMessage").value,
    media_location_message: $("#mediaLocationMessage").value,
    media_other_message: $("#mediaOtherMessage").value,
    media_reply_work_hours_only: $("#mediaHoursToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    deleted_notice_text: $("#deletedNoticeText").value,
    edited_notice_text: $("#editedNoticeText").value,
    reply_buttons: $("#replyButtons").value,
    quick_replies: $("#quickReplies").value,
    work_hours: workHours,
    away_until: state.settings?.away_until || "0",
    feature_cooldown: $("#cooldownToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    reply_cooldown_sec: $("#cooldownSec").value,
    feature_auto_tag: $("#autoTagToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    auto_tag_rules: $("#autoTagRules").value,
    feature_lead_capture: $("#leadToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    feature_urgent: $("#urgentToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    urgent_keywords: $("#urgentKeywords").value,
    feature_keyword_delete: $("#keywordDeleteToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    feature_deleted_notify: $("#deletedNotifyToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    feature_edited_notify: $("#editedNotifyToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    delete_keywords: $("#deleteKeywords").value,
    feature_followup: $("#followupToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    followup_hours: $("#followupHours").value,
    followup_text: $("#followupText").value,
    feature_holidays: $("#holidayToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    holiday_dates: $("#holidayDates").value,
    notify_quiet_hours: $("#quietToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    quiet_from: $("#quietFrom").value,
    quiet_to: $("#quietTo").value,
    feature_digest: $("#digestToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    digest_hour: $("#digestHour").value,
    subscription_enforcement: $("#subscriptionToggle").getAttribute("aria-pressed") === "true" ? "1" : "0",
    cleanup_days: $("#cleanupDays").value,
    cleanup_scope: $("#cleanupScope").value,
    cleanup_mode: $("#cleanupMode").value,
    cleanup_enabled: $("#cleanupMode").value === "auto" ? "1" : "0",
  };

  if (button.disabled) return;
  if (newToken) payload.main_bot_token = newToken;
  queueSettingsSave(payload, button);
});

async function refreshCacheStats() {
  const status = $("#cacheStatus");
  if (!status) return;
  try {
    const data = await api("/api/admin/cache", { cacheTtl: 5000 });
    status.textContent =
      `وضعیت کش سرور: تنظیمات ${formatNumber(data.settings || 0)} · ربات‌ها ${formatNumber(data.botSettings || 0)} · ` +
      `توکن ${formatNumber(data.botToken || 0)} · JSON عمومی ${formatNumber(data.publicJson || 0)}`;
  } catch {
    status.textContent = "وضعیت کش سرور: نامشخص";
  }
}

$("#clearCacheBtn")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال پاک کردن…";
  try {
    __adminApiCache.clear();
    if (typeof caches !== "undefined" && caches?.keys) {
      caches
        .keys()
        .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
        .catch(() => {});
    }
    const data = await api("/api/admin/cache/clear", { method: "POST" });
    await refreshCacheStats();
    toast("همهٔ کش‌ها پاک شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "پاک کردن همهٔ کش‌ها";
  }
});

$("#runBioClockBtn")?.addEventListener("click", async () => {
  try {
    const data = await api("/api/admin/bio-clock", { method: "POST" });
    toast(data.skipped ? "ساعت در بیو غیرفعال است." : "بیو به‌روزرسانی شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#createGiftCodeBtn")?.addEventListener("click", async () => {
  const code = $("#giftCodeInput")?.value?.trim() || "";
  const amount = Number($("#giftAmountInput")?.value || 0);
  const days = Number($("#giftDaysInput")?.value || 0);
  const plan = $("#giftPlanSelect")?.value || "pro";
  try {
    await api("/api/admin/gift-codes", { method: "POST", body: { code, amount, days, plan } });
    $("#giftCodeInput").value = "";
    await loadGiftCodes();
    toast("کد هدیه ساخته شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

document.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-delete-gift]");
  if (!btn) return;
  const code = btn.dataset.deleteGift;
  if (!confirm("کد " + code + " حذف شود؟")) return;
  try {
    await api("/api/admin/gift-codes/" + encodeURIComponent(code), { method: "DELETE" });
    await loadGiftCodes();
    toast("کد حذف شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});


$("#clearMainBotToken").addEventListener("click", async () => {
  if (!confirm("توکن ذخیره‌شده پاک شود و از توکن تنظیمات سرور استفاده شود؟")) return;
  try {
    const data = await api("/api/admin/settings", { method: "PUT", body: { settings: { main_bot_token: "" } } });
    state.settings = data.settings;
    renderSettings();
    await loadOverview();
    toast("توکن پاک شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

/* ------------------------------------------------------------------ */
/* rules                                                               */
/* ------------------------------------------------------------------ */

function renderRules() {
  const body = $("#rulesBody");
  const empty = $("#rulesEmpty");
  $("#rulesEmpty").classList.toggle("hidden", state.rules.length > 0);
  if (!state.rules.length) {
    body.innerHTML = "";
    return;
  }
  body.innerHTML = state.rules
    .map((rule) => {
      const keywords = parseJson(rule.keywords, []);
      const baseLabel =
        { contains: "شامل", exact: "دقیق", starts: "شروع با", all: "همه", regex: "regex" }[rule.match_type] ||
        "شامل";
      const windowLabel = rule.window_from ? ` · ${rule.window_from}–${rule.window_to}` : "";
      const typeLabel = `<span>${baseLabel}</span>${windowLabel ? `<div class="cell-sub">${esc(windowLabel.replace(" · ", ""))}</div>` : ""}`;
      return `<tr>
        <td><div class="cell-title">${esc(rule.name)}</div><div class="cell-sub">${esc(rule.reply)}</div></td>
        <td>${(Array.isArray(keywords) ? keywords : []).map((keyword) => `<span class="kw">${esc(keyword)}</span>`).join("")}</td>
        <td>${typeLabel}</td>
        <td>${formatNumber(rule.hits)}</td>
        <td><button class="switch" type="button" role="switch" aria-pressed="${Number(rule.enabled) === 1}" aria-checked="${Number(rule.enabled) === 1}" data-action="toggle-rule" data-id="${rule.id}" aria-label="فعال بودن ${esc(rule.name)}"></button></td>
        <td>
          <div class="row-actions">
            <button class="icon-btn" type="button" data-action="move-rule" data-dir="-1" data-id="${rule.id}" title="بالا بردن اولویت" aria-label="بالا بردن اولویت">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
            </button>
            <button class="icon-btn" type="button" data-action="move-rule" data-dir="1" data-id="${rule.id}" title="پایین آوردن اولویت" aria-label="پایین آوردن اولویت">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
            </button>
            <button class="icon-btn" type="button" data-action="edit-rule" data-id="${rule.id}" title="ویرایش" aria-label="ویرایش">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
            </button>
            <button class="icon-btn" type="button" data-action="delete-rule" data-id="${rule.id}" title="حذف" aria-label="حذف">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></svg>
            </button>
          </div>
        </td>
      </tr>`;
    })
    .join("");
  updateRuleTest();
}

async function loadRules() {
  const data = await api("/api/admin/rules");
  state.rules = data.rules;
  renderRules();
}

function openRuleModal(rule = null) {
  $("#ruleId").value = rule ? rule.id : "";
  $("#ruleModalTitle").textContent = rule ? "ویرایش قاعده" : "قاعده جدید";
  $("#ruleName").value = rule?.name || "";
  $("#ruleKeywords").value = rule ? parseJson(rule.keywords, []).join("، ") : "";
  $("#ruleMatch").value = rule?.match_type || "contains";
  $("#ruleWindowFrom").value = rule?.window_from || "";
  $("#ruleWindowTo").value = rule?.window_to || "";
  $("#rulePriority").value = rule?.priority ?? 100;
  $("#ruleReply").value = rule?.reply || "";
  $("#ruleEnabled").checked = rule ? Number(rule.enabled) === 1 : true;
  $("#ruleModal").classList.remove("hidden");
  setTimeout(() => $("#ruleName").focus(), 60);
}

function closeRuleModal() {
  $("#ruleModal").classList.add("hidden");
}

$("#newRuleBtn").addEventListener("click", () => openRuleModal());
$$("[data-close-modal]").forEach((element) => element.addEventListener("click", closeRuleModal));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeRuleModal();
});

$("#ruleForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("#ruleId").value;
  const payload = {
    name: $("#ruleName").value.trim(),
    keywords: $("#ruleKeywords").value,
    match_type: $("#ruleMatch").value,
    priority: Number($("#rulePriority").value) || 100,
    reply: $("#ruleReply").value.trim(),
    enabled: $("#ruleEnabled").checked,
    window_from: $("#ruleWindowFrom").value,
    window_to: $("#ruleWindowTo").value,
  };
  const submit = $("#ruleForm button[type='submit']");
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    if (id) {
      await api(`/api/admin/rules/${id}`, { method: "PUT", body: payload });
    } else {
      await api("/api/admin/rules", { method: "POST", body: payload });
    }
    closeRuleModal();
    await loadRules();
    await loadOverview();
    toast(id ? "قاعده ویرایش شد." : "قاعده ساخته شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

async function toggleRule(id) {
  const rule = state.rules.find((item) => Number(item.id) === id);
  if (!rule) return;
  try {
    await api(`/api/admin/rules/${id}`, {
      method: "PUT",
      body: { enabled: Number(rule.enabled) !== 1 },
    });
    await loadRules();
    await loadOverview();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function deleteRule(id) {
  const rule = state.rules.find((item) => Number(item.id) === id);
  if (!rule) return;
  if (!window.confirm(`قاعده «${rule.name}» حذف شود؟`)) return;
  try {
    await api(`/api/admin/rules/${id}`, { method: "DELETE" });
    await loadRules();
    await loadOverview();
    toast("قاعده حذف شد.");
  } catch (error) {
    toast(error.message, "error");
  }
}

function rulePayload(rule, priority) {
  return {
    name: rule.name,
    keywords: rule.keywords,
    match_type: rule.match_type,
    reply: rule.reply,
    enabled: Number(rule.enabled) === 1,
    priority,
    window_from: rule.window_from || "",
    window_to: rule.window_to || "",
  };
}

// The list is ordered by priority, so moving a rule up swaps it with the one
// above. Equal priorities are nudged apart first, otherwise the swap would
// change nothing and the table would snap back to its id order.
async function moveRule(id, direction) {
  const index = state.rules.findIndex((rule) => Number(rule.id) === id);
  if (index < 0) return;
  const other = state.rules[index + direction];
  if (!other) {
    toast(
      direction < 0 ? "این قاعده بالاترین اولویت را دارد." : "این قاعده پایین‌ترین اولویت را دارد.",
      "error"
    );
    return;
  }
  const current = state.rules[index];
  let mine = Number(current.priority || 0);
  let theirs = Number(other.priority || 0);
  if (mine === theirs) {
    if (direction < 0) mine = Math.max(0, theirs - 1);
    else mine = Math.min(1000, theirs + 1);
  } else {
    [mine, theirs] = [theirs, mine];
  }
  try {
    await api(`/api/admin/rules/${other.id}`, { method: "PUT", body: rulePayload(other, theirs) });
    await api(`/api/admin/rules/${current.id}`, { method: "PUT", body: rulePayload(current, mine) });
    await loadRules();
    await loadOverview();
    toast("اولویت قواعد به‌روز شد.");
  } catch (error) {
    toast(error.message, "error");
  }
}

function updateRuleTest() {
  const box = $("#ruleTestResult");
  const text = $("#ruleTestInput").value.trim();
  if (!text) {
    box.innerHTML = `<span class="muted">نتیجه آزمایش اینجا نمایش داده می‌شود.</span>`;
    return;
  }
  // The same order the bot uses: lowest priority first, then the rule that
  // matched more keywords.
  const best = state.rules
    .filter((item) => Number(item.enabled) === 1)
    .map((item) => ({ rule: item, score: ruleMatchScore(text, item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => {
      const priorityA = Number(a.rule.priority || 0);
      const priorityB = Number(b.rule.priority || 0);
      if (priorityA !== priorityB) return priorityA - priorityB;
      return b.score - a.score;
    })[0];
  if (!best) {
    box.innerHTML = `<span class="muted">هیچ قاعده فعالی با این متن مطابقت ندارد؛ در این حالت منشی بر اساس ساعات کاری پاسخ می‌دهد.</span>`;
    return;
  }
  const windowNote = best.rule.window_from
    ? `<p class="muted">این قاعده فقط ${esc(best.rule.window_from)} تا ${esc(best.rule.window_to)} فعال است.</p>`
    : "";
  box.innerHTML = `<span class="hit">✓ قاعده «${esc(best.rule.name)}» اجرا می‌شود</span><p>${esc(best.rule.reply)}</p>${windowNote}`;
}

$("#ruleTestInput").addEventListener("input", updateRuleTest);

/* ------------------------------------------------------------------ */
/* inbox                                                               */
/* ------------------------------------------------------------------ */

function renderConversations() {
  const list = $("#conversationList");
  const items = state.conversations;
  if (!items.length) {
    list.innerHTML = `<div class="empty"><strong>گفتگویی نیست</strong><span>${state.convQuery ? "نتیجه‌ای پیدا نشد." : "اولین پیام که برسد، گفتگو ساخته می‌شود."}</span></div>`;
    return;
  }
  list.innerHTML = items
    .map((conversation) => {
      const active = state.activeContact?.chatId === conversation.chatId;
      const prefix = conversation.lastDirection === "in" ? "" : "شما: ";
      return `<button class="conv-item ${active ? "is-active" : ""}" type="button" data-action="open-chat" data-chat="${conversation.chatId}">
        ${contactAvatar(conversation.chatId, conversation.name)}
        <span class="conv-body">
          <span class="conv-top">
            <strong>${esc(conversation.name)}</strong>
            ${conversation.blocked ? '<span class="contact-pill danger">مسدود</span>' : ""}
            <time>${relativeTime(conversation.lastAt)}</time>
          </span>
          <span class="conv-preview">${esc(prefix + (conversation.lastText || "بدون پیام"))}</span>
        </span>
        ${conversation.unread ? `<span class="unread">${formatNumber(conversation.unread)}</span>` : ""}
      </button>`;
    })
    .join("");
}

async function loadConversations(silent = false) {
  try {
    const query = state.convQuery ? `?q=${encodeURIComponent(state.convQuery)}` : "";
    const data = await api(`/api/admin/conversations${query}`, { cacheTtl: 15000 });
    state.conversations = data.conversations;
    renderConversations();
    const badge = $("#navInboxCount");
    badge.textContent = formatNumber(data.unreadTotal);
    badge.classList.toggle("hidden", !data.unreadTotal);
  } catch (error) {
    if (!silent) toast(error.message, "error");
  }
}

function renderThread(messages) {
  const container = $("#threadMessages");
  if (!state.activeContact) return;
  const contact = state.activeContact;
  const header = $("#threadHeader");
  header.innerHTML = `
    ${contactAvatar(contact.chatId, contact.name)}
    <div class="thread-meta">
      <strong>${esc(contact.name)}</strong>
      <span>${contact.username ? `@${esc(contact.username)}` : `ID ${contact.chatId}`} · ${formatNumber(contact.msgCount)} پیام دریافتی</span>
      ${contact.business ? '<span class="chip ok">پاسخ از حساب شما</span>' : ""}
    </div>
    <div class="thread-actions">
      ${contact.blocked ? '<span class="contact-pill danger">مسدود</span>' : ""}
      <button class="btn btn-soft btn-sm" type="button" data-action="toggle-block" data-chat="${contact.chatId}">
        ${contact.blocked ? "رفع مسدودی" : "مسدودسازی"}
      </button>
      <button class="icon-btn" type="button" data-action="refresh-thread" aria-label="تازه‌سازی">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" /></svg>
      </button>
    </div>`;

  if (!messages.length) {
    container.innerHTML = `<div class="thread-empty"><strong>پیامی در این گفتگو نیست</strong></div>`;
    return;
  }

  container.innerHTML = messages
    .map((message) => {
      const direction = message.direction;
      const cls = direction === "in" ? "in" : direction === "auto" ? "auto" : "out";
      const tag = direction === "auto" ? '<span class="bubble-tag">پاسخ خودکار</span>' : "";
      const failed = String(message.status || "").startsWith("failed");
      const mediaType = String(message.media_type || message.mediaType || "text");
      const mediaMime = String(message.media_mime || message.mediaMime || "");
      const fileId = message.media_file_id || message.mediaFileId || null;
      const botId = message.bot_id || message.botId || "main";
      let mediaHtml = "";
      if (fileId && mediaType !== "text") {
        const url = `/api/admin/media/${encodeURIComponent(fileId)}?bot=${encodeURIComponent(botId)}`;
        const isVideoSticker = mediaType === "sticker" && /video|webm/i.test(mediaMime);
        const isAnimatedSticker = mediaType === "sticker" && /tgsticker/i.test(mediaMime);
        if (isAnimatedSticker) {
          mediaHtml = `<a class="bubble-media-link" href="${url}" target="_blank" rel="noopener">${esc(message.media_name || "استیکر متحرک")}</a>`;
        } else if (mediaType === "photo" || (mediaType === "sticker" && !isVideoSticker)) {
          mediaHtml = `<img class="bubble-media" src="${url}" alt="" loading="lazy" />`;
        } else if (mediaType === "animation" || mediaType === "video" || mediaType === "video_note" || isVideoSticker) {
          mediaHtml = `<video class="bubble-media" src="${url}" controls playsinline muted loop></video>`;
        } else if (mediaType === "audio" || mediaType === "voice") {
          mediaHtml = `<audio class="bubble-media-audio" src="${url}" controls></audio>`;
        } else {
          mediaHtml = `<a class="bubble-media-link" href="${url}" target="_blank" rel="noopener">${esc(message.media_name || message.mediaName || "فایل")}</a>`;
        }
      }
      const textHtml = message.text ? `<div class="bubble-text">${esc(message.text)}</div>` : "";
      return `<div class="bubble ${cls}">
        ${mediaHtml}
        ${textHtml}
        <span class="bubble-meta">
          ${tag}
          <span>${formatDate(message.created_at)}</span>
          ${failed ? '<span class="bubble-status">ارسال نشد</span>' : message.status === "simulated" ? '<span class="bubble-status" style="color:var(--amber)">آزمایشی</span>' : ""}
        </span>
      </div>`;
    })
    .join("");
  requestAnimationFrame(() => {
    const scroller = $("#threadMessages");
    scroller.scrollTop = scroller.scrollHeight;
  });
}

async function loadMessages(chatId, silent = false) {
  try {
    const data = await api(`/api/admin/conversations/${chatId}/messages`, { cacheTtl: 15000 });
    state.activeContact = data.contact;
    $("#threadEmpty").classList.add("hidden");
    $("#threadWrap").classList.remove("hidden");
    renderThread(data.messages);
    if (!silent) await loadConversations(true);
  } catch (error) {
    if (!silent) toast(error.message, "error");
  }
}

async function openChat(chatId) {
  if (state.view !== "inbox") await switchView("inbox");
  await loadMessages(chatId);
  renderConversations();
}

$("#conversationSearch").addEventListener("input", (event) => {
  state.convQuery = event.target.value.trim();
  clearTimeout(loadConversations.timer);
  loadConversations.timer = setTimeout(() => loadConversations(), 250);
});

$("#refreshInbox").addEventListener("click", async () => {
  await loadConversations();
  if (state.activeContact) await loadMessages(state.activeContact.chatId, true);
});

const attachBtn = $("#attachBtn");
const replyFile = $("#replyFile");
const replyFilePreview = $("#replyFilePreview");
if (attachBtn && replyFile) {
  attachBtn.addEventListener("click", () => replyFile.click());
  replyFile.addEventListener("change", () => {
    const f = replyFile.files && replyFile.files[0];
    if (!f) { replyFilePreview.classList.add("hidden"); replyFilePreview.innerHTML = ""; return; }
    replyFilePreview.classList.remove("hidden");
    replyFilePreview.innerHTML = `<span>📎 ${esc(f.name)} (${Math.round(f.size / 1024)}KB)</span> <button type="button" class="btn btn-soft btn-sm" id="clearAttach">حذف</button>`;
    const clear = $("#clearAttach");
    if (clear) clear.addEventListener("click", () => { replyFile.value = ""; replyFilePreview.classList.add("hidden"); replyFilePreview.innerHTML = ""; });
  });
}

$("#replyForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.activeContact) return;
  const input = $("#replyInput");
  const text = input.value.trim();
  const file = replyFile && replyFile.files && replyFile.files[0];
  if (!text && !file) return;
  const button = $("#replyForm button[type='submit']");
  if (button.disabled) return;
  button.disabled = true;
  try {
    let result;
    if (file) {
      const form = new FormData();
      if (text) form.append("text", text);
      form.append("file", file);
      result = await api(`/api/admin/conversations/${state.activeContact.chatId}/reply`, {
        method: "POST",
        body: form,
      });
      if (replyFile) replyFile.value = "";
      if (replyFilePreview) { replyFilePreview.classList.add("hidden"); replyFilePreview.innerHTML = ""; }
    } else {
      result = await api(`/api/admin/conversations/${state.activeContact.chatId}/reply`, {
        method: "POST",
        body: { text },
      });
    }
    input.value = "";
    input.style.height = "";
    await loadMessages(state.activeContact.chatId, true);
    await loadConversations(true);
    toast(result.simulated ? "پاسخ در حالت آزمایشی ثبت شد." : "پاسخ ارسال شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("#replyInput").addEventListener("input", (event) => {
  const element = event.target;
  element.style.height = "auto";
  element.style.height = `${Math.min(120, element.scrollHeight)}px`;
});

$("#replyInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    $("#replyForm").requestSubmit();
  }
});

async function toggleBlock(chatId) {
  if (!state.activeContact || state.activeContact.chatId !== chatId) return;
  try {
    await api(`/api/admin/contacts/${chatId}/block`, {
      method: "POST",
      body: { blocked: !state.activeContact.blocked },
    });
    await loadMessages(chatId, true);
    await loadConversations(true);
    toast(state.activeContact.blocked ? "مخاطب مسدود شد." : "مسدودی برداشته شد.");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ------------------------------------------------------------------ */
/* contacts                                                            */
/* ------------------------------------------------------------------ */

function contactStatus(contact) {
  if (contact.blocked) return "blocked";
  if (state.settings?.reply_scope === "approved" && !contact.approved) return "pending";
  return "active";
}

function renderContacts() {
  const query = normalizeText($("#contactSearch").value);
  const statusFilter = $("#contactStatusFilter")?.value || "";
  const items = state.contacts.filter((contact) => {
    if (statusFilter && contactStatus(contact) !== statusFilter) return false;
    if (!query) return true;
    return (
      normalizeText(contact.name).includes(query) ||
      normalizeText(contact.username || "").includes(query) ||
      String(contact.chatId).includes(query)
    );
  });
  $("#contactsEmpty").classList.toggle("hidden", items.length > 0);
  $("#contactsBody").innerHTML = items
    .map(
      (contact) => `<tr>
        <td style="width:32px"><input type="checkbox" class="contact-select" data-chat="${contact.chatId}" ${state.selectedContacts.has(String(contact.chatId)) ? "checked" : ""} /></td>
        <td>
          <div class="cell-title">${contactAvatar(contact.chatId, contact.name)}${esc(contact.name)}${contact.blocked ? ' <span class="contact-pill danger">مسدود</span>' : ""}${!contact.blocked && state.settings?.reply_scope === "approved" && !contact.approved ? ' <span class="contact-pill">تأییدنشده</span>' : ""}${contact.namePending ? ' <span class="contact-pill pending" title="نام و نام کاربری هنوز از تلگرام دریافت نشده">در حال دریافت…</span>' : ""}</div>
          ${contact.note ? `<div class="cell-sub">${esc(contact.note)}</div>` : ""}
        </td>
        <td style="direction:ltr;text-align:right">${contact.chatId}</td>
        <td>${(contact.tags || []).map((tag) => `<span class="tag">${esc(tag)}</span>`).join("") || "—"}</td>
        <td>${formatNumber(contact.msgCount)}${contact.unread ? ` <span class="kw">${formatNumber(contact.unread)} جدید</span>` : ""}</td>
        <td>${relativeTime(contact.lastSeen)}</td>
        <td>${contact.blocked ? "مسدود" : state.settings?.reply_scope === "approved" && !contact.approved ? "در انتظار تأیید" : "فعال"}</td>
        <td>
          <div class="row-actions">
            <button class="icon-btn" type="button" data-action="open-chat" data-chat="${contact.chatId}" title="گفتگو" aria-label="گفتگو">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z" /></svg>
            </button>
            <button class="icon-btn" type="button" data-action="edit-contact" data-chat="${contact.chatId}" title="برچسب و یادداشت" aria-label="برچسب و یادداشت">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.6 13.4 12 22l-9-1 1-9 8.6-8.6a2 2 0 0 1 2.8 0l5.2 5.2a2 2 0 0 1 0 2.8Z" /><path d="m15 5 4 4" /></svg>
            </button>
            <button class="icon-btn" type="button" data-action="approve-contact" data-chat="${contact.chatId}" data-approved="${contact.approved}" title="${contact.approved ? "لغو تأیید پاسخ" : "تأیید پاسخ"}" aria-label="${contact.approved ? "لغو تأیید پاسخ" : "تأیید پاسخ"}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 12.5 5 5L20 6.5" /></svg>
            </button>
            <button class="icon-btn" type="button" data-action="block-contact" data-chat="${contact.chatId}" data-blocked="${contact.blocked}" title="${contact.blocked ? "رفع مسدودی" : "مسدودسازی"}" aria-label="${contact.blocked ? "رفع مسدودی" : "مسدودسازی"}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9" /><path d="m5.6 5.6 12.8 12.8" /></svg>
            </button>
            <button class="icon-btn" type="button" data-action="delete-contact" data-chat="${contact.chatId}" title="حذف مخاطب" aria-label="حذف مخاطب">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15M10 11v6M14 11v6" /></svg>
            </button>
          </div>
        </td>
      </tr>`
    )
    .join("");
}

async function loadContacts() {
  const filter = $("#contactTagFilter");
  const tag = filter?.value || "";
  const data = await api(`/api/admin/contacts${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`);
  state.contacts = data.contacts;
  state.selectedContacts.clear();
  const selectAll = $("#contactSelectAll");
  if (selectAll) selectAll.checked = false;
  const scope = $("#replyScope");
  if (scope) scope.value = state.settings?.reply_scope === "approved" ? "approved" : "all";
  if (filter) {
    filter.innerHTML =
      `<option value="">همهٔ برچسب‌ها</option>` +
      (data.tags || [])
        .map((item) => `<option value="${esc(item)}"${item === tag ? " selected" : ""}>${esc(item)}</option>`)
        .join("");
  }
  renderContacts();
  if (state.view === "bot") refreshTagTargets(data.tags || []);
}

/* ---- demo members ----------------------------------------------------
   These rows exist only in the browser. Nothing here calls the API or the
   database, so real counts, real contacts and real messages stay untouched.
   They live behind a clear "نمایشی" banner and a visible badge in every row. */
const DEMO_MEMBER_COUNT = 2000;
const DEMO_PAGE_SIZE = 25;
const demoMembers = { page: 0, rows: null };

function demoMemberRows() {
  if (demoMembers.rows) return demoMembers.rows;
  const firstNames = ["علی", "رضا", "محمد", "حسین", "سارا", "مریم", "زهرا", "نگار", "امیر", "پویا", "کیانا", "مهدی", "فاطمه", "الهام", "آرمان", "نیما", "شیوا", "بهنام", "لیلا", "سعید"];
  const lastNames = ["احمدی", "رضایی", "محمدی", "کریمی", "حسینی", "موسوی", "صادقی", "نوری", "امینی", "جعفری", "قاسمی", "شریفی", "کاظمی", "یوسفی", "طاهری"];
  const tags = ["پرسش قیمت", "پیگیری", "مشتری", "ویژه"];
  let seed = 20261211;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed;
  };
  const now = Date.now();
  const rows = [];
  for (let i = 0; i < DEMO_MEMBER_COUNT; i += 1) {
    rows.push({
      name: `${firstNames[next() % firstNames.length]} ${lastNames[next() % lastNames.length]}`,
      username: `demo_${String(i + 1).padStart(4, "0")}`,
      chatId: 700000000 + i,
      tag: tags[next() % tags.length],
      msgCount: next() % 60,
      lastSeen: now - (next() % (14 * 86400000)),
    });
  }
  demoMembers.rows = rows;
  return rows;
}

function renderDemoMembers() {
  const body = $("#demoMembersBody");
  if (!body) return;
  const rows = demoMemberRows();
  const pages = Math.ceil(rows.length / DEMO_PAGE_SIZE);
  demoMembers.page = Math.min(Math.max(demoMembers.page, 0), pages - 1);
  const start = demoMembers.page * DEMO_PAGE_SIZE;
  body.innerHTML = rows
    .slice(start, start + DEMO_PAGE_SIZE)
    .map(
      (member, index) => `<tr>
        <td><span class="tag">نمایشی</span></td>
        <td>${esc(member.name)}</td>
        <td dir="ltr">${formatNumber(member.chatId)} <span class="tag" dir="ltr">@${esc(member.username)}</span></td>
        <td><span class="tag">${esc(member.tag)}</span></td>
        <td>${formatNumber(member.msgCount)}</td>
        <td>${relativeTime(member.lastSeen)}</td>
        <td>پاسخ نمی‌گیرد</td>
        <td dir="ltr">#${formatNumber(start + index + 1)}</td>
      </tr>`
    )
    .join("");
  const info = $("#demoPageInfo");
  if (info) info.textContent = `صفحهٔ ${formatNumber(demoMembers.page + 1)} از ${formatNumber(pages)} · ${formatNumber(rows.length)} عضو نمایشی`;
  const prev = $("#demoPrev");
  const next = $("#demoNext");
  if (prev) prev.disabled = demoMembers.page === 0;
  if (next) next.disabled = demoMembers.page >= pages - 1;
}

function setDemoMembers(open) {
  const note = $("#demoMembersNote");
  const wrap = $("#demoMembersWrap");
  const real = document.querySelector('[data-page="contacts"] > .card > .table-wrap:not(#demoMembersWrap)');
  const form = $("#addContactForm");
  note?.classList.toggle("hidden", !open);
  wrap?.classList.toggle("hidden", !open);
  real?.classList.toggle("hidden", open);
  form?.classList.toggle("hidden", open);
  if (open) renderDemoMembers();
}

$("#demoMembersBtn")?.addEventListener("click", () => setDemoMembers(true));
$("#demoMembersClose")?.addEventListener("click", () => setDemoMembers(false));
$("#demoPrev")?.addEventListener("click", () => {
  demoMembers.page -= 1;
  renderDemoMembers();
});
$("#demoNext")?.addEventListener("click", () => {
  demoMembers.page += 1;
  renderDemoMembers();
});

$("#addContactForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = $("#addContactQuery").value.trim();
  const name = $("#addContactName").value.trim();
  const button = $("#addContactBtn");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال افزودن…";
  try {
    // A numeric id is stored right away; the panel fills in the name and
    // @username once the background Telegram lookup returns.
    const result = await api("/api/admin/contacts", { method: "POST", body: { query, name } });
    $("#addContactQuery").value = "";
    $("#addContactName").value = "";
    await loadContacts();
    toast(result?.profilePending ? "مخاطب اضافه شد؛ اطلاعات پروفایل از تلگرام تکمیل می‌شود." : "مخاطب اضافه شد.");
    // The background profile lookup lands a moment later (3s timeout).
    if (result?.profilePending) setTimeout(() => loadContacts().catch(() => {}), 3500);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "افزودن مخاطب";
  }
});

$("#contactSearch").addEventListener("input", renderContacts);
$("#contactTagFilter")?.addEventListener("change", () => loadContacts().catch((error) => toast(error.message, "error")));
$("#contactStatusFilter")?.addEventListener("change", renderContacts);
$("#contactSelectAll")?.addEventListener("change", (event) => {
  const checked = event.target.checked;
  const visible = Array.from(document.querySelectorAll(".contact-select")).map((el) => el.dataset.chat);
  visible.forEach((chat) => {
    if (checked) state.selectedContacts.add(String(chat)); else state.selectedContacts.delete(String(chat));
  });
  document.querySelectorAll(".contact-select").forEach((el) => { el.checked = checked; });
  updateContactBulkBar();
});
document.addEventListener("change", (event) => {
  const target = event.target;
  if (!target || !target.classList || !target.classList.contains("contact-select")) return;
  const chat = target.dataset.chat;
  if (target.checked) state.selectedContacts.add(String(chat)); else state.selectedContacts.delete(String(chat));
  updateContactBulkBar();
});
function updateContactBulkBar() {
  const bar = $("#contactBulkBar");
  const count = $("#contactBulkCount");
  if (!bar) return;
  const n = state.selectedContacts.size;
  if (count) count.textContent = `${n} مخاطب انتخاب شده`;
  bar.classList.toggle("hidden", n === 0);
}
async function bulkBlockContacts(blocked) {
  const chats = Array.from(state.selectedContacts);
  if (!chats.length) return;
  try {
    await Promise.all(chats.map((chat) => api(`/api/admin/contacts/${chat}/block`, { method: "POST", body: { blocked } })));
    state.selectedContacts.clear();
    await loadContacts();
    toast(blocked ? "مخاطبان انتخاب‌شده مسدود شدند." : "مسدودی مخاطبان انتخاب‌شده برداشته شد.");
  } catch (error) { toast(error.message, "error"); }
}
$("#contactBulkBlock")?.addEventListener("click", () => bulkBlockContacts(true));
$("#contactBulkUnblock")?.addEventListener("click", () => bulkBlockContacts(false));
$("#contactBulkClear")?.addEventListener("click", () => { state.selectedContacts.clear(); document.querySelectorAll(".contact-select").forEach((el) => { el.checked = false; }); const sa = $("#contactSelectAll"); if (sa) sa.checked = false; updateContactBulkBar(); });


$("#replyScope")?.addEventListener("change", async (event) => {
  const value = event.target.value === "approved" ? "approved" : "all";
  try {
    const data = await api("/api/admin/settings", { method: "PUT", body: { settings: { reply_scope: value } } });
    state.settings = data.settings;
    renderContacts();
    toast(
      value === "approved"
        ? "از این به بعد فقط مخاطبین تأییدشده پاسخ می‌گیرند."
        : "از این به بعد همهٔ مخاطبین (به‌جز مسدودها) پاسخ می‌گیرند."
    );
  } catch (error) {
    toast(error.message, "error");
    event.target.value = state.settings?.reply_scope === "approved" ? "approved" : "all";
  }
});

function openContactModal(chatId) {
  const contact = state.contacts.find((item) => Number(item.chatId) === Number(chatId));
  if (!contact) return;
  $("#contactChatId").value = contact.chatId;
  $("#contactTags").value = (contact.tags || []).join("، ");
  $("#contactNote").value = contact.note || "";
  $("#contactModalTitle").textContent = `برچسب‌های ${contact.name}`;
  $("#contactModal").classList.remove("hidden");
  setTimeout(() => $("#contactTags").focus(), 60);
}

function closeContactModal() {
  $("#contactModal").classList.add("hidden");
}

$$("[data-close-contact]").forEach((element) =>
  element.addEventListener("click", closeContactModal)
);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeContactModal();
});

$("#contactForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const chatId = Number($("#contactChatId").value);
  const submit = $("#contactForm button[type='submit']");
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    await api(`/api/admin/contacts/${chatId}/meta`, {
      method: "POST",
      body: { tags: $("#contactTags").value, note: $("#contactNote").value },
    });
    closeContactModal();
    await loadContacts();
    toast("برچسب و یادداشت ذخیره شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

async function approveContact(chatId, approved) {
  try {
    await api(`/api/admin/contacts/${chatId}/approve`, { method: "POST", body: { approved } });
    await loadContacts();
    toast(approved ? "مخاطب تأیید شد." : "تأیید مخاطب برداشته شد.");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function blockContact(chatId, blocked) {
  try {
    await api(`/api/admin/contacts/${chatId}/block`, { method: "POST", body: { blocked } });
    await loadContacts();
    if (state.activeContact?.chatId === chatId) await loadMessages(chatId, true);
    toast(blocked ? "مخاطب مسدود شد." : "مسدودی برداشته شد.");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ------------------------------------------------------------------ */
/* bot page                                                            */
/* ------------------------------------------------------------------ */

async function refreshLiveState() {
  await loadOverview();
  await loadAudit();
  if (state.view === "bot") await loadBotPage();
}

async function renewWebhook() {
  const data = await api("/api/admin/bot/connect", { method: "POST" });
  if (data.webhookUrl) state.webhookUrl = data.webhookUrl;
  await refreshLiveState();
  return data;
}

async function refreshBusinessCheck() {
  const data = await api("/api/admin/business/refresh", { method: "POST" });
  state.business = data;
  await refreshLiveState();
  return data;
}

async function renewBotWebhook(id) {
  const data = await api(`/api/admin/bots/${encodeURIComponent(id)}/connect`, { method: "POST" });
  if (data.main) state.bots = { main: data.main, bots: data.bots || [] };
  await refreshLiveState();
  return data;
}

function webhookIssueReason(status) {
  if (status.webhookIssue === "remote_primary") {
    return "وبهوک روی نسخهٔ اصلی ثبت شده است؛ این نسخه پشتیبان عمداً آن را تغییر نمی‌دهد.";
  }
  if (status.webhookIssue === "invalid_token") {
    return "تلگرام توکن این ربات را رد می‌کند (Unauthorized)؛ تا توکن عوض نشود هیچ وبهوکی ثبت نمی‌شود.";
  }
  if (status.webhookIssue === "check_failed") {
    return "بررسی وبهوک با تلگرام انجام نشد؛ خطای شبکه یا پاسخ نامعتبر تلگرام را ببینید.";
  }
  if (status.webhookIssue === "token_unreadable") {
    return "توکن رمزنگاری‌شدهٔ این ربات قابل خواندن نیست؛ ربات را حذف و با توکن جدید دوباره اضافه کنید.";
  }
  if (status.webhookIssue === "unauthorized") {
    return "تلگرام برای وبهوک ثبت‌شده خطای ۴۰۱ می‌گیرد؛ یعنی به‌روزرسانی‌ها بدون هدر امن می‌رسند.";
  }
  if (status.webhookIssue === "missing_secret") {
    return "کلید امن وبهوک در تنظیمات ذخیره نشده است.";
  }
  return "آدرس وبهوک ثبت‌شده با کلید امن این نسخه نمی‌خواند و از استقرار قبلی مانده است.";
}

function renderBotStatus() {
  const overview = state.overview;
  const settings = state.settings;
  if (!overview || !settings) return;
  const status = overview.status;
  const badge = $("#connectionBadge");
  if (status.tokenConfigured) {
    // A registered webhook that Telegram rejects (401) or that still carries an
    // old secret is not "connected", even though getWebhookInfo reports a URL.
    badge.textContent = status.tokenInvalid
      ? "توکن نامعتبر"
      : status.webhookStale
        ? "نیازمند به‌روزرسانی"
        : status.webhookConfigured
          ? "متصل"
          : "نیازمند اتصال";
    badge.className = `badge ${status.webhookConfigured && !status.webhookStale && !status.tokenInvalid ? "ok" : "warn"}`;
  } else {
    badge.textContent = "حالت آزمایشی";
    badge.className = "badge warn";
  }

  const webhookRows = [
    [
      "توکن ربات",
      status.tokenInvalid
        ? "ذخیره شده · نامعتبر (Unauthorized)"
        : status.tokenConfigured
          ? "ذخیره شده"
          : "تنظیم نشده",
    ],
    ["یوزرنیم ربات", status.botUsername ? `@${esc(status.botUsername)}` : "—"],
    [
      "وبهوک",
      status.webhookRemote
        ? `روی نسخهٔ اصلی · ${esc(status.primaryOrigin || "")}`
        : status.tokenInvalid
        ? "بررسی نشد · توکن نامعتبر"
        : status.webhookConfigured
          ? "ثبت شده"
          : status.webhookError
            ? "خطا در بررسی با تلگرام"
            : status.webhookSimulated
              ? "فقط محلی · بدون توکن"
              : "ثبت نشده",
    ],
    ["کلید امن وبهوک", settings.webhookSecretMasked ? esc(settings.webhookSecretMasked) : "—"],
    ["حالت منشی", status.secretary ? "روشن" : "خاموش"],
    ["منطقه زمانی", esc(settings.timezone || "")],
  ];
  if (status.webhookError) {
    webhookRows.push(["خطای بررسی تلگرام", `<code dir="ltr">${esc(status.webhookError)}</code>`]);
  }
  if (status.webhookLastError) {
    webhookRows.push(["آخرین خطای تلگرام", `<code dir="ltr">${esc(status.webhookLastError)}</code>`]);
  }
  if (Number(status.webhookPending) > 0) {
    webhookRows.push(["در انتظار پردازش", `${formatNumber(status.webhookPending)} به‌روزرسانی`]);
  }

  $("#botStatus").innerHTML = webhookRows
    .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");

  const webhookAlert = $("#webhookAlert");
  if (webhookAlert) {
    if (status.webhookRemote) {
      webhookAlert.innerHTML =
        `<strong>وبهوک این نسخه غیرفعال است</strong>` +
        `<span>این استقرار، نسخهٔ پشتیبان است. وبهوک تلگرام روی نسخهٔ اصلی ثبت شده و همان نسخه تنها دریافت‌کنندهٔ پیام‌هاست؛ اینجا وضعیت گمراه‌کننده نشان داده نمی‌شود و عملیات وبهوک بسته است.</span>` +
        `<span class="notice-meta"><code dir="ltr">${esc(status.primaryOrigin || "PRIMARY_ORIGIN")}</code></span>`;
      webhookAlert.classList.remove("hidden");
    } else if (status.tokenInvalid) {
      webhookAlert.innerHTML =
        `<strong>توکن ربات معتبر نیست · Unauthorized</strong>` +
        `<span>تلگرام این توکن را رد می‌کند؛ بنابراین هیچ وبهوکی ثبت نمی‌شود و پیام‌ها به ربات نمی‌رسند. توکن را در BotFather دوباره بسازید و در Secrets به نام <code dir="ltr">TELEGRAM_BOT_TOKEN</code> جایگزین کنید.</span>` +
        (status.webhookError
          ? `<span class="notice-meta">پاسخ تلگرام: <code dir="ltr">${esc(status.webhookError)}</code></span>`
          : "");
      webhookAlert.classList.remove("hidden");
    } else if (status.webhookStale) {
      webhookAlert.innerHTML =
        `<strong>وبهوک قدیمی · نیازمند به‌روزرسانی</strong>` +
        `<span>${webhookIssueReason(status)} با دکمهٔ زیر وبهوک را با <code dir="ltr">secret_token</code> دوباره ثبت کنید؛ تا آن موقع پیام‌های تلگرام با خطای ۴۰۱ رد می‌شوند.</span>` +
        (status.webhookLastError
          ? `<span class="notice-meta">آخرین خطای تلگرام: <code dir="ltr">${esc(status.webhookLastError)}</code></span>`
          : "") +
        `<span class="notice-meta">${formatNumber(Number(status.webhookPending) || 0)} به‌روزرسانی در انتظار پردازش</span>` +
        `<div class="notice-actions"><button class="notice-btn" type="button" data-action="renew-webhook">ثبت دوبارهٔ وبهوک</button></div>`;
      webhookAlert.classList.remove("hidden");
    } else if (status.webhookError) {
      webhookAlert.innerHTML =
        `<strong>بررسی وبهوک با تلگرام ناموفق بود</strong>` +
        `<span>وضعیت وبهوک قابل تأیید نیست؛ ممکن است مشکل شبکه باشد. یک‌بار دیگر تلاش کنید.</span>` +
        `<span class="notice-meta">پاسخ تلگرام: <code dir="ltr">${esc(status.webhookError)}</code></span>` +
        `<div class="notice-actions"><button class="notice-btn" type="button" data-action="renew-webhook">بررسی دوباره</button></div>`;
      webhookAlert.classList.remove("hidden");
    } else {
      webhookAlert.classList.add("hidden");
      webhookAlert.innerHTML = "";
    }
  }

  $("#webhookUrl").value = state.webhookUrl || "";
  $("#webhookUrl").placeholder = status.webhookRemote
    ? "این نسخه پشتیبان است؛ وبهوک روی نسخهٔ اصلی است"
    : status.webhookConfigured
    ? "برای دریافت آدرس کامل، دکمه اتصال را بزنید."
    : "پس از اتصال نمایش داده می‌شود";

  $("#botName").value = settings.bot_name || "";
  $("#botAbout").value = settings.bot_about || "";
  $("#botDescription").value = settings.bot_description || "";
  if ($("#botMenuButton")) {
    $("#botMenuButton").value = settings.bot_menu_button === "default" ? "default" : "commands";
  }
  state.liveProfile = null;
  renderCommands(parseJson(settings.bot_commands, []));
  updateProfilePreview();
  updateProfileMeta();
  loadLiveProfile();
}

let profileLiveSeq = 0;

async function loadLiveProfile({ applyProfile = false } = {}) {
  const seq = ++profileLiveSeq;
  try {
    const data = await api("/api/admin/bot/profile/live", { cacheTtl: 0 });
    if (seq !== profileLiveSeq) return null;
    state.liveProfile = data;
    if (data.username && state.settings) state.settings.bot_username = data.username;
    if (data.photo) state.botPhoto = data.photo;
    if (applyProfile && data.profile) {
      $("#botName").value = data.profile.name || "";
      $("#botAbout").value = data.profile.about || "";
      $("#botDescription").value = data.profile.description || "";
      if ($("#botMenuButton")) {
        $("#botMenuButton").value = data.profile.menuButton === "default" ? "default" : "commands";
      }
      renderCommands(data.profile.commands || []);
    }
    updateProfilePreview();
    updateProfileMeta();
    updateCommandsMeta();
    return data;
  } catch (error) {
    if (seq !== profileLiveSeq) return null;
    state.liveProfile = {
      ...(state.liveProfile || {}),
      connected: false,
      simulated: false,
      source: "saved",
      readError: error.message || "خطا",
    };
    updateProfileMeta();
    return null;
  }
}

function updateCharCount(id, value, max) {
  const el = $(id);
  if (el) el.textContent = `${formatNumber(value)}/${formatNumber(max)}`;
}

function updateProfilePreview() {
  if (!$("#botPreviewName")) return;
  const name = ($("#botName")?.value || "").trim();
  const about = ($("#botAbout")?.value || "").trim();
  const description = ($("#botDescription")?.value || "").trim();
  const username = state.liveProfile?.username || state.settings?.bot_username || "";
  $("#botPreviewName").textContent = name || "ربات بدون نام";
  $("#botPreviewUsername").textContent = username ? `@${username}` : "بدون یوزرنیم";
  $("#botPreviewAbout").textContent = about || description || "توضیحی برای ربات نوشته نشده است.";
  const link = $("#profileOpenLink");
  if (link) {
    if (username) {
      link.href = `https://t.me/${encodeURIComponent(username)}`;
      link.classList.remove("hidden");
    } else {
      link.classList.add("hidden");
    }
  }
  const img = $("#botProfilePhoto");
  const fallback = $("#botPhotoFallback");
  if (img && fallback) {
    if (state.botPhoto) {
      if (img.getAttribute("src") !== state.botPhoto) img.src = state.botPhoto;
      img.classList.remove("hidden");
      fallback.classList.add("hidden");
    } else {
      img.classList.add("hidden");
      fallback.classList.remove("hidden");
    }
  }
  updateCharCount("#botNameCount", ($("#botName")?.value || "").length, 64);
  updateCharCount("#botAboutCount", ($("#botAbout")?.value || "").length, 120);
  updateCharCount("#botDescriptionCount", ($("#botDescription")?.value || "").length, 512);
}

function updateProfileMeta() {
  const meta = $("#profileMeta");
  const badge = $("#profileSyncBadge");
  const live = state.liveProfile;
  const settings = state.settings || {};
  const syncedAt = Number(live?.syncedAt || settings.bot_profile_synced_at || 0) || 0;
  const rows = [];
  if (!live) {
    rows.push(["اتصال تلگرام", "در حال خواندن…"]);
  } else if (live.connected) {
    rows.push(["اتصال تلگرام", live.username ? `متصل · @${live.username}` : "متصل"]);
  } else if (live.simulated) {
    rows.push(["اتصال تلگرام", "حالت آزمایشی · توکن تنظیم نشده"]);
  } else {
    rows.push(["اتصال تلگرام", live.readError ? `خطا: ${live.readError}` : "تلگرام پاسخ نداد"]);
  }
  if (live?.botId) rows.push(["شناسه ربات", String(live.botId)]);
  if (live) {
    rows.push([
      "منبع نمایش",
      live.source === "live"
        ? `مستقیم از تلگرام${live.fetchedAt ? ` · ${formatDate(live.fetchedAt)}` : ""}`
        : "تنظیمات ذخیره‌شده",
    ]);
  }
  rows.push(["آخرین همگام‌سازی", syncedAt ? formatDate(syncedAt) : "هنوز انجام نشده"]);
  if (meta) {
    meta.innerHTML = rows
      .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${esc(value)}</strong></div>`)
      .join("");
  }
  if (badge) {
    if (!live) {
      badge.textContent = "در حال خواندن…";
      badge.className = "badge";
    } else if (live.connected && live.source === "live") {
      badge.textContent = "همگام با تلگرام";
      badge.className = "badge ok";
    } else if (live.connected) {
      badge.textContent = "متصل · مقادیر ذخیره‌شده";
      badge.className = "badge";
    } else if (live.simulated) {
      badge.textContent = "حالت آزمایشی";
      badge.className = "badge warn";
    } else {
      badge.textContent = "بدون اتصال";
      badge.className = "badge warn";
    }
  }
}

const BOT_COMMAND_LIMIT = 20;

function validateCommands() {
  const rows = $$("#commandsList .command-row").map((row) => {
    const inputs = $$("input", row);
    return { commandInput: inputs[0], descInput: inputs[1] };
  });
  const seen = new Set();
  const commands = [];
  const errors = [];
  rows.forEach(({ commandInput, descInput }) => {
    const command = String(commandInput?.value || "").trim().toLowerCase();
    const description = String(descInput?.value || "").trim();
    commandInput?.classList.remove("invalid");
    descInput?.classList.remove("invalid");
    if (!command && !description) return;
    if (!/^[a-z0-9_]{1,32}$/.test(command)) {
      commandInput?.classList.add("invalid");
      errors.push(`دستور «${command || "خالی"}» فقط حروف کوچک انگلیسی، عدد و _ می‌پذیرد.`);
    } else if (seen.has(command)) {
      commandInput?.classList.add("invalid");
      errors.push(`دستور /${command} تکراری است.`);
    }
    if (!description) {
      descInput?.classList.add("invalid");
      errors.push(`برای دستور /${command || "—"} یک توضیح بنویسید.`);
    }
    if (command && description && !seen.has(command)) {
      seen.add(command);
      commands.push({ command, description });
    }
  });
  if (commands.length > BOT_COMMAND_LIMIT) {
    errors.push(`حداکثر ${formatNumber(BOT_COMMAND_LIMIT)} دستور مجاز است.`);
  }
  return { commands, errors };
}

function updateCommandsMeta() {
  const { commands, errors } = validateCommands();
  updateCharCount("#commandsCount", commands.length, BOT_COMMAND_LIMIT);
  const hint = $("#commandsHint");
  if (!hint) return;
  if (errors.length) {
    hint.textContent = errors[0];
    hint.classList.remove("hidden");
  } else {
    hint.textContent = "";
    hint.classList.add("hidden");
  }
}

function renderCommands(commands) {
  const list = $("#commandsList");
  list.innerHTML = "";
  (Array.isArray(commands) ? commands : []).forEach((command) => addCommandRow(command));
  if (!list.children.length) addCommandRow({ command: "start", description: "شروع" });
  updateCommandsMeta();
}

function addCommandRow(command = { command: "", description: "" }) {
  const row = document.createElement("div");
  row.className = "command-row";
  row.innerHTML = `
    <input type="text" value="${esc(command.command || "")}" placeholder="start" aria-label="دستور" maxlength="32" />
    <input type="text" value="${esc(command.description || "")}" placeholder="توضیح فارسی" aria-label="توضیح" maxlength="256" />
    <button class="icon-btn" type="button" data-action="remove-command" aria-label="حذف دستور">✕</button>`;
  $("#commandsList").appendChild(row);
}

function renderBusiness() {
  const data = state.business;
  const badge = $("#businessBadge");
  if (!badge) return;
  const connections = data?.connections || [];
  const ready = connections.filter((item) => item.isEnabled && item.canReply && !item.checkError);

  if (!data?.tokenConfigured) {
    badge.textContent = "در انتظار توکن";
    badge.className = "badge warn";
  } else if (!connections.length) {
    badge.textContent = "متصل نیست";
    badge.className = "badge warn";
  } else {
    badge.textContent = `${formatNumber(connections.length)} اتصال`;
    badge.className = `badge ${ready.length === connections.length ? "ok" : "warn"}`;
  }

  const list = $("#businessStatus");
  if (list) {
    if (!data?.tokenConfigured) {
      list.innerHTML = `<div class="empty"><strong>توکن ربات تنظیم نشده</strong><span>TELEGRAM_BOT_TOKEN را در Secrets بگذارید.</span></div>`;
    } else if (!connections.length) {
      list.innerHTML = `<div class="empty"><strong>هنوز حسابی وصل نشده</strong><span>Secretary Mode را روشن و ربات را در Chat Automation اضافه کنید؛ حساب‌ها پس از اتصال اینجا ظاهر می‌شوند.</span></div>`;
    } else {
      list.innerHTML = connections
        .map((item) => {
          const stateLabel = item.checkError
            ? "خطا در بررسی"
            : !item.isEnabled
              ? "غیرفعال"
              : !item.canReply
                ? "بدون اجازه پاسخ"
                : "متصل";
          const tone = stateLabel === "متصل" ? "ok" : "warn";
          const owner = item.ownerName || item.ownerUsername
            ? `${item.ownerName || "بدون نام"}${item.ownerUsername ? ` · @${item.ownerUsername}` : ""}`
            : "حساب مدیر";
          const rows = [
            ["حساب تلگرام", item.name || "بدون نام"],
            ["یوزرنیم", item.username ? `@${item.username}` : "—"],
            ["کاربر (مالک)", owner],
            ["ربات", item.botName || "ربات اصلی"],
            ["اجازه پاسخ", item.canReply ? "روشن" : "خاموش — پاسخ خودکار ارسال نمی‌شود"],
            ["اجازه خواندن پیام", item.canReadMessages ? "روشن" : "خاموش"],
            ["وضعیت", item.isEnabled ? "فعال" : "غیرفعال"],
            ["اتصال از", formatDate(item.connectedAt)],
            ["شناسه اتصال", `${String(item.id).slice(0, 10)}…`],
            ["آخرین بررسی خودکار", formatDate(item.lastCheckedAt || data.checkedAt)],
          ];
          if (item.checkError) rows.push(["خطای بررسی", item.checkError]);
          return `<div class="business-item">
            <div class="business-item-head">
              <strong>${esc(item.name || item.username || "حساب بدون نام")}</strong>
              <span class="badge ${tone}">${stateLabel}</span>
            </div>
            <div class="status-list">
              ${rows
                .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${esc(value)}</strong></div>`)
                .join("")}
            </div>
          </div>`;
        })
        .join("");
    }
  }

  const businessAlert = $("#businessAlert");
  if (businessAlert) {
    const blocks = [];
    for (const item of connections.filter((c) => c.checkError)) {
      blocks.push(`<div class="notice-block">
            <strong>بررسی خودکار اتصال ناموفق بود${item.name ? ` · ${esc(item.name)}` : item.botName ? ` · ${esc(item.botName)}` : ""}</strong>
            <span>تلگرام برای این اتصال خطا برگرداند: <code dir="ltr">${esc(item.checkError)}</code> — ممکن است اتصال قطع شده باشد. در تلگرام → Chat Automation دوباره وصل کنید و سپس بررسی را تکرار کنید.</span>
            <span class="notice-meta">آخرین بررسی خودکار: ${formatDate(item.lastCheckedAt || data.checkedAt)}</span>
            <div class="notice-actions"><button class="notice-btn" type="button" data-action="retry-business-check">بررسی دوبارهٔ اتصال</button></div>
          </div>`);
    }
    if (data?.errors?.length) {
      blocks.push(`<div class="notice-block">
            <strong>خطای آخرین بررسی دستی</strong>
            <span><code dir="ltr">${esc(data.errors[0].error)}</code></span>
          </div>`);
    }
    if (blocks.length) {
      businessAlert.innerHTML = blocks.join("");
      businessAlert.classList.remove("hidden");
    } else {
      businessAlert.classList.add("hidden");
      businessAlert.innerHTML = "";
    }
  }

  const link = $("#botOpenLink");
  const username = state.settings?.bot_username;
  if (link) {
    if (username) {
      link.href = `https://t.me/${encodeURIComponent(username)}`;
      link.textContent = `باز کردن @${username}`;
      link.classList.remove("hidden");
    } else {
      link.classList.add("hidden");
    }
  }
  const refreshBtn = $("#refreshBusinessBtn");
  if (refreshBtn) refreshBtn.disabled = !data?.tokenConfigured;
}

async function loadBotPage() {
  const [overview, settingsData, businessData, botsData, contactsData] = await Promise.all([
    api("/api/admin/overview"),
    api("/api/admin/settings"),
    api("/api/admin/business"),
    api("/api/admin/bots"),
    api("/api/admin/contacts"),
  ]);
  state.overview = overview;
  state.settings = settingsData.settings;
  state.business = businessData;
  state.bots = botsData;
  renderDashboard();
  renderBotStatus();
  renderBusiness();
  renderExtraBots();
  refreshTagTargets(contactsData.tags || []);
  await loadBroadcasts();
}

async function loadProfiles() {
  const data = await api("/api/admin/profiles");
  state.profiles = data;
  renderProfiles();
}

function renderProfiles() {
  const data = state.profiles || { bots: [], connections: [] };
  const bots = data.bots || [];
  const connections = data.connections || [];

  const connBadge = $("#profileConnBadge");
  if (connBadge) {
    const active = connections.filter((item) => Number(item.is_enabled)).length;
    connBadge.textContent = `${formatNumber(active)} از ${formatNumber(connections.length)} فعال`;
    connBadge.className = `badge ${connections.length && active === connections.length ? "ok" : connections.length ? "warn" : ""}`;
  }
  const connList = $("#profileConnections");
  if (connList) {
    connList.innerHTML = connections.length
      ? connections
          .map((item) => {
            const on = Number(item.is_enabled) === 1;
            const name = item.user_name || item.username || `حساب ${item.user_id || item.id}`;
            return `<div class="profile-row">
              <span class="avatar">${esc(initials(name))}</span>
              <div class="profile-body">
                <strong>${esc(name)}</strong>
                <span dir="ltr">${item.username ? `@${esc(item.username)}` : `ID ${esc(item.user_id || "—")}`} · ربات ${esc(item.bot_id || "main")}</span>
                <span>${on ? (Number(item.can_reply) ? "اجازهٔ پاسخ فعال" : "بدون اجازهٔ پاسخ") : "پاسخ‌دهی خاموش"}${item.check_error ? ` · ${esc(item.check_error)}` : ""}</span>
              </div>
              <button class="switch" type="button" role="switch" aria-checked="${on ? "true" : "false"}" aria-pressed="${on ? "true" : "false"}" data-action="profile-state" data-id="${esc(item.id)}" data-enabled="${on ? "true" : "false"}" aria-label="وضعیت ${esc(name)}"></button>
            </div>`;
          })
          .join("")
      : `<div class="empty"><strong>اتصالی ثبت نشده</strong><span>در تلگرام از Chat Automation ربات را وصل کنید؛ اتصال‌ها اینجا ساخته می‌شوند.</span></div>`;
  }

  const botBadge = $("#profileBotBadge");
  if (botBadge) botBadge.textContent = `${formatNumber(bots.length)} ربات`;
  const botList = $("#profileBots");
  if (botList) {
    botList.innerHTML = bots.length
      ? bots
          .map((bot) => {
            const name = bot.username ? `@${bot.username}` : bot.label || bot.id;
            const statusLabel = bot.status === "online" ? "آنلاین" : bot.status === "disabled" ? "خاموش" : "آفلاین";
            return `<div class="profile-row">
              <span class="avatar">${esc(initials(name))}</span>
              <div class="profile-body">
                <strong dir="auto">${esc(name)}</strong>
                <span>ربات ${esc(bot.id)} · ${bot.customer_id ? "حساب مشتری" : "حساب اصلی"}</span>
              </div>
              <span class="badge ${bot.status === "online" ? "ok" : "warn"}">${esc(statusLabel)}</span>
            </div>`;
          })
          .join("")
      : `<div class="empty"><strong>رباتی نیست</strong><span>از «ساخت ربات» توکن ربات را اضافه کنید.</span></div>`;
  }
}

$("#profileRefresh")?.addEventListener("click", async () => {
  const button = $("#profileRefresh");
  if (button.disabled) return;
  button.disabled = true;
  try {
    await api("/api/admin/business/refresh", { method: "POST" });
    await loadProfiles();
    toast("اتصال‌ها تازه شدند.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

function renderExtraBots() {
  const list = $("#extraBotsStatus");
  const alert = $("#extraBotsAlert");
  const empty = $("#extraBotsEmpty");
  const badge = $("#extraBotsBadge");
  if (!list || !alert) return;
  const bots = state.bots?.bots || [];
  const broken = bots.filter((bot) => bot.tokenInvalid || bot.webhookStale || bot.status === "error");
  badge.textContent = bots.length ? `${formatNumber(bots.length)} ربات` : "بدون ربات اضافه";
  badge.className = `badge ${broken.length ? "warn" : bots.length ? "ok" : ""}`;
  empty?.classList.toggle("hidden", bots.length > 0);

  const rows = [];
  const blocks = [];
  for (const bot of bots) {
    const name = bot.username ? `@${bot.username}` : bot.label || bot.id;
    const webhook = bot.tokenInvalid
      ? "توکن نامعتبر · Unauthorized"
      : bot.webhookStale
        ? "ثبت شده · نیازمند به‌روزرسانی"
        : bot.webhookError
          ? "خطا در بررسی با تلگرام"
          : bot.status === "online"
            ? "ثبت شده"
            : bot.status === "disabled"
              ? "خاموش"
              : "ثبت نشده";
    rows.push([`ربات ${esc(name)}`, webhook]);
    if (bot.webhookPending > 0) {
      rows.push([`در انتظار پردازش · ${esc(name)}`, `${formatNumber(bot.webhookPending)} به‌روزرسانی`]);
    }
    const error = bot.webhookError || bot.webhookLastError || bot.lastError;
    if (error) rows.push([`آخرین خطا · ${esc(name)}`, `<code dir="ltr">${esc(error)}</code>`]);
    if (bot.tokenInvalid) {
      blocks.push(`<div class="notice-block">
        <strong>توکن ${esc(name)} معتبر نیست · Unauthorized</strong>
        <span>تلگرام توکن ذخیره‌شده برای این ربات را رد می‌کند؛ وبهوک ثبت نمی‌شود و پیام‌ها دریافت نمی‌شوند. توکن جدید را از BotFather بگیرید، این ربات را حذف کنید و دوباره اضافه کنید.</span>
        ${bot.webhookError ? `<span class="notice-meta">پاسخ تلگرام: <code dir="ltr">${esc(bot.webhookError)}</code></span>` : ""}
        <div class="notice-actions"><button class="notice-btn" type="button" data-bot-action="remove" data-bot-id="${esc(bot.id)}">حذف ربات برای افزودن توکن جدید</button></div>
      </div>`);
    } else if (bot.webhookStale) {
      blocks.push(`<div class="notice-block">
        <strong>وبهوک ${esc(name)} نیازمند به‌روزرسانی است</strong>
        <span>${webhookIssueReason(bot)}</span>
        ${bot.webhookLastError ? `<span class="notice-meta">آخرین خطای تلگرام: <code dir="ltr">${esc(bot.webhookLastError)}</code></span>` : ""}
        <div class="notice-actions"><button class="notice-btn" type="button" data-action="bot-webhook-refresh" data-id="${esc(bot.id)}">ثبت دوبارهٔ وبهوک</button></div>
      </div>`);
    } else if (bot.status === "error" && bot.lastError) {
      blocks.push(`<div class="notice-block">
        <strong>وبهوک ${esc(name)} ثبت نشد</strong>
        <span>تلگرام خطا برگرداند: <code dir="ltr">${esc(bot.lastError)}</code></span>
        <div class="notice-actions"><button class="notice-btn" type="button" data-action="bot-webhook-refresh" data-id="${esc(bot.id)}">تلاش دوباره برای اتصال</button></div>
      </div>`);
    }
  }

  list.innerHTML = rows
    .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");
  alert.innerHTML = blocks.join("");
  alert.classList.toggle("hidden", blocks.length === 0);
}

/* ------------------------------------------------------------------ */
/* extra bots                                                          */
/* ------------------------------------------------------------------ */

function renderBots() {
  const data = state.bots;
  if (!data) return;
  const main = data.main || {};
  const badge = $("#botsBadge");
  badge.textContent = `${(data.bots || []).length} ربات`;
  badge.className = `badge ${main.tokenConfigured && !main.tokenInvalid ? "ok" : "warn"}`;

  const mainState = main.tokenInvalid
    ? "توکن نامعتبر · Unauthorized"
    : main.tokenConfigured
      ? "توکن از Secrets"
      : "بدون توکن";
  const mainWebhook = main.tokenInvalid
    ? "وبهوک بررسی نشد"
    : main.webhookError
      ? "خطا در بررسی وبهوک"
      : main.webhookConfigured
        ? "وبهوک ثبت شده"
        : "وبهوک ثبت نشده";
  const rows = [
    `<div class="bot-row">
       <div class="bot-body">
         <strong>@${esc(main.username || "ربات اصلی")}</strong>
         <small>${mainState} · ${mainWebhook}${main.webhookError ? ` · ${esc(main.webhookError)}` : ""}</small>
       </div>
       <span class="badge ${main.tokenInvalid ? "warn" : "ok"}">اصلی</span>
     </div>`,
  ];

  for (const bot of data.bots || []) {
    const online = bot.status === "online" && !bot.webhookStale;
    rows.push(`<div class="bot-row">
      <div class="bot-body">
        <strong>${bot.username ? `@${esc(bot.username)}` : esc(bot.label || bot.id)}</strong>
        <small>${bot.label ? `${esc(bot.label)} · ` : ""}${online ? "وبهوک فعال" : esc(bot.lastError || "وبهوک غیرفعال")}</small>
      </div>
      <div class="bot-actions">
        <span class="badge ${online ? "ok" : "warn"}">${bot.webhookStale ? "نیازمند به‌روزرسانی" : online ? "آنلاین" : bot.status === "disabled" ? "خاموش" : "خطا"}</span>
        <button class="btn btn-soft btn-sm" type="button" data-bot-action="connect" data-bot-id="${esc(bot.id)}">${online ? "تازه‌سازی" : "آنلاین کن"}</button>
        <button class="btn btn-soft btn-sm" type="button" data-bot-action="promote" data-bot-id="${esc(bot.id)}">ارتقا به ربات اصلی</button>
        <button class="icon-btn" type="button" data-bot-action="remove" data-bot-id="${esc(bot.id)}" aria-label="حذف ربات">✕</button>
      </div>
    </div>`);
  }

  $("#botList").innerHTML = rows.join("");
}

async function loadBots() {
  state.bots = await api("/api/admin/bots");
  renderBots();
  await loadMainBotUsers();
}

async function loadMainBotUsers() {
  if (state.role !== "admin") return;
  const data = await api("/api/admin/main-bot-users");
  state.mainUsers = data.users || [];
  renderMainBotUsers();
}

function renderMainBotUsers() {
  const list = $("#mainUsersList");
  if (!list) return;
  const users = state.mainUsers || [];
  const badge = $("#mainUsersBadge");
  if (badge) {
    badge.textContent = users.length ? `${formatNumber(users.length)} کاربر` : "بدون کاربر";
    badge.className = `badge ${users.length ? "ok" : ""}`;
  }
  if (!users.length) {
    list.innerHTML = `<div class="empty"><strong>کاربری اضافه نشده</strong><span>شناسهٔ تلگرام کاربر را وارد کنید تا روی ربات اصلی پشتیبانی شود.</span></div>`;
    return;
  }
  list.innerHTML = users
    .map((u) => {
      let extra = {};
      try { extra = JSON.parse(u.settings_json || "{}") || {}; } catch { extra = {}; }
      const name = u.name || u.username || `ID ${u.chat_id}`;
      const secretary = extra.secretary_enabled === undefined
        ? "پیش‌فرض ادمین"
        : extra.secretary_enabled === "1" ? "روشن" : "خاموش";
      return `<div class="main-user" data-chat-id="${esc(u.chat_id)}">
        <div class="profile-row">
          <span class="avatar">${esc(initials(name))}</span>
          <div class="profile-body">
            <strong dir="auto">${esc(name)}</strong>
            <span dir="ltr">${esc(u.chat_id)}${u.username ? ` · @${esc(u.username)}` : ""}</span>
            <span>منشی: ${esc(secretary)}</span>
          </div>
          <div class="inline-actions">
            <button class="btn btn-soft btn-sm" type="button" data-main-user-action="toggle" data-chat-id="${esc(u.chat_id)}">تنظیمات</button>
            <button class="icon-btn" type="button" data-main-user-action="remove" data-chat-id="${esc(u.chat_id)}" aria-label="حذف کاربر">✕</button>
          </div>
        </div>
        <form class="main-user-settings hidden" data-main-user-settings="${esc(u.chat_id)}">
          <label class="field"><span>حالت منشی</span><select data-key="secretary_enabled">
            <option value="" ${extra.secretary_enabled === undefined ? "selected" : ""}>پیش‌فرض ادمین</option>
            <option value="1" ${extra.secretary_enabled === "1" ? "selected" : ""}>روشن</option>
            <option value="0" ${extra.secretary_enabled === "0" ? "selected" : ""}>خاموش</option>
          </select></label>
          <label class="field"><span>پیام سکوت</span><textarea data-key="away_message" rows="2" maxlength="1000">${esc(extra.away_message || "")}</textarea></label>
          <label class="field"><span>پیام دریافت</span><textarea data-key="ack_message" rows="2" maxlength="1000">${esc(extra.ack_message || "")}</textarea></label>
          <label class="field"><span>منطقه زمانی</span><input data-key="timezone" type="text" list="timezones" dir="ltr" maxlength="64" placeholder="${esc(state.settings?.timezone || "Asia/Tehran")}" value="${esc(extra.timezone || "")}" /></label>
          <div class="field"><span>ساعات کاری</span><div class="work-hours user-work-hours" data-main-user-hours>${workHoursRows(workHoursEntries(extra.work_hours ?? state.settings?.work_hours))}</div></div>
          <div class="save-bar">
            <span>خالی = پیش‌فرض ادمین</span>
            <div class="inline-actions">
              <button class="btn btn-ghost btn-sm" type="button" data-main-user-action="reset" data-chat-id="${esc(u.chat_id)}">بازگشت به پیش‌فرض</button>
              <button class="btn btn-primary btn-sm" type="submit">ذخیره</button>
            </div>
          </div>
        </form>
      </div>`;
    })
    .join("");
}

$("#mainUserForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const chatId = $("#mainUserChatId").value.trim();
  const name = $("#mainUserName").value.trim();
  const username = $("#mainUserUsername").value.trim();
  const button = $("#addMainUserBtn");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال افزودن…";
  try {
    await api("/api/admin/main-bot-users", { method: "POST", body: { chat_id: chatId, name, username } });
    $("#mainUserChatId").value = "";
    $("#mainUserName").value = "";
    $("#mainUserUsername").value = "";
    await loadMainBotUsers();
    toast("کاربر به ربات اصلی اضافه شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "افزودن کاربر";
  }
});

$("#mainUsersList")?.addEventListener("click", async (event) => {
  const whSwitch = event.target.closest(".main-user-settings .wh-row .switch");
  if (whSwitch) {
    const row = whSwitch.closest(".wh-row");
    const next = whSwitch.getAttribute("aria-pressed") !== "true";
    setSwitch(whSwitch, next);
    $$("input[type='time']", row).forEach((input) => {
      input.disabled = !next;
    });
    return;
  }
  const button = event.target.closest("[data-main-user-action]");
  if (!button) return;
  const action = button.dataset.mainUserAction;
  const chatId = button.dataset.chatId;
  if (action === "toggle") {
    button.closest(".main-user")?.querySelector("[data-main-user-settings]")?.classList.toggle("hidden");
    return;
  }
  if (action === "reset" && !confirm("تنظیمات این کاربر به پیش‌فرض ادمین برگردد؟")) return;
  if (action === "remove" && !confirm("این کاربر از ربات اصلی حذف شود؟")) return;
  if (button.disabled) return;
  button.disabled = true;
  try {
    if (action === "reset") {
      await api(`/api/admin/main-bot-users/${encodeURIComponent(chatId)}/settings`, { method: "POST", body: { reset: true } });
      toast("تنظیمات به پیش‌فرض ادمین برگشت.");
    } else if (action === "remove") {
      await api(`/api/admin/main-bot-users/${encodeURIComponent(chatId)}`, { method: "DELETE" });
      toast("کاربر حذف شد.");
    }
    await loadMainBotUsers();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("#mainUsersList")?.addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-main-user-settings]");
  if (!form) return;
  event.preventDefault();
  const chatId = form.dataset.mainUserSettings;
  const secretaryField = form.querySelector('[data-key="secretary_enabled"]');
  const userHours = $$(".wh-row", form).map((row) => ({
    on: row.querySelector(".switch").getAttribute("aria-pressed") === "true",
    from: row.querySelector("[data-from]").value,
    to: row.querySelector("[data-to]").value,
  }));
  const adminHours = workHoursEntries(state.settings?.work_hours);
  const adminTimezone = (state.settings?.timezone || "Asia/Tehran").trim();
  const timezone = form.querySelector('[data-key="timezone"]').value.trim();
  const body = {
    secretary_enabled: secretaryField.value === "" ? null : secretaryField.value,
    away_message: form.querySelector('[data-key="away_message"]').value.trim(),
    ack_message: form.querySelector('[data-key="ack_message"]').value.trim(),
    timezone: !timezone || timezone === adminTimezone ? null : timezone,
    work_hours: JSON.stringify(userHours) === JSON.stringify(adminHours) ? null : userHours,
  };
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال ذخیره…";
  try {
    await api(`/api/admin/main-bot-users/${encodeURIComponent(chatId)}/settings`, { method: "POST", body });
    await loadMainBotUsers();
    toast("تنظیمات کاربر ذخیره شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "ذخیره";
  }
});

$("#addBotForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const token = $("#botToken").value.trim();
  const label = $("#botLabel").value.trim();
  const button = $("#addBotBtn");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال ساخت…";
  try {
    state.bots = await api("/api/admin/bots", { method: "POST", body: { token, label } });
    $("#botToken").value = "";
    $("#botLabel").value = "";
    renderBots();
    toast("ربات ساخته شد و وبهوک ثبت شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "ساخت و آنلاین‌سازی";
  }
});

$("#botList")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-bot-action]");
  if (!button) return;
  const { botAction, botId } = button.dataset;
  if (botAction === "remove" && !confirm("این ربات حذف شود؟ وبهوکش هم برداشته می‌شود.")) return;
  if (
    botAction === "promote" &&
    !confirm("این ربات جای ربات اصلی فعلی بنشیند؟ توکنش به‌عنوان توکن اصلی ذخیره می‌شود و وبهوک اصلی روی همین دامنه ست می‌شود.")
  )
    return;
  if (button.disabled) return;
  button.disabled = true;
  try {
    const suffix = botAction === "remove" ? "" : botAction === "promote" ? "/promote" : "/connect";
    state.bots = await api(`/api/admin/bots/${encodeURIComponent(botId)}${suffix}`, {
      method: botAction === "remove" ? "DELETE" : "POST",
    });
    renderBots();
    if (botAction === "promote") {
      toast(`@${state.bots.username || botId} ربات اصلی شد.`);
      await loadBots();
    } else {
      toast(botAction === "remove" ? "ربات حذف شد." : "وبهوک تازه شد.");
    }
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("#addCommand").addEventListener("click", () => {
  addCommandRow();
  updateCommandsMeta();
});
for (const id of ["botName", "botAbout", "botDescription"]) {
  $(id)?.addEventListener("input", updateProfilePreview);
}
$("#commandsList")?.addEventListener("input", updateCommandsMeta);
$("#profileRefreshBtn")?.addEventListener("click", async () => {
  const button = $("#profileRefreshBtn");
  if (!button || button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "در حال خواندن…";
  try {
    const data = await loadLiveProfile({ applyProfile: true });
    if (!data) {
      toast("خواندن پروفایل از تلگرام ناموفق بود.", "error");
    } else if (!data.connected) {
      toast(
        data.simulated
          ? "توکن ربات تنظیم نشده؛ مقادیر ذخیره‌شده نمایش داده شد."
          : "تلگرام پاسخ نداد؛ مقادیر ذخیره‌شده نمایش داده شد.",
        "error"
      );
    } else {
      toast(data.source === "live" ? "پروفایل از تلگرام خوانده شد." : "پروفایل ذخیره‌شده نمایش داده شد.");
    }
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

$("#connectBtn").addEventListener("click", async () => {
  const button = $("#connectBtn");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال اتصال…";
  try {
    const data = await renewWebhook();
    $("#webhookUrl").value = state.webhookUrl;
    toast(data.message || (data.username ? `ربات @${data.username} متصل شد.` : "وبهوک ثبت شد."));
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "اتصال / تازه‌سازی وبهوک";
  }
});

$("#refreshBotBtn").addEventListener("click", async () => {
  try {
    await loadBotPage();
    toast("وضعیت بررسی شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#refreshBusinessBtn").addEventListener("click", async () => {
  const button = $("#refreshBusinessBtn");
  const label = button.textContent;
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال بررسی…";
  try {
    const data = await refreshBusinessCheck();
    if (data.error === "token_missing") {
      toast("توکن ربات تنظیم نشده است.", "error");
    } else if (data.errors?.length) {
      toast(`تلگرام خطا داد: ${data.errors[0].error}`, "error");
    } else if ((data.connections || []).some((item) => item.isEnabled)) {
      toast("اتصال Business بررسی و تازه شد.");
    } else {
      toast("هنوز حسابی به ربات وصل نیست.");
    }
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

$("#copyWebhook").addEventListener("click", async () => {
  const value = $("#webhookUrl").value;
  if (!value) {
    toast("ابتدا ربات را متصل کنید.", "error");
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    toast("آدرس وبهوک کپی شد.");
  } catch {
    $("#webhookUrl").select();
    document.execCommand("copy");
    toast("آدرس وبهوک کپی شد.");
  }
});

$("#profileForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#saveProfileBtn");
  const { commands, errors } = validateCommands();
  if (errors.length) {
    toast(errors[0], "error");
    return;
  }

  const payload = {
    bot_name: $("#botName").value.trim(),
    bot_about: $("#botAbout").value.trim(),
    bot_description: $("#botDescription").value.trim(),
    bot_menu_button: $("#botMenuButton")?.value === "default" ? "default" : "commands",
    bot_commands: commands,
  };

  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال اعمال…";
  try {
    const data = await api("/api/admin/bot/profile", {
      method: "POST",
      body: { profile: payload },
    });
    profileLiveSeq += 1;
    const failed = (data.results || []).filter((item) => !item.ok && !item.simulated);
    const fullyLive = !data.simulated && !failed.length;
    if (state.settings) {
      Object.assign(state.settings, {
        bot_name: payload.bot_name,
        bot_about: payload.bot_about,
        bot_description: payload.bot_description,
        bot_menu_button: payload.bot_menu_button,
        bot_commands: JSON.stringify(commands),
        ...(data.syncedAt ? { bot_profile_synced_at: String(data.syncedAt) } : {}),
      });
    }
    if (state.liveProfile) {
      state.liveProfile = {
        ...state.liveProfile,
        syncedAt: data.syncedAt || state.liveProfile.syncedAt || 0,
        ...(data.profile ? { saved: data.profile } : {}),
        ...(fullyLive ? { source: "live", fetchedAt: Date.now() } : {}),
        ...(data.simulated ? { simulated: true } : {}),
      };
    }
    updateProfilePreview();
    updateProfileMeta();
    updateCommandsMeta();
    if (data.simulated) {
      toast("پروفایل ذخیره شد؛ چون توکن تنظیم نشده، در حالت آزمایشی ماند.");
    } else if (failed.length) {
      toast(
        `ذخیره شد، اما تلگرام برای ${formatNumber(failed.length)} مورد خطا داد: ${failed[0].description || failed[0].method}`,
        "error"
      );
    } else {
      toast("پروفایل با تلگرام همگام شد.");
    }
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "ذخیره و اعمال";
  }
});

const BROADCAST_STATUS = {
  pending: "در انتظار",
  sending: "در حال ارسال",
  sent: "ارسال شد",
  failed: "خطا",
  canceled: "لغو شد",
};

function refreshTagTargets(tags = []) {
  const select = $("#broadcastTag");
  if (!select) return;
  const current = select.value;
  select.innerHTML =
    `<option value="">همهٔ مخاطبین</option>` +
    tags.map((tag) => `<option value="${esc(tag)}">${esc(tag)}</option>`).join("");
  if (tags.includes(current)) select.value = current;
}

async function loadBroadcasts() {
  const data = await api("/api/admin/broadcasts");
  state.broadcasts = data.broadcasts || [];
  const list = $("#broadcastList");
  if (!list) return;
  list.innerHTML = state.broadcasts.length
    ? state.broadcasts
        .map((job) => {
          const counts = job.status === "sent"
            ? `${formatNumber(job.sent)} موفق · ${formatNumber(job.failed)} ناموفق · ${formatNumber(job.skipped)} ردشده`
            : `${formatNumber(job.sent)} ارسال تا این لحظه`;
          return `<div class="schedule-row">
            <div>
              <strong>${esc(job.text.slice(0, 70))}${job.text.length > 70 ? "…" : ""}</strong>
              <div class="cell-sub">${job.tag ? `برچسب: ${esc(job.tag)} · ` : "همه · "}${counts}</div>
            </div>
            <div class="row-actions">
              <time>${formatDate(job.due_at)}</time>
              <span class="badge">${BROADCAST_STATUS[job.status] || job.status}</span>
              ${job.status === "pending" ? `<button class="icon-btn" type="button" data-action="cancel-broadcast" data-id="${job.id}" title="لغو" aria-label="لغو">✕</button>` : ""}
            </div>
          </div>`;
        })
        .join("")
    : `<div class="empty"><strong>ارسالی ثبت نشده</strong><span>پیام فوری یا زمان‌بندی‌شده اینجا می‌آید.</span></div>`;
}

$("#broadcastBtn").addEventListener("click", async () => {
  const text = $("#broadcastText").value.trim();
  if (!text) {
    toast("متن پیام را بنویسید.", "error");
    return;
  }
  const tag = $("#broadcastTag").value;
  const dueRaw = $("#broadcastDue").value;
  const dueAt = dueRaw ? new Date(dueRaw).getTime() : 0;
  if (dueRaw && (!dueAt || dueAt <= Date.now() + 60_000)) {
    toast("زمان ارسال باید حداقل یک دقیقه بعد از الان باشد.", "error");
    return;
  }
  const target = tag ? `مخاطبین برچسب «${tag}»` : "همهٔ مخاطبین فعال";
  const question = dueAt
    ? `این پیام برای ${target} در ${formatDate(dueAt)} زمان‌بندی شود؟`
    : `این پیام همین حالا برای ${target} ارسال شود؟`;
  if (!window.confirm(question)) return;
  const button = $("#broadcastBtn");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال ارسال…";
  try {
    const data = await api("/api/admin/broadcast", {
      method: "POST",
      body: { text, confirm: true, tag, dueAt },
    });
    $("#broadcastText").value = "";
    $("#broadcastDue").value = "";
    await loadBroadcasts();
    toast(
      data.scheduled
        ? `زمان‌بندی شد برای ${formatDate(data.dueAt)}.`
        : `ارسال شد: ${formatNumber(data.sent)} موفق، ${formatNumber(data.failed)} ناموفق، ${formatNumber(data.skipped)} ردشده.`
    );
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "ارسال";
  }
});

/* ------------------------------------------------------------------ */
/* quick reply templates                                               */
/* ------------------------------------------------------------------ */

async function loadTemplates() {
  try {
    const data = await api("/api/admin/templates");
    state.templates = data.templates || [];
    renderTemplates();
  } catch {
    state.templates = [];
  }
}

function renderTemplates() {
  const list = $("#templateList");
  if (list) {
    list.innerHTML = state.templates.length
      ? state.templates
          .map(
            (template) => `<div class="template-item">
              <div><strong>${esc(template.title)}</strong><span>${esc(template.body)}</span></div>
              <div class="row-actions">
                <small class="muted">${formatNumber(template.uses)} استفاده</small>
                <button class="icon-btn" type="button" data-action="edit-template" data-id="${template.id}" title="ویرایش" aria-label="ویرایش قالب">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                </button>
                <button class="icon-btn" type="button" data-action="delete-template" data-id="${template.id}" title="حذف" aria-label="حذف قالب">✕</button>
              </div>
            </div>`
          )
          .join("")
      : `<div class="empty"><strong>قالبی نیست</strong><span>اولین پاسخ آماده را بسازید تا در گفتگو یک‌کلیکی درج شود.</span></div>`;
  }
  const chips = $("#templateChips");
  if (chips) {
    // Ready answers come first: they are short and cover the common questions.
    const quick = String(state.settings?.quick_replies || "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 12);
    chips.innerHTML =
      quick
        .map(
          (text, index) =>
            `<button class="quick-chip" type="button" data-action="use-quick-reply" data-index="${index}" title="${esc(text)}">${esc(text.slice(0, 26))}</button>`
        )
        .join("") +
      state.templates
        .map(
          (template) => `<button class="quick-chip" type="button" data-action="use-template" data-id="${template.id}">${esc(template.title)}</button>`
        )
        .join("");
  }
}

$("#templateForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("#templateForm button[type='submit']");
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const id = Number($("#templateId")?.value || 0);
    await api(id ? `/api/admin/templates/${id}` : "/api/admin/templates", {
      method: id ? "PUT" : "POST",
      body: { title: $("#templateTitle").value.trim(), body: $("#templateBody").value.trim() },
    });
    resetTemplateForm();
    await loadTemplates();
    toast(id ? "قالب به‌روز شد." : "قالب ساخته شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

function resetTemplateForm() {
  if ($("#templateId")) $("#templateId").value = "";
  if ($("#templateTitle")) $("#templateTitle").value = "";
  if ($("#templateBody")) $("#templateBody").value = "";
  if ($("#templateFormMode")) $("#templateFormMode").textContent = "قالب جدید";
  const submit = $("#templateForm button[type='submit']");
  if (submit) submit.textContent = "افزودن قالب";
}

function editTemplate(id) {
  const template = state.templates.find((item) => Number(item.id) === Number(id));
  if (!template) return;
  $("#templateId").value = template.id;
  $("#templateTitle").value = template.title || "";
  $("#templateBody").value = template.body || "";
  $("#templateFormMode").textContent = "ویرایش قالب";
  $("#templateForm button[type='submit']").textContent = "ذخیرهٔ تغییرات";
  $("#templateForm").scrollIntoView({ behavior: "smooth", block: "center" });
  $("#templateTitle").focus();
}

$("#templateCancel")?.addEventListener("click", resetTemplateForm);

function insertTemplate(id) {
  const template = state.templates.find((item) => Number(item.id) === Number(id));
  if (!template) return;
  const input = $("#replyInput");
  if (!input) return;
  const name = state.activeContact?.name || "";
  const today = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { dateStyle: "medium" }).format(new Date());
  const text = template.body
    .replace(/\{name\}/g, name)
    .replace(/\{username\}/g, state.activeContact?.username ? `@${state.activeContact.username}` : "")
    .replace(/\{chatId\}/g, state.activeContact?.chatId ? String(state.activeContact.chatId) : "")
    .replace(/\{date\}/g, today);
  input.value = input.value ? `${input.value}\n${text}` : text;
  input.focus();
  input.dispatchEvent(new Event("input"));
  api(`/api/admin/templates/${template.id}/use`, { method: "POST" })
    .then(() => loadTemplates())
    .catch(() => {});
}

/* ------------------------------------------------------------------ */
/* event log                                                           */
/* ------------------------------------------------------------------ */

async function loadEvents({ append = false } = {}) {
  if (!append) {
    state.eventBefore = 0;
    state.events = [];
  }
  const params = new URLSearchParams();
  if (state.eventQuery) params.set("q", state.eventQuery);
  if (state.eventAction) params.set("action", state.eventAction);
  if (state.eventBefore) params.set("before", String(state.eventBefore));
  const data = await api(`/api/admin/audit?${params.toString()}`, { cacheTtl: 30000 });
  state.events = append ? state.events.concat(data.events || []) : data.events || [];
  state.eventBefore = data.nextBefore || 0;
  state.eventHasMore = Boolean(data.hasMore);
  const filter = $("#eventActionFilter");
  if (filter && filter.options.length <= 1) {
    filter.innerHTML =
      `<option value="">همهٔ رویدادها</option>` +
      Object.entries(AUDIT_LABELS)
        .map(([key, label]) => `<option value="${key}">${esc(label)}</option>`)
        .join("");
    filter.value = state.eventAction;
  }
  const list = $("#eventList");
  if (!list) return;
  list.innerHTML = state.events.length
    ? state.events
        .map(
          (event) => `<div class="audit-item">
            <span class="audit-action">${esc(AUDIT_LABELS[event.action] || event.action)}</span>
            <span class="audit-detail">${esc(event.detail || "")}</span>
            ${event.ip ? `<span class="audit-ip">${esc(event.ip)}</span>` : ""}
            <time>${formatDate(event.created_at)}</time>
          </div>`
        )
        .join("")
    : `<div class="empty"><strong>رویدادی پیدا نشد</strong><span>فیلتر را تغییر بدهید یا بعداً نگاه کنید.</span></div>`;
  const more = $("#eventMoreBtn");
  if (more) more.classList.toggle("hidden", !state.eventHasMore);
}

$("#eventSearch")?.addEventListener("input", (event) => {
  state.eventQuery = event.target.value.trim();
  clearTimeout(loadEvents.timer);
  loadEvents.timer = setTimeout(() => loadEvents().catch((error) => toast(error.message, "error")), 250);
});

$("#eventActionFilter")?.addEventListener("change", (event) => {
  state.eventAction = event.target.value;
  loadEvents().catch((error) => toast(error.message, "error"));
});

$("#eventMoreBtn")?.addEventListener("click", () => {
  loadEvents({ append: true }).catch((error) => toast(error.message, "error"));
});

/* ------------------------------------------------------------------ */
/* panel users                                                         */
/* ------------------------------------------------------------------ */

async function loadUsers() {
  const data = await api("/api/admin/users");
  state.users = data.users || [];
  $("#usersEmpty")?.classList.toggle("hidden", state.users.length > 0);
  $("#usersBody").innerHTML = state.users
    .map(
      (user) => `<tr>
        <td><div class="cell-title">${esc(user.name || user.username)}</div><div class="cell-sub" dir="ltr">@${esc(user.username)}</div></td>
        <td><span class="badge">${esc(ROLE_LABELS[user.role] || user.role)}</span></td>
        <td>${user.last_login ? relativeTime(user.last_login) : "—"}</td>
        <td>
          <div class="row-actions">
            ${user.username === "admin" || user.username === state.user ? "" : `<button class="icon-btn" type="button" data-action="delete-user" data-username="${esc(user.username)}" title="حذف" aria-label="حذف کاربر">✕</button>`}
          </div>
        </td>
      </tr>`
    )
    .join("");
}

$("#userForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("#userForm button[type='submit']");
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const data = await api("/api/admin/users", {
      method: "POST",
      body: {
        username: $("#userUsername").value.trim(),
        name: $("#userName").value.trim(),
        password: $("#userPassword").value,
        role: $("#userRole").value,
      },
    });
    $("#userPassword").value = "";
    await loadUsers();
    toast(data.created ? "کاربر ساخته شد." : "کاربر به‌روزرسانی شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

/* ------------------------------------------------------------------ */
/* customers                                                           */
/* ------------------------------------------------------------------ */

state.sales = [];
const CUSTOMER_STATUS_LABELS = { active: "فعال", suspended: "غیرفعال", expired: "منقضی" };

function customerDateInput(value) {
  if (!Number(value)) return "";
  return new Date(Number(value)).toISOString().slice(0, 10);
}

// The admin sets the password here, but only a hash is stored. Showing the
// typed value once is the only way to hand it to the customer afterwards.
function renderCustomerCredentials(credentials) {
  const box = $("#customerCredentials");
  if (!box || !credentials) return;
  const site = String(state.overview?.status?.siteUrl || location.origin).replace(/\/+$/, "");
  const panelPath = String(state.overview?.status?.portalPath || "");
  const panel = panelPath ? `${site}${panelPath}` : "";
  state.customerCredentials = {
    username: credentials.username,
    password: credentials.password,
    site,
    panel,
  };
  box.classList.remove("hidden");
  box.innerHTML = `
    <strong>مشخصات ورود مشتری — همین حالا برای مشتری بفرستید</strong>
    <div class="status-list">
      <div class="status-row"><span>نام کاربری</span><strong dir="ltr" class="mono">${esc(credentials.username)}</strong></div>
      <div class="status-row"><span>رمز عبور</span><strong dir="ltr" class="mono">${esc(credentials.password)}</strong></div>
      ${panel ? `<div class="status-row"><span>پنل مشتری</span><strong dir="ltr">${esc(panel)}</strong></div>` : ""}
      <div class="status-row"><span>سایت</span><strong dir="ltr">${esc(site)}</strong></div>
    </div>
    <p class="hint-box">رمز فقط همین یک‌بار نمایش داده می‌شود؛ در دیتابیس هش آن ذخیره است.</p>
    <div class="notice-actions">
      <button class="notice-btn" type="button" data-action="copy-customer-credentials">کپی مشخصات</button>
      <button class="notice-btn" type="button" data-action="dismiss-customer-credentials">بستن</button>
    </div>`;
}

function updateSiteLink() {
  const link = $("#sideSiteLink");
  if (!link) return;
  const site = String(state.overview?.status?.siteUrl || location.origin).replace(/\/+$/, "");
  link.href = site;
  link.textContent = site;
}

function resetCustomerForm() {
  $("#customerId").value = "";
  ["#customerUsername", "#customerName", "#customerEmail", "#customerPhone", "#customerCompany", "#customerPassword", "#customerNote"].forEach((selector) => {
    const field = $(selector);
    if (field) field.value = "";
  });
  $("#customerUsername").disabled = false;
  $("#customerPlan").value = "starter";
  $("#customerStatus").value = "active";
  $("#customerPrice").value = "0";
  $("#customerLimit").value = "1";
  $("#customerExpires").value = "";
  $("#customerFormMode").textContent = "جدید";
  $("#customerSaveHint").textContent = "رمزنگاری‌شده در D1";
  $("#customerCredentials")?.classList.add("hidden");
  state.customerCredentials = null;
}

function editCustomer(id) {
  const customer = state.customers.find((item) => Number(item.id) === Number(id));
  if (!customer) return;
  $("#customerId").value = customer.id;
  $("#customerUsername").value = customer.username;
  $("#customerName").value = customer.name || "";
  $("#customerEmail").value = customer.email || "";
  $("#customerPhone").value = customer.phone || "";
  $("#customerCompany").value = customer.company || "";
  $("#customerPlan").value = customer.plan || "starter";
  $("#customerStatus").value = customer.status === "expired" ? "active" : customer.status || "active";
  $("#customerPrice").value = customer.price || 0;
  $("#customerLimit").value = customer.botLimit || 1;
  $("#customerExpires").value = customerDateInput(customer.expiresAt);
  $("#customerPassword").value = "";
  $("#customerNote").value = customer.note || "";
  $("#customerFormMode").textContent = `ویرایش #${customer.id}`;
  $("#customerSaveHint").textContent = "برای حفظ رمز فعلی، رمز را خالی بگذارید";
  $("#customerUsername").focus();
}

function renderCustomers() {
  const all = state.customers || [];
  const q = String(state.customerQuery || "").trim().toLowerCase();
  const data = q
    ? all.filter((item) =>
        [item.name, item.username, item.company, item.email, item.phone, item.planTitle]
          .some((value) => String(value || "").toLowerCase().includes(q))
      )
    : all;
  const total = data.length;
  const active = data.filter((item) => item.status === "active").length;
  const expiring = data.filter((item) => {
    const expires = Number(item.expiresAt || 0);
    return item.status === "active" && expires > 0 && expires <= Date.now() + 7 * 86400_000;
  }).length;
  const mrr = data.filter((item) => item.status === "active").reduce((sum, item) => sum + Number(item.price || 0), 0);
  $("#customersBadge").textContent = `${formatNumber(total)} مشتری`;
  $("#customersBadge").className = `badge ${total ? "ok" : "warn"}`;
  $("#customerStats").innerHTML = [
    ["کل", total],
    ["فعال", active],
    ["تمدید نزدیک", expiring],
    ["درآمد ماهانه", `${formatNumber(mrr)} ت`],
  ]
    .map(([label, value]) => `<article class="stat-card"><div><span class="stat-label">${label}</span><strong>${typeof value === "number" ? formatNumber(value) : value}</strong></div></article>`)
    .join("");
  $("#customersEmpty").classList.toggle("hidden", total > 0);
  $("#customersEmpty").innerHTML = all.length
    ? `<strong>مشتری‌ای پیدا نشد</strong><span>عبارت جستجو را عوض کنید.</span>`
    : `<strong>مشتری ساخته نشده</strong><span>اولین حساب را از فرم کنار بسازید.</span>`;
  $("#customersBody").innerHTML = data
    .map((customer) => `<tr>
      <td><div class="cell-title">${esc(customer.name || customer.username)}</div><div class="cell-sub" dir="ltr">@${esc(customer.username)}${customer.company ? ` · ${esc(customer.company)}` : ""}</div></td>
      <td><span class="badge ${customer.status === "active" ? "ok" : "warn"}">${esc(customer.planTitle)}</span><div class="cell-sub">${esc(CUSTOMER_STATUS_LABELS[customer.status] || customer.status)} · ${formatNumber(customer.price)} ت</div></td>
      <td>${formatNumber(customer.botCount)} / ${formatNumber(customer.botLimit)}<div class="cell-sub">${formatNumber(customer.contactCount)} مخاطب</div></td>
      <td>${customer.expiresAt ? formatDate(customer.expiresAt) : "بدون انقضا"}<div class="cell-sub">${
        customer.expiresAt
          ? Number(customer.expiresAt) < Date.now()
            ? "منقضی شده"
            : `${formatNumber(Math.ceil((Number(customer.expiresAt) - Date.now()) / 86400000))} روز مانده`
          : "بدون انقضا"
      } · ${customer.lastLogin ? relativeTime(customer.lastLogin) : "بدون ورود"}</div></td>
      <td><div class="row-actions"><button class="icon-btn" type="button" data-action="edit-customer" data-id="${customer.id}" title="ویرایش" aria-label="ویرایش مشتری">✎</button><button class="btn btn-ghost btn-sm" type="button" data-action="renew-customer" data-id="${customer.id}" title="تمدید یک ماه">＋۱ ماه</button><button class="icon-btn" type="button" data-action="copy-customer-link" data-id="${customer.id}" title="کپی لینک پنل" aria-label="کپی لینک پنل">🔗</button><button class="icon-btn" type="button" data-action="delete-customer" data-id="${customer.id}" title="حذف" aria-label="حذف مشتری">✕</button></div></td>
    </tr>`)
    .join("");
}

const SALE_STATUS_LABELS = { review: "در انتظار تأیید", awaiting_receipt: "در انتظار رسید" };

function renderSales() {
  const sales = state.sales || [];
  const badge = $("#salesBadge");
  if (badge) {
    badge.textContent = `${formatNumber(sales.length)} درخواست`;
    badge.className = `badge ${sales.length ? "warn" : ""}`;
  }
  const empty = $("#salesEmpty");
  if (empty) empty.classList.toggle("hidden", sales.length > 0);
  const body = $("#salesBody");
  if (!body) return;
  body.innerHTML = sales
    .map(
      (sale) => `<tr>
        <td><div class="cell-title">${esc(sale.name || sale.username || sale.chatId)}</div><div class="cell-sub" dir="ltr">${sale.username ? "@" + esc(sale.username) : esc(sale.chatId)}</div></td>
        <td>${esc(sale.planTitle)}<div class="cell-sub">${formatNumber(sale.months)} ماه</div></td>
        <td>${formatNumber(sale.amount)} ت</td>
        <td><span class="badge ${sale.status === "review" ? "warn" : ""}">${esc(SALE_STATUS_LABELS[sale.status] || sale.status)}</span></td>
        <td><div class="row-actions"><button class="icon-btn" type="button" data-action="approve-sale" data-id="${sale.id}" title="تأیید">✓</button><button class="icon-btn" type="button" data-action="reject-sale" data-id="${sale.id}" title="رد">✕</button></div></td>
      </tr>`
    )
    .join("");
}

// Plans whose price and discount the owner can edit from the panel.
const PLAN_PRICE_IDS = [
  ["starter", "Starter"],
  ["pro", "Pro"],
  ["business", "Business"],
  ["agency", "Agency"],
];

function renderPlanPricePreview() {
  const box = $("#planPricePreview");
  if (!box) return;
  const plans = state.billing?.plans || {};
  const lines = PLAN_PRICE_IDS.map(([id]) => {
    const title = plans[id]?.title || id;
    const base = Number($(`#planPrice${id[0].toUpperCase()}${id.slice(1)}`)?.value) || 0;
    const discount = Math.min(100, Math.max(0, Math.round(Number($(`#planDiscount${id[0].toUpperCase()}${id.slice(1)}`)?.value) || 0)));
    const final = discount ? Math.round((base * (100 - discount)) / 100) : base;
    if (!base) return `${title}: رایگان`;
    return discount
      ? `${title}: ${formatNumber(base)} ← ${formatNumber(discount)}٪ تخفیف ← ${formatNumber(final)} تومان`
      : `${title}: ${formatNumber(final)} تومان`;
  });
  box.textContent = lines.join(" · ");
}

function renderBillingSettings() {
  const data = state.billing;
  if (!data) return;
  $("#billingCard").value = data.card || "";
  $("#billingHolder").value = data.holder || "";
  $("#billingSupport").value = data.support || "";
  $("#billingNote").value = data.note || "";
  if ($("#billingReceipt")) $("#billingReceipt").value = data.receipt || "";
  if ($("#billingReceiptFail")) $("#billingReceiptFail").value = data.receiptFail || "";
  if ($("#gatewayMerchantId")) $("#gatewayMerchantId").value = data.gatewayMerchantId || "";
  if ($("#gatewaySandbox")) $("#gatewaySandbox").value = data.gatewaySandbox ? "1" : "0";
  $("#billingTrial").value = String(data.trialDays || 30);
  for (const [id] of PLAN_PRICE_IDS) {
    const suffix = `${id[0].toUpperCase()}${id.slice(1)}`;
    const plan = data.plans?.[id] || {};
    if ($(`#planPrice${suffix}`)) $(`#planPrice${suffix}`).value = String(Number(plan.price) || 0);
    if ($(`#planDiscount${suffix}`)) $(`#planDiscount${suffix}`).value = String(Number(plan.discount) || 0);
  }
  renderPlanPricePreview();
  $("#billingSettingsBadge").textContent = data.gatewayReady ? "درگاه فعال" : "کارت‌به‌کارت";
  $("#billingSettingsBadge").className = `badge ${data.gatewayReady ? "ok" : ""}`;
}


/* ---------- discount codes (customers page) ---------- */
function renderDiscounts() {
  const rows = state.discounts || [];
  const badge = $("#discountBadge");
  if (badge) badge.textContent = `${formatNumber(rows.length)} کد`;
  const empty = $("#discountsEmpty");
  if (empty) empty.classList.toggle("hidden", rows.length > 0);
  const body = $("#discountList");
  if (!body) return;
  body.innerHTML = rows
    .map(
      (item) => `<tr>
        <td><bdi dir="ltr">${esc(item.code)}</bdi></td>
        <td>${formatNumber(item.percent)}٪</td>
        <td>${formatNumber(item.uses)}${item.maxUses ? ` از ${formatNumber(item.maxUses)}` : ""}</td>
        <td><span class="badge ${item.active ? "ok" : ""}">${item.active ? "فعال" : "غیرفعال"}</span></td>
        <td><div class="row-actions">
          <button class="icon-btn" type="button" data-discount-delete="${esc(item.code)}" title="حذف کد" aria-label="حذف کد">🗑</button>
        </div></td>
      </tr>`
    )
    .join("");
}

$("#discountForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#discountSaveBtn");
  if (button.disabled) return;
  const code = $("#discountCode").value.trim().toUpperCase();
  const percent = Number($("#discountPercent").value) || 0;
  const maxUses = Number($("#discountMaxUses").value) || 0;
  if (code.length < 3) {
    toast("کد تخفیف حداقل ۳ نویسه باشد.", "error");
    return;
  }
  if (percent < 1 || percent > 100) {
    toast("درصد تخفیف باید بین ۱ تا ۱۰۰ باشد.", "error");
    return;
  }
  button.disabled = true;
  try {
    const data = await api("/api/admin/discounts", { method: "POST", body: { code, percent, maxUses } });
    state.discounts = data.discounts || [];
    renderDiscounts();
    $("#discountCode").value = "";
    $("#discountPercent").value = "10";
    $("#discountMaxUses").value = "0";
    toast("کد تخفیف ذخیره شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("#discountList")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-discount-delete]");
  if (!button) return;
  const code = button.dataset.discountDelete || "";
  if (!window.confirm(`کد تخفیف «${code}» حذف شود؟`)) return;
  try {
    const data = await api(`/api/admin/discounts/${encodeURIComponent(code)}`, { method: "DELETE" });
    state.discounts = data.discounts || [];
    renderDiscounts();
    toast("کد تخفیف حذف شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

async function loadCustomers() {
  const data = await api("/api/admin/customers");
  state.customers = data.customers || [];
  state.sales = await api("/api/admin/sales").then((result) => result.sales || []).catch(() => []);
  state.billing = await api("/api/admin/billing").catch(() => null);
  state.discounts = await api("/api/admin/discounts")
    .then((result) => result.discounts || [])
    .catch(() => []);
  renderBillingSettings();
  renderDiscounts();
  renderCustomers();
  renderSales();
  const link = $("#customerPortalLink");
  if (link) {
    const path = state.portalPath || "";
    link.textContent = path || "مسیر پنل تنظیم نشده";
    link.href = path || "#";
  }
}

function renderBotUsers() {
  const data = state.botUsers;
  if (!data) return;
  const users = data.users || [];
  const stats = data.stats || {};
  const badge = $("#botUsersBadge");
  if (badge) {
    badge.textContent = `${formatNumber(stats.total || users.length)} کاربر`;
    badge.className = `badge ${stats.total ? "ok" : ""}`;
  }
  const navBadge = $("#navBotUsersCount");
  if (navBadge) {
    const total = Number(stats.total || 0);
    navBadge.textContent = formatNumber(total);
    navBadge.classList.toggle("hidden", total === 0);
  }
  const statsNode = $("#botUserStats");
  if (statsNode) {
    statsNode.innerHTML = [
      ["کل کاربران", stats.total || 0],
      ["فعال ۲۴ ساعت", stats.active || 0],
      ["دارای رسید", stats.withReceipts || 0],
      ["مسدود", stats.blocked || 0],
    ]
      .map(([label, value]) => `<article class="stat-card"><div><span class="stat-label">${label}</span><strong>${formatNumber(value)}</strong></div></article>`)
      .join("");
  }
  const empty = $("#botUsersEmpty");
  if (empty) empty.classList.toggle("hidden", users.length > 0);
  const body = $("#botUsersBody");
  if (!body) return;
  body.innerHTML = users
    .map(
      (user) => `<tr>
        <td><div class="cell-title">${esc(user.name)}</div><div class="cell-sub" dir="ltr">${user.username ? "@" + esc(user.username) : ""}${user.username && user.chatId ? " · " : ""}${user.chatId ? esc(user.chatId) : ""}</div></td>
        <td>${esc(user.botLabel || user.botId)}</td>
        <td>${formatNumber(user.messageCount || user.msgCount)}</td>
        <td>${formatNumber(user.receiptCount)}</td>
        <td>${user.lastSeen ? relativeTime(user.lastSeen) : "—"}</td>
        <td><span class="badge ${user.blocked ? "warn" : user.approved ? "ok" : ""}">${user.blocked ? "مسدود" : user.approved ? "تأییدشده" : "عادی"}</span>${user.unread ? ` <span class="badge warn">${formatNumber(user.unread)} نخوانده</span>` : ""}</td>
        <td><button class="icon-btn" type="button" data-action="open-chat" data-chat="${user.chatId}" title="باز کردن گفتگو" aria-label="باز کردن گفتگو">💬</button></td>
      </tr>`
    )
    .join("");
}

async function loadBotUsers() {
  const params = new URLSearchParams();
  if (state.botUserQuery) params.set("q", state.botUserQuery);
  if (state.botUserStatus) params.set("status", state.botUserStatus);
  const suffix = params.toString() ? `?${params.toString()}` : "";
  state.botUsers = await api(`/api/admin/bot-users${suffix}`, { cacheTtl: 30000 });
  renderBotUsers();
}

let botUsersTimer = null;
$("#botUserSearch")?.addEventListener("input", () => {
  state.botUserQuery = $("#botUserSearch").value.trim();
  clearTimeout(botUsersTimer);
  botUsersTimer = setTimeout(() => loadBotUsers().catch((error) => toast(error.message, "error")), 250);
});
$("#botUserStatus")?.addEventListener("change", () => {
  state.botUserStatus = $("#botUserStatus").value;
  loadBotUsers().catch((error) => toast(error.message, "error"));
});
$("#botUsersRefresh")?.addEventListener("click", () => {
  loadBotUsers().catch((error) => toast(error.message, "error"));
});

const RECEIPT_STATUS_LABELS = { pending: "در انتظار بررسی", approved: "تأییدشده", rejected: "ردشده" };

function renderReceipts() {
  const rows = state.receipts || [];
  const badge = $("#receiptsBadge");
  if (badge) {
    badge.textContent = `${formatNumber(rows.length)} رسید`;
    badge.className = `badge ${rows.some((item) => item.status === "pending") ? "warn" : ""}`;
  }
  const navBadge = $("#navReceiptCount");
  if (navBadge) {
    const pending = rows.filter((item) => item.status === "pending").length;
    navBadge.textContent = formatNumber(pending);
    navBadge.classList.toggle("hidden", pending === 0);
  }
  const empty = $("#receiptsEmpty");
  if (empty) empty.classList.toggle("hidden", rows.length > 0);
  const body = $("#receiptsBody");
  if (!body) return;
  body.innerHTML = rows
    .map(
      (item) => `<tr>
        <td><div class="cell-title">${esc(item.name || item.username || item.chatId)}</div><div class="cell-sub" dir="ltr">${item.username ? "@" + esc(item.username) : esc(item.chatId)}</div></td>
        <td>${item.fileType === "photo" ? "عکس" : "فایل"}${item.fileId ? ` · <a href="/api/admin/media/${encodeURIComponent(item.fileId)}" target="_blank" rel="noopener">مشاهده</a>` : ""}</td>
        <td class="cell-sub">${esc(item.caption || "—")}</td>
        <td><span class="badge ${item.status === "approved" ? "ok" : item.status === "pending" ? "warn" : ""}">${esc(RECEIPT_STATUS_LABELS[item.status] || item.status)}</span></td>
        <td class="cell-sub">${formatDate(item.createdAt)}</td>
        <td>${item.status === "pending" ? `<div class="row-actions"><button class="icon-btn" type="button" data-action="approve-receipt" data-id="${item.id}" title="تأیید">✓</button><button class="icon-btn" type="button" data-action="reject-receipt" data-id="${item.id}" title="رد">✕</button></div>` : ""}</td>
      </tr>`
    )
    .join("");
}

async function loadReceipts() {
  const data = await api("/api/admin/receipts");
  state.receipts = data.receipts || [];
  renderReceipts();
}

$("#customerForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("#customerForm button[type='submit']");
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const data = await api("/api/admin/customers", {
      method: "POST",
      body: {
        id: Number($("#customerId").value) || 0,
        username: $("#customerUsername").value.trim(),
        name: $("#customerName").value.trim(),
        email: $("#customerEmail").value.trim(),
        phone: $("#customerPhone").value.trim(),
        company: $("#customerCompany").value.trim(),
        plan: $("#customerPlan").value,
        status: $("#customerStatus").value,
        price: Number($("#customerPrice").value) || 0,
        bot_limit: Number($("#customerLimit").value) || 1,
        expires_at: $("#customerExpires").value,
        password: $("#customerPassword").value,
        note: $("#customerNote").value.trim(),
      },
    });
    resetCustomerForm();
    await loadCustomers();
    if (data.credentials) renderCustomerCredentials(data.credentials);
    toast(data.created ? "مشتری ساخته شد." : "مشتری به‌روزرسانی شد.");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

$("#customerCancel")?.addEventListener("click", resetCustomerForm);

$("#billingSettingsForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  try {
    state.billing = await api("/api/admin/billing", {
      method: "PUT",
      body: {
        card: $("#billingCard").value.trim(),
        holder: $("#billingHolder").value.trim(),
        support: $("#billingSupport").value.trim(),
        note: $("#billingNote").value.trim(),
        receipt: $("#billingReceipt")?.value.trim() ?? "",
        receiptFail: $("#billingReceiptFail")?.value.trim() ?? "",
        gatewayMerchantId: $("#gatewayMerchantId")?.value.trim() ?? "",
        gatewaySandbox: $("#gatewaySandbox")?.value === "1",
        trialDays: Number($("#billingTrial").value) || 30,
        planPrices: Object.fromEntries(
          PLAN_PRICE_IDS.map(([id]) => [id, Number($(`#planPrice${id[0].toUpperCase()}${id.slice(1)}`).value) || 0])
        ),
        planDiscounts: Object.fromEntries(
          PLAN_PRICE_IDS.map(([id]) => [id, Number($(`#planDiscount${id[0].toUpperCase()}${id.slice(1)}`).value) || 0])
        ),
      },
    });
    renderBillingSettings();
    toast("تنظیمات پرداخت ذخیره شد");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});
for (const [id] of PLAN_PRICE_IDS) {
  const suffix = `${id[0].toUpperCase()}${id.slice(1)}`;
  $(`#planPrice${suffix}`)?.addEventListener("input", renderPlanPricePreview);
  $(`#planDiscount${suffix}`)?.addEventListener("input", renderPlanPricePreview);
}

$("#customerPlan")?.addEventListener("change", () => {
  // New customers start from the price the owner set in the billing form.
  const plans = {
    trial: [0, 1],
    starter: [0, 1],
    pro: [Number(state.billing?.plans?.pro?.price) || 490000, 1],
    business: [Number(state.billing?.plans?.business?.price) || 990000, 3],
    agency: [Number(state.billing?.plans?.agency?.price) || 1990000, 10],
  };
  const [price, limit] = plans[$("#customerPlan").value] || plans.starter;
  if (!$("#customerId").value) {
    $("#customerPrice").value = price;
    $("#customerLimit").value = limit;
  }
});

/* ------------------------------------------------------------------ */
/* delegated actions + polling                                         */
/* ------------------------------------------------------------------ */

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  const chatId = Number(target.dataset.chat);

  try {
    if (action === "server-check" || action === "server-cache-clear" || action === "server-repair-webhook" || action === "server-requeue" || action === "server-clear-dead" || action === "server-backup") {
      await runServerAction(action, target);
      return;
    }
    if (action === "approve-receipt" || action === "reject-receipt") {
      if (action === "reject-receipt" && !confirm("این رسید رد شود؟")) return;
      await api(`/api/admin/receipts/${target.dataset.id}/${action === "approve-receipt" ? "approve" : "reject"}`, {
        method: "POST",
      });
      await loadReceipts();
      toast(action === "approve-receipt" ? "رسید تأیید شد و به مشتری اطلاع داده شد." : "رسید رد شد و به مشتری اطلاع داده شد.");
      return;
    }
    if (action === "approve-sale" || action === "reject-sale") {
      if (action === "reject-sale" && !confirm("این درخواست رد شود؟")) return;
      await api(`/api/admin/sales/${target.dataset.id}/${action === "approve-sale" ? "approve" : "reject"}`, {
        method: "POST",
      });
      await loadCustomers();
      if (action === "approve-sale") await loadOverview();
      toast(action === "approve-sale" ? "حساب ساخته/تمدید شد و به مشتری اطلاع داده شد." : "درخواست رد شد.");
      return;
    }
    if (action === "open-chat") await openChat(chatId);
    else if (action === "edit-rule") openRuleModal(state.rules.find((rule) => Number(rule.id) === Number(target.dataset.id)));
    else if (action === "delete-rule") await deleteRule(Number(target.dataset.id));
    else if (action === "toggle-rule") await toggleRule(Number(target.dataset.id));
    else if (action === "move-rule")
      await moveRule(Number(target.dataset.id), Number(target.dataset.dir) || 1);
    else if (action === "refresh-thread") {
      if (state.activeContact) await loadMessages(state.activeContact.chatId, true);
    } else if (action === "toggle-block") await toggleBlock(chatId);
    else if (action === "block-contact") await blockContact(chatId, target.dataset.blocked !== "true");
    else if (action === "approve-contact") await approveContact(chatId, target.dataset.approved !== "true");
    else if (action === "edit-contact") openContactModal(chatId);
    else if (action === "delete-contact") {
      const contact = state.contacts.find((item) => Number(item.chatId) === chatId);
      if (!contact) return;
      if (!window.confirm(`مخاطب «${contact.name}» و همهٔ پیام‌هایش حذف شود؟ این کار برگشت‌پذیر نیست.`)) return;
      await api(`/api/admin/contacts/${chatId}`, { method: "DELETE" });
      if (state.activeContact?.chatId === chatId) {
        state.activeContact = null;
        $("#threadWrap")?.classList.add("hidden");
        $("#threadEmpty")?.classList.remove("hidden");
      }
      await loadContacts();
      toast("مخاطب حذف شد.");
    }
    else if (action === "edit-template") editTemplate(Number(target.dataset.id));
    else if (action === "profile-state") {
      const id = target.dataset.id;
      const enabled = target.dataset.enabled !== "true";
      target.disabled = true;
      try {
        await api(`/api/admin/profiles/${encodeURIComponent(id)}/state`, {
          method: "POST",
          body: { enabled },
        });
        await loadProfiles();
        toast(enabled ? "پاسخ‌دهی این پروفایل روشن شد." : "پاسخ‌دهی این پروفایل خاموش شد.");
      } catch (error) {
        target.disabled = false;
        throw error;
      }
    }
    else if (action === "use-template") insertTemplate(target.dataset.id);
    else if (action === "use-quick-reply") {
      const list = String(state.settings?.quick_replies || "")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const value = list[Number(target.dataset.index)] || "";
      const input = $("#replyInput");
      if (input && value) {
        input.value = input.value ? `${input.value}\n${value}` : value;
        input.focus();
      }
    }
    else if (action === "delete-template") {
      const id = Number(target.dataset.id);
      const template = state.templates.find((item) => Number(item.id) === id);
      if (!template) return;
      if (!window.confirm(`قالب «${template.title}» حذف شود؟`)) return;
      await api(`/api/admin/templates/${id}`, { method: "DELETE" });
      await loadTemplates();
      toast("قالب حذف شد.");
    } else if (action === "cancel-broadcast") {
      const id = Number(target.dataset.id);
      if (!window.confirm("این ارسال زمان‌بندی‌شده لغو شود؟")) return;
      await api(`/api/admin/broadcasts/${id}/cancel`, { method: "POST" });
      await loadBroadcasts();
      toast("ارسال لغو شد.");
    } else if (action === "delete-user") {
      const username = target.dataset.username;
      if (!window.confirm(`کاربر «${username}» حذف شود؟`)) return;
      await api(`/api/admin/users/${encodeURIComponent(username)}`, { method: "DELETE" });
      await loadUsers();
      toast("کاربر حذف شد.");
    } else if (action === "edit-customer") {
      editCustomer(Number(target.dataset.id));
    } else if (action === "delete-customer") {
      const id = Number(target.dataset.id);
      const customer = state.customers.find((item) => Number(item.id) === id);
      if (!customer) return;
      if (!window.confirm(`حساب «${customer.name || customer.username}» و همهٔ ربات‌هایش حذف شود؟ این کار برگشت‌پذیر نیست.`)) return;
      await api(`/api/admin/customers/${id}`, { method: "DELETE" });
      await loadCustomers();
      toast("مشتری حذف شد.");
    }
    else if (action === "remove-command") {
      target.closest(".command-row")?.remove();
      updateCommandsMeta();
    }
    else if (action === "renew-webhook") $("#connectBtn").click();
    else if (action === "retry-business-check") $("#refreshBusinessBtn").click();
    else if (action === "open-bot-page") await switchView("bot");
    else if (action === "go-view") await switchView(target.dataset.view);
    else if (action === "onboarding-secretary") $("#quickSecretary").click();
    else if (action === "dismiss-dashboard-result") {
      state.dashboardResult = null;
      renderDashboard();
    }     else if (action === "bot-webhook-refresh") {
      const id = target.dataset.id;
      target.disabled = true;
      target.textContent = "در حال ثبت…";
      try {
        const data = await renewBotWebhook(id);
        const bot = (data.bots || []).find((item) => item.id === id);
        const name = bot?.username ? `@${bot.username}` : bot?.label || bot?.id || id;
        state.dashboardResult =
          bot && !bot.webhookStale
            ? { ok: true, text: `وبهوک ${name} دوباره با secret_token ثبت شد.` }
            : {
                ok: false,
                text: `وبهوک ${name} ثبت شد ولی هنوز سالم نیست${bot?.webhookLastError ? `: ${bot.webhookLastError}` : "."}`,
              };
      } catch (error) {
        state.dashboardResult = { ok: false, text: error.message };
      }
      renderDashboard();
      renderExtraBots();
    } else if (action === "outbound-requeue" || action === "outbound-clear") {
      const clear = action === "outbound-clear";
      if (
        clear &&
        !window.confirm("همهٔ dead-letterها پاک شوند؟ متن خطا در رویدادها می‌ماند، ولی دیگر در صف بازپخش نیستند.")
      )
        return;
      target.disabled = true;
      try {
        const data = await api(`/api/admin/outbound/${clear ? "clear" : "requeue"}`, { method: "POST" });
        const count = clear ? Number(data.cleared || 0) : Number(data.requeued || 0);
        await loadOverview();
        toast(
          clear
            ? `${formatNumber(count)} dead-letter پاک شد.`
            : `${formatNumber(count)} پیام دوباره در صف بازپخش قرار گرفت.`
        );
      } catch (error) {
        target.disabled = false;
        throw error;
      }
    } else if (action === "copy-customer-credentials") {
      const creds = state.customerCredentials;
      if (!creds) return;
      const text = [
        `نام کاربری: ${creds.username}`,
        `رمز عبور: ${creds.password}`,
        creds.panel ? `پنل: ${creds.panel}` : "",
        creds.site ? `سایت: ${creds.site}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      try {
        await navigator.clipboard.writeText(text);
        toast("مشخصات ورود کپی شد.");
      } catch {
        toast(text);
      }
    } else if (action === "dismiss-customer-credentials") {
      state.customerCredentials = null;
      $("#customerCredentials")?.classList.add("hidden");
    } else if (action === "dashboard-webhook") {
      target.disabled = true;
      target.textContent = "در حال ثبت…";
      try {
        const data = await renewWebhook();
        state.dashboardResult = {
          ok: true,
          text:
            data.message ||
            (data.username
              ? `وبهوک @${data.username} با secret_token دوباره ثبت شد و آدرس جدید با این نسخه هم‌خوان است.`
              : "وبهوک با secret_token دوباره ثبت شد."),
        };
        toast("وبهوک تازه شد.");
      } catch (error) {
        state.dashboardResult = { ok: false, text: error.message };
      }
      renderDashboard();
    } else if (action === "dashboard-business") {
      target.disabled = true;
      target.textContent = "در حال بررسی…";
      try {
        const data = await refreshBusinessCheck();
        if (data.error === "token_missing") {
          state.dashboardResult = { ok: false, text: "توکن ربات تنظیم نشده است؛ TELEGRAM_BOT_TOKEN را در Secrets بگذارید." };
        } else if (data.errors?.length) {
          state.dashboardResult = { ok: false, text: `تلگرام خطا داد: ${data.errors[0].error}` };
        } else if ((data.connections || []).some((item) => item.isEnabled)) {
          state.dashboardResult = { ok: true, text: "اتصال Business بررسی شد و خطایی گزارش نشد." };
        } else {
          state.dashboardResult = { ok: true, text: "بررسی انجام شد؛ هنوز حسابی به ربات وصل نیست." };
        }
        toast(state.dashboardResult.ok ? "بررسی Business انجام شد." : "بررسی Business خطا داد.", state.dashboardResult.ok ? "success" : "error");
      } catch (error) {
        state.dashboardResult = { ok: false, text: error.message };
      }
      renderDashboard();
    }
  } catch (error) {
    toast(error.message, "error");
  }
});

setInterval(async () => {
  if (!state.loggedIn || document.hidden || state.view !== "inbox") return;
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    await loadConversations(true);
    if (state.activeContact) await loadMessages(state.activeContact.chatId, true);
  } catch {
    /* silent */
  } finally {
    state.refreshing = false;
  }
}, 12_000);

/* quick actions */
$("#quickSecretary").addEventListener("click", async () => {
  try {
    const next = state.overview?.status?.secretary ? "0" : "1";
    await api("/api/admin/settings", {
      method: "PUT",
      body: { settings: { secretary_enabled: next } },
    });
    await loadOverview();
    toast(next === "1" ? "منشی روشن شد." : "منشی خاموش شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#quickAway").addEventListener("click", async () => {
  try {
    await api("/api/admin/settings", {
      method: "PUT",
      body: { settings: { away_until: String(Date.now() + 4 * 3600_000) } },
    });
    await loadOverview();
    toast("حالت سکوت ۴ ساعته فعال شد.");
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#quickConnect").addEventListener("click", () => switchView("bot"));

init();

/* ------------------------------------------------------------------ */
/* site owner panel                                                    */
/* ------------------------------------------------------------------ */

const LEAD_STATUS_LABELS = {
  new: "تازه",
  contacted: "تماس گرفته شد",
  qualified: "واجد شرایط",
  won: "تبدیل شد",
  closed: "بسته",
};
const SITE_TOGGLE_IDS = {
  site_announcement_enabled: "#siteAnnouncementToggle",
  site_maintenance: "#siteMaintenanceToggle",
  site_analytics: "#siteAnalyticsToggle",
};
let leadSearchTimer = null;

function isSiteAdmin() {
  return state.role === "admin";
}

function siteFieldValue(id) {
  return $(id)?.value?.trim() ?? "";
}

function renderSiteSettings() {
  const site = state.site?.site;
  if (!site) return;
  const values = {
    "#siteTitle": site.site_title,
    "#siteBrand": site.site_brand,
    "#siteDescription": site.site_description,
    "#siteHeroTitle": site.site_hero_title,
    "#siteHeroLead": site.site_hero_lead,
    "#siteHeroEyebrow": site.site_hero_eyebrow,
    "#siteCtaLabel": site.site_cta_label,
    "#siteContactEmail": site.site_contact_email,
    "#siteContactPhone": site.site_contact_phone,
    "#siteKeywords": site.site_keywords,
    "#siteAccent": site.site_accent || "#3f6b52",
    "#siteOgImage": site.site_og_image,
    "#siteAnnouncement": site.site_announcement,
    "#siteAnnouncementLink": site.site_announcement_link,
    "#siteMaintenanceText": site.site_maintenance_text,
  };
  for (const [selector, value] of Object.entries(values)) {
    const field = $(selector);
    if (field) field.value = value || "";
  }
  for (const [key, selector] of Object.entries(SITE_TOGGLE_IDS)) {
    $(selector)?.setAttribute("aria-pressed", site[key] === "1" ? "true" : "false");
  }
}

function renderSiteStats() {
  const data = state.site;
  if (!data) return;
  $("#siteVisitsToday").textContent = formatNumber(data.stats.visitsToday);
  $("#siteVisitsTotal").textContent = `کل: ${formatNumber(data.stats.visitsTotal)}`;
  $("#siteVisitsWeek").textContent = formatNumber(data.stats.visitsWeek);
  $("#siteLeadsNew").textContent = formatNumber(data.stats.leadsNew);
  $("#siteLeadsWeek").textContent = `۷ روز: ${formatNumber(data.stats.leadsWeek)}`;
  $("#siteConversion").textContent = `${formatNumber(data.stats.conversion)}٪`;

  const total = data.daily.reduce((sum, item) => sum + item.hits, 0);
  $("#siteChartTotal").textContent = `${formatNumber(total)} بازدید`;
  const max = Math.max(1, ...data.daily.map((item) => item.hits));
  const label = new Intl.DateTimeFormat("fa-IR", { day: "numeric", month: "short" });
  $("#siteChart").innerHTML = data.daily
    .map((item) => {
      const height = item.hits === 0 ? 4 : Math.max(10, Math.round((item.hits / max) * 118));
      return `<div class="chart-col" title="${esc(item.day)}">
        <span class="chart-value">${item.hits ? formatNumber(item.hits) : ""}</span>
        <div class="chart-bar ${item.hits ? "" : "zero"}" style="height:${height}px"></div>
        <span class="chart-label">${esc(label.format(new Date(`${item.day}T00:00:00Z`)))}</span>
      </div>`;
    })
    .join("");

  $("#siteTopPaths").innerHTML = data.topPaths.length
    ? data.topPaths
        .map(
          (row) =>
            `<div class="rank-row"><span dir="ltr">${esc(row.path)}</span><strong>${formatNumber(
              row.hits
            )}</strong></div>`
        )
        .join("")
    : `<div class="rank-row"><span>هنوز بازدیدی ثبت نشده</span></div>`;
  $("#siteReferrers").innerHTML = data.referrers.length
    ? data.referrers
        .map(
          (row) =>
            `<div class="rank-row"><span dir="ltr">${esc(
              row.referrer || "مستقیم"
            )}</span><strong>${formatNumber(row.hits)}</strong></div>`
        )
        .join("")
    : `<div class="rank-row"><span>هنوز منبعی ثبت نشده</span></div>`;
}

function leadStatusOptions(current) {
  return Object.entries(LEAD_STATUS_LABELS)
    .map(
      ([value, text]) =>
        `<option value="${value}"${value === current ? " selected" : ""}>${text}</option>`
    )
    .join("");
}

function renderLeads() {
  const counts = state.leadCounts || {};
  $("#leadCounts").innerHTML = [
    ["all", "همه"],
    ["new", "تازه"],
    ["contacted", "تماس گرفته شد"],
    ["qualified", "واجد شرایط"],
    ["won", "تبدیل شد"],
    ["closed", "بسته"],
  ]
    .map(
      ([key, label]) =>
        `<span class="lead-count${state.leadStatus === key ? " is-active" : ""}">${label}: <strong>${formatNumber(
          counts[key] || 0
        )}</strong></span>`
    )
    .join("");
  $("#leadsEmpty").classList.toggle("hidden", state.leads.length > 0);
  $("#leadsBody").innerHTML = state.leads
    .map(
      (lead) => `<tr>
        <td>
          <strong>${esc(lead.name)}</strong>
          <span class="lead-contact" dir="ltr">${esc(lead.contact)}</span>
        </td>
        <td class="lead-message">${esc(lead.message || "—")}</td>
        <td><select class="select select-sm lead-status" data-lead-id="${lead.id}">${leadStatusOptions(
          lead.status
        )}</select></td>
        <td class="lead-note">${esc(lead.note || "—")}</td>
        <td><time>${relativeTime(lead.created_at)}</time></td>
        <td>
          <div class="row-actions">
            <button class="icon-btn" type="button" data-lead-edit="${lead.id}" title="یادداشت" aria-label="یادداشت">✎</button>
            <button class="icon-btn" type="button" data-lead-delete="${lead.id}" title="حذف" aria-label="حذف">🗑</button>
          </div>
        </td>
      </tr>`
    )
    .join("");
}

async function loadLeadsData() {
  const params = new URLSearchParams();
  if (state.leadStatus) params.set("status", state.leadStatus);
  if (state.leadQuery) params.set("q", state.leadQuery);
  const data = await api(`/api/admin/leads?${params.toString()}`, { cacheTtl: 30000 });
  state.leads = data.leads || [];
  state.leadCounts = data.counts || {};
}

async function loadSitePage() {
  if (!isSiteAdmin()) return;
  state.site = await api("/api/admin/site");
  state.siteSlides = (state.site.site?.slides || []).map((item) => ({ ...item }));
  await loadLeadsData();
  renderSiteSettings();
  renderSlides();
  renderSiteStats();
  renderLeads();
}

async function saveSite(event) {
  event.preventDefault();
  const button = $("#siteSaveBtn");
  if (button.disabled) return;
  button.disabled = true;
  $("#siteFormResult").textContent = "ذخیره…";
  try {
    const payload = {
      site_title: siteFieldValue("#siteTitle"),
      site_brand: siteFieldValue("#siteBrand"),
      site_description: siteFieldValue("#siteDescription"),
      site_hero_title: siteFieldValue("#siteHeroTitle"),
      site_hero_lead: siteFieldValue("#siteHeroLead"),
      site_hero_eyebrow: siteFieldValue("#siteHeroEyebrow"),
      site_cta_label: siteFieldValue("#siteCtaLabel"),
      site_contact_email: siteFieldValue("#siteContactEmail"),
      site_contact_phone: siteFieldValue("#siteContactPhone"),
      site_keywords: siteFieldValue("#siteKeywords"),
      site_accent: $("#siteAccent").value,
      site_og_image: siteFieldValue("#siteOgImage"),
      site_announcement: siteFieldValue("#siteAnnouncement"),
      site_announcement_link: siteFieldValue("#siteAnnouncementLink"),
      site_maintenance_text: siteFieldValue("#siteMaintenanceText"),
    };
    for (const [key, selector] of Object.entries(SITE_TOGGLE_IDS)) {
      payload[key] = $(selector).getAttribute("aria-pressed") === "true" ? "1" : "0";
    }
    state.site = await api("/api/admin/site", { method: "PUT", body: payload });
    state.siteSlides = (state.site.site?.slides || []).map((item) => ({ ...item }));
    renderSiteStats();
    renderSlides();
    $("#siteFormResult").textContent = "ذخیره شد ✓";
    toast("تنظیمات سایت ذخیره شد.");
    setTimeout(() => {
      const node = $("#siteFormResult");
      if (node && node.textContent === "ذخیره شد ✓") node.textContent = "";
    }, 4000);
  } catch (error) {
    $("#siteFormResult").textContent = error.message;
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function openLeadModal(id) {
  const lead = state.leads.find((item) => Number(item.id) === Number(id));
  if (!lead) return;
  $("#leadId").value = lead.id;
  $("#leadSummary").innerHTML = `<strong>${esc(lead.name)}</strong><span dir="ltr">${esc(
    lead.contact
  )}</span><p>${esc(lead.message || "بدون متن")}</p>`;
  $("#leadModalStatus").value = LEAD_STATUS_LABELS[lead.status] ? lead.status : "new";
  $("#leadNote").value = lead.note || "";
  $("#leadModal").classList.remove("hidden");
  $("#leadNote").focus();
}

function closeLeadModal() {
  $("#leadModal").classList.add("hidden");
}

async function submitLeadModal(event) {
  event.preventDefault();
  const id = $("#leadId").value;
  if (!id) return;
  try {
    const data = await api(`/api/admin/leads/${id}`, {
      method: "POST",
      body: { status: $("#leadModalStatus").value, note: $("#leadNote").value },
    });
    state.leads = data.leads || [];
    state.leadCounts = data.counts || {};
    renderLeads();
    closeLeadModal();
    toast("سرنخ به‌روزرسانی شد.");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function updateLeadStatus(id, status) {
  try {
    const data = await api(`/api/admin/leads/${id}`, { method: "POST", body: { status } });
    state.leads = data.leads || [];
    state.leadCounts = data.counts || {};
    renderLeads();
    toast("وضعیت سرنخ تغییر کرد.");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function deleteLead(id) {
  if (!window.confirm("این سرنخ برای همیشه حذف شود؟")) return;
  try {
    const data = await api(`/api/admin/leads/${id}`, { method: "DELETE" });
    state.leads = data.leads || [];
    state.leadCounts = data.counts || {};
    renderLeads();
    toast("سرنخ حذف شد.");
  } catch (error) {
    toast(error.message, "error");
  }
}

function refreshLeads() {
  loadLeadsData()
    .then(renderLeads)
    .catch((error) => toast(error.message, "error"));
}


/* ---------- homepage slider editor ---------- */
const SLIDE_KIND_LABELS = { announce: "اطلاعیه", discount: "کد تخفیف", ad: "تبلیغ", intro: "معرفی" };
const SLIDE_TONE_LABELS = { mint: "سبز", violet: "بنفش", amber: "کهربایی", rose: "صورتی", sky: "آبی" };

function renderSlides() {
  const slides = state.siteSlides || [];
  const count = $("#slideCount");
  if (count) count.textContent = `${formatNumber(slides.length)} اسلاید`;
  const empty = $("#slidesEmpty");
  if (empty) empty.classList.toggle("hidden", slides.length > 0);
  const body = $("#slideList");
  if (!body) return;
  body.innerHTML = slides
    .map(
      (slide, index) => `<tr>
        <td>
          <div class="cell-title">${esc(slide.title)}</div>
          <div class="cell-sub">${esc(slide.badge || "")}${slide.code ? ` · <bdi dir="ltr">${esc(slide.code)}</bdi>` : ""}</div>
        </td>
        <td>${esc(SLIDE_KIND_LABELS[slide.kind] || slide.kind)}</td>
        <td>${esc(SLIDE_TONE_LABELS[slide.tone] || slide.tone)}</td>
        <td><span class="badge ${slide.active ? "ok" : ""}">${slide.active ? "فعال" : "پنهان"}</span></td>
        <td><div class="row-actions">
          <button class="icon-btn" type="button" data-slide-up="${index}" title="بالاتر" aria-label="بالاتر"${index === 0 ? " disabled" : ""}>↑</button>
          <button class="icon-btn" type="button" data-slide-down="${index}" title="پایین‌تر" aria-label="پایین‌تر"${index === slides.length - 1 ? " disabled" : ""}>↓</button>
          <button class="icon-btn" type="button" data-slide-edit="${index}" title="ویرایش" aria-label="ویرایش">✎</button>
          <button class="icon-btn" type="button" data-slide-toggle="${index}" title="نمایش یا پنهان" aria-label="نمایش یا پنهان">${slide.active ? "◉" : "○"}</button>
          <button class="icon-btn" type="button" data-slide-delete="${index}" title="حذف" aria-label="حذف">🗑</button>
        </div></td>
      </tr>`
    )
    .join("");
}

function resetSlideForm() {
  $("#slideForm")?.reset();
  const id = $("#slideId");
  if (id) id.value = "";
  const kind = $("#slideKind");
  if (kind) kind.value = "announce";
  const tone = $("#slideTone");
  if (tone) tone.value = "mint";
  const active = $("#slideActive");
  if (active) active.checked = true;
  const result = $("#slideFormResult");
  if (result) result.textContent = "";
  const button = $("#slideSaveBtn");
  if (button) button.textContent = "ذخیرهٔ اسلاید";
}

function editSlide(index) {
  const slide = state.siteSlides[index];
  if (!slide) return;
  $("#slideId").value = String(index);
  $("#slideTitle").value = slide.title || "";
  $("#slideBadge").value = slide.badge || "";
  $("#slideText").value = slide.text || "";
  $("#slideKind").value = slide.kind || "announce";
  $("#slideTone").value = slide.tone || "mint";
  $("#slideCode").value = slide.code || "";
  $("#slideCtaLabel").value = slide.ctaLabel || "";
  $("#slideCtaLink").value = slide.ctaLink || "";
  $("#slideActive").checked = slide.active !== false;
  $("#slideSaveBtn").textContent = "به‌روزرسانی اسلاید";
  $("#slideFormResult").textContent = `در حال ویرایش اسلاید ${formatNumber(index + 1)}`;
  $("#slideForm")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  $("#slideTitle")?.focus();
}

async function persistSlides(next, message) {
  const data = await api("/api/admin/site", { method: "PUT", body: { site_slides: next } });
  state.site = data;
  state.siteSlides = (data.site?.slides || []).map((item) => ({ ...item }));
  renderSlides();
  if (message) toast(message);
}

async function saveSlide(event) {
  event.preventDefault();
  const button = $("#slideSaveBtn");
  if (button.disabled) return;
  const title = $("#slideTitle").value.trim();
  if (!title) {
    toast("عنوان اسلاید را بنویسید.", "error");
    return;
  }
  const rawIndex = $("#slideId").value;
  const editIndex = Number(rawIndex);
  const isEdit = rawIndex !== "" && Number.isInteger(editIndex) && editIndex >= 0;
  if (!isEdit && state.siteSlides.length >= 12) {
    toast("حداکثر ۱۲ اسلاید می‌توانید بسازید.", "error");
    return;
  }
  const existing = isEdit ? state.siteSlides[editIndex] || {} : {};
  const slide = {
    id: existing.id || `slide-${Date.now().toString(36)}`,
    kind: $("#slideKind").value,
    tone: $("#slideTone").value,
    badge: $("#slideBadge").value.trim(),
    title,
    text: $("#slideText").value.trim(),
    ctaLabel: $("#slideCtaLabel").value.trim(),
    ctaLink: $("#slideCtaLink").value.trim(),
    code: $("#slideCode").value.trim().toUpperCase(),
    active: $("#slideActive").checked,
  };
  const next = state.siteSlides.map((item) => ({ ...item }));
  if (isEdit) next[editIndex] = slide;
  else next.push(slide);
  button.disabled = true;
  const result = $("#slideFormResult");
  if (result) result.textContent = "ذخیره…";
  try {
    await persistSlides(next, isEdit ? "اسلاید به‌روزرسانی شد." : "اسلاید تازه ساخته شد.");
    resetSlideForm();
  } catch (error) {
    if (result) result.textContent = error.message;
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function handleSlideListClick(event) {
  const button = event.target.closest("button");
  if (!button) return;
  const next = state.siteSlides.map((item) => ({ ...item }));
  try {
    if (button.dataset.slideEdit !== undefined) {
      editSlide(Number(button.dataset.slideEdit));
      return;
    }
    if (button.dataset.slideUp !== undefined) {
      const i = Number(button.dataset.slideUp);
      if (i <= 0) return;
      [next[i - 1], next[i]] = [next[i], next[i - 1]];
      await persistSlides(next, "ترتیب اسلایدها عوض شد.");
      return;
    }
    if (button.dataset.slideDown !== undefined) {
      const i = Number(button.dataset.slideDown);
      if (i >= next.length - 1) return;
      [next[i + 1], next[i]] = [next[i], next[i + 1]];
      await persistSlides(next, "ترتیب اسلایدها عوض شد.");
      return;
    }
    if (button.dataset.slideToggle !== undefined) {
      const i = Number(button.dataset.slideToggle);
      next[i].active = !next[i].active;
      await persistSlides(next, next[i].active ? "اسلاید در سایت نمایش داده می‌شود." : "اسلاید از سایت پنهان شد.");
      return;
    }
    if (button.dataset.slideDelete !== undefined) {
      const i = Number(button.dataset.slideDelete);
      if (!window.confirm("این اسلاید حذف شود؟")) return;
      next.splice(i, 1);
      await persistSlides(next, "اسلاید حذف شد.");
      resetSlideForm();
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

function bindSitePanel() {
  $("#siteForm")?.addEventListener("submit", saveSite);
  $("#slideForm")?.addEventListener("submit", saveSlide);
  $("#slideResetBtn")?.addEventListener("click", resetSlideForm);
  $("#slideList")?.addEventListener("click", handleSlideListClick);
  $("#siteAnnouncementToggle")?.addEventListener("click", (event) => {
    const button = event.currentTarget;
    button.setAttribute("aria-pressed", button.getAttribute("aria-pressed") === "true" ? "false" : "true");
  });
  $("#siteMaintenanceToggle")?.addEventListener("click", (event) => {
    const button = event.currentTarget;
    button.setAttribute("aria-pressed", button.getAttribute("aria-pressed") === "true" ? "false" : "true");
  });
  $("#siteAnalyticsToggle")?.addEventListener("click", (event) => {
    const button = event.currentTarget;
    button.setAttribute("aria-pressed", button.getAttribute("aria-pressed") === "true" ? "false" : "true");
  });

  $("#leadSearch")?.addEventListener("input", (event) => {
    state.leadQuery = event.target.value.trim();
    clearTimeout(leadSearchTimer);
    leadSearchTimer = setTimeout(refreshLeads, 300);
  });
  $("#leadStatusFilter")?.addEventListener("change", (event) => {
    state.leadStatus = event.target.value;
    refreshLeads();
  });
  $("#leadsBody")?.addEventListener("change", (event) => {
    const select = event.target.closest(".lead-status");
    if (select) updateLeadStatus(select.dataset.leadId, select.value);
  });
  $("#leadsBody")?.addEventListener("click", (event) => {
    const edit = event.target.closest("[data-lead-edit]");
    if (edit) return openLeadModal(edit.dataset.leadEdit);
    const remove = event.target.closest("[data-lead-delete]");
    if (remove) deleteLead(remove.dataset.leadDelete);
  });
  $("#leadForm")?.addEventListener("submit", submitLeadModal);
  $$("[data-close-lead]").forEach((node) => node.addEventListener("click", closeLeadModal));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeLeadModal();
  });
}

bindSitePanel();

/* ------------------------------------------------------------------ */
/* extra admin features: theme, health score, notice, palette         */
/* ------------------------------------------------------------------ */

const ADMIN_THEME_KEY = "monchi-admin-theme";
function applyAdminTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.classList.toggle("dark", dark);
  const btn = $("#adminThemeBtn");
  if (btn) btn.textContent = dark ? "☀️" : "🌙";
}
try { applyAdminTheme(localStorage.getItem(ADMIN_THEME_KEY) || "light"); } catch { applyAdminTheme("light"); }
$("#adminThemeBtn")?.addEventListener("click", () => {
  const next = document.documentElement.classList.contains("dark") ? "light" : "dark";
  try { localStorage.setItem(ADMIN_THEME_KEY, next); } catch {}
  applyAdminTheme(next);
});

function renderHealthScore(data) {
  if (!$("#healthScoreValue")) return;
  const status = data?.status || {};
  const health = data?.health || {};
  const outbound = data?.outbound || {};
  const factors = [];
  let score = 0;
  const add = (label, points, ok, hint) => {
    if (ok) score += points;
    factors.push({ label, points, ok, hint });
  };
  const tokenOk = Boolean(status.tokenConfigured) && !status.tokenInvalid;
  add("اتصال ربات تلگرام", 25, tokenOk, status.tokenInvalid ? "توکن نامعتبر است" : status.tokenConfigured ? "توکن معتبر ثبت شده" : "توکن ثبت نشده");
  const webhookOk = Boolean(status.webhookRemote) || (Boolean(status.webhookConfigured) && !status.webhookStale && !status.webhookError);
  add("وبهوک تلگرام", 25, webhookOk, status.webhookRemote ? "روی نسخهٔ اصلی ثبت شده" : status.webhookConfigured && !status.webhookStale ? "ثبت شده است" : "نیاز به بررسی یا ثبت دوباره");
  add("اتصال Business", 20, Boolean(status.businessConnected) && Boolean(status.businessCanReply), status.businessConnected ? (status.businessCanReply ? "متصل با اجازه پاسخ" : "متصل، بدون اجازه پاسخ") : "وصل نشده است");
  const serverOk = health.status === "ok" || (Boolean(health.d1) && tokenOk);
  add("سلامت سرور و دیتابیس", 15, serverOk, health.d1 ? "دیتابیس در دسترس است" : "دیتابیس در دسترس نیست");
  add("حالت منشی", 10, Boolean(status.secretary), status.secretary ? "روشن است" : "خاموش است");
  const dead = Number(outbound.dead || 0);
  add("صف پیام‌های خروجی", 5, dead === 0, dead ? `${formatNumber(dead)} پیام ناموفق در صف` : "خطای ارسال ندارد");
  score = Math.max(0, Math.min(100, Math.round(score)));
  $("#healthScoreValue").textContent = formatNumber(score);
  const tone = score >= 80 ? "ok" : score >= 50 ? "warn" : "danger";
  const badge = $("#healthScoreBadge");
  if (badge) {
    badge.className = `badge ${tone === "danger" ? "warn" : tone}`;
    badge.textContent = score >= 80 ? "عالی" : score >= 50 ? "نیازمند توجه" : "بحرانی";
  }
  const bar = $("#healthScoreBar");
  if (bar) {
    bar.style.width = `${score}%`;
    bar.className = tone;
  }
  $("#healthScoreText").textContent = score >= 80 ? "همه چیز آماده است؛ ربات می‌تواند پیام‌ها را پاسخ دهد." : score >= 50 ? "چند مورد را کامل کنید تا امتیاز به ۱۰۰ برسد." : "موارد مهمی نیاز به رفع دارند.";
  $("#healthScoreFactors").innerHTML = factors
    .map((item) => `<div class="status-row health-factor ${item.ok ? "" : "bad"}"><span>${item.ok ? "✓" : "!"} ${item.label}</span><strong>${item.ok ? "+ " + formatNumber(item.points) : item.hint}</strong></div>`)
    .join("");
}

async function loadPortalNotice() {
  if (!$("#portalNoticeInput")) return;
  try {
    const data = await api("/api/admin/settings");
    const text = String(data.settings?.portal_notice || "");
    state.settings = { ...(state.settings || {}), ...(data.settings || {}) };
    $("#portalNoticeInput").value = text;
    const badge = $("#portalNoticeBadge");
    if (badge) { badge.className = `badge ${text ? "ok" : ""}`; badge.textContent = text ? "فعال" : "خاموش"; }
  } catch { /* notice is optional */ }
}

$("#portalNoticeSaveBtn")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (button.disabled) return;
  button.disabled = true;
  const label = button.textContent;
  button.textContent = "در حال ذخیره…";
  const text = $("#portalNoticeInput").value.trim().slice(0, 600);
  try {
    const data = await api("/api/admin/settings", { method: "PUT", body: { settings: { portal_notice: text } } });
    $("#portalNoticeInput").value = String(data.settings?.portal_notice || "");
    const badge = $("#portalNoticeBadge");
    if (badge) { badge.className = `badge ${text ? "ok" : ""}`; badge.textContent = text ? "فعال" : "خاموش"; }
    $("#portalNoticeStatus").textContent = text ? "اعلان ذخیره شد و در پنل مشتریان نمایش داده می‌شود." : "اعلان پاک شد.";
    toast(text ? "اعلان مشتریان ذخیره شد" : "اعلان حذف شد");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

$("#customerSearch")?.addEventListener("input", (event) => {
  state.customerQuery = event.target.value;
  if (state.view === "customers") renderCustomers();
});

$("#exportCustomersBtn")?.addEventListener("click", () => {
  const rows = state.customers || [];
  if (!rows.length) { toast("مشتری‌ای برای خروجی نیست", "error"); return; }
  const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = [["id", "username", "name", "email", "phone", "company", "plan", "status", "price", "bot_limit", "expires_at", "created_at"]];
  for (const item of rows) {
    lines.push([item.id, item.username, item.name, item.email, item.phone, item.company, item.plan, item.status, item.price, item.botLimit, item.expiresAt ? new Date(Number(item.expiresAt)).toISOString() : "", item.createdAt ? new Date(Number(item.createdAt)).toISOString() : ""]);
  }
  const csv = "\uFEFF" + lines.map((line) => line.map(cell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `customers-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast("خروجی CSV ساخته شد");
});

document.addEventListener("click", async (event) => {
  const copy = event.target.closest("[data-copy-text]");
  if (copy) {
    const text = copy.dataset.copyText || "";
    if (!text) return;
    try { await navigator.clipboard.writeText(text); toast("کپی شد"); } catch { toast(text); }
  }
});

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  if (action === "renew-customer") {
    const id = Number(target.dataset.id);
    if (!id || target.disabled) return;
    if (!window.confirm("اشتراک این مشتری یک ماه تمدید شود؟")) return;
    target.disabled = true;
    try {
      await api(`/api/admin/customers/${id}/subscription`, { method: "POST", body: { action: "renew", months: 1 } });
      await loadCustomers();
      toast("اشتراک یک ماه تمدید شد");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      target.disabled = false;
    }
  } else if (action === "copy-customer-link") {
    const link = `${location.origin}${state.portalPath || ""}`;
    try { await navigator.clipboard.writeText(link); toast("لینک پنل مشتری کپی شد"); } catch { toast(link); }
  }
});

/* command palette */
function adminPaletteItems() {
  const items = Object.entries(VIEW_TITLES).map(([view, meta]) => ({
    title: meta[0],
    sub: `بخش پنل · ${meta[1]}`,
    run: () => switchView(view),
  }));
  for (const customer of state.customers || []) {
    items.push({
      title: customer.name || customer.username,
      sub: `مشتری · @${customer.username} · ${customer.planTitle || ""}`,
      run: () => switchView("customers").then(() => editCustomer(customer.id)),
    });
  }
  items.push(
    { title: "تغییر تم روشن/تاریک", sub: "عملیات سریع", run: () => $("#adminThemeBtn")?.click() },
    { title: "تازه‌سازی همهٔ داده‌ها", sub: "عملیات سریع", run: () => $("#refreshBtn")?.click() },
    { title: "اعلان به مشتریان", sub: "عملیات سریع", run: () => { switchView("dashboard"); setTimeout(() => $("#portalNoticeInput")?.focus(), 400); } }
  );
  return items;
}

function renderAdminPalette(query = "") {
  const q = String(query || "").trim().toLowerCase();
  const items = adminPaletteItems().filter((item) => !q || `${item.title} ${item.sub}`.toLowerCase().includes(q)).slice(0, 20);
  state.paletteItems = items;
  const box = $("#adminPaletteResults");
  if (!box) return;
  box.innerHTML = items.length
    ? items.map((item, index) => `<button class="palette-item" type="button" data-palette-index="${index}"><strong>${esc(item.title)}</strong><small>${esc(item.sub)}</small></button>`).join("")
    : `<div class="palette-empty">چیزی پیدا نشد. عبارت دیگری امتحان کنید.</div>`;
}

function openAdminPalette() {
  const modal = $("#adminPaletteModal");
  if (!modal) return;
  modal.classList.remove("hidden");
  $("#adminPaletteInput").value = "";
  renderAdminPalette("");
  setTimeout(() => $("#adminPaletteInput")?.focus(), 40);
}
function closeAdminPalette() { $("#adminPaletteModal")?.classList.add("hidden"); }

$("#adminPaletteBtn")?.addEventListener("click", openAdminPalette);
$("#adminPaletteInput")?.addEventListener("input", (event) => renderAdminPalette(event.target.value));
$("#adminPaletteInput")?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    const first = state.paletteItems?.[0];
    if (first) { closeAdminPalette(); first.run(); }
  }
});
$("#adminPaletteResults")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-palette-index]");
  if (!button) return;
  const item = state.paletteItems?.[Number(button.dataset.paletteIndex)];
  if (!item) return;
  closeAdminPalette();
  item.run();
});
$$("[data-close-palette]").forEach((node) => node.addEventListener("click", closeAdminPalette));
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if ($("#adminPaletteModal")?.classList.contains("hidden")) openAdminPalette(); else closeAdminPalette();
  }
  if (event.key === "Escape") closeAdminPalette();
});

installLiquidSave({ formatNumber });
