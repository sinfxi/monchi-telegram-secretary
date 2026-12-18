import "./admin.css";
import "./squish.css";
import { initSquish } from "./squish.js";
import { installLiquidSave, liquidNotifyToast } from "./liquidSave.js";

initSquish();

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const faNum = new Intl.NumberFormat("fa-IR");
const money = new Intl.NumberFormat("fa-IR");
const TITLES = {
  dashboard: ["داشبورد", "نمای کلی ربات‌های شما"],
  bots: ["ربات‌های من", "افزودن، اتصال و وضعیت وبهوک"],
  inbox: ["گفتگوها", "پیام‌های مخاطبین ربات‌های شما"],
  rules: ["قواعد پاسخ", "پاسخ‌های خودکار مخصوص هر ربات"],
  settings: ["تنظیمات منشی", "متن‌ها، ساعات کاری و رفتار هر ربات"],
  billing: ["اشتراک و پرداخت", "تمدید، فاکتور و اعلان‌ها"],
};

const state = {
  customer: null,
  overview: null,
  bots: [],
  conversations: [],
  activeConversation: null,
  activeBotId: "",
  view: "dashboard",
  rules: [],
  settings: null,
  billing: null,
  operators: [],
  operator: null,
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

const num = (value) => faNum.format(Number(value) || 0);
const date = (value) => {
  if (!Number(value)) return "—";
  try {
    return new Intl.DateTimeFormat("fa-IR-u-ca-persian", { dateStyle: "medium" }).format(new Date(Number(value)));
  } catch {
    return new Date(Number(value)).toLocaleDateString("fa-IR");
  }
};
const clock = (value) => {
  if (!Number(value)) return "";
  try {
    return new Intl.DateTimeFormat("fa-IR", { hour: "2-digit", minute: "2-digit" }).format(new Date(Number(value)));
  } catch {
    return "";
  }
};

function toast(message, type = "success") {
  liquidNotifyToast(type === "error" ? "error" : "ok");
  const wrap = $("#toast");
  const node = document.createElement("div");
  node.className = `toast ${type === "error" ? "error" : ""}`;
  node.textContent = message;
  wrap.appendChild(node);
  setTimeout(() => node.remove(), 4200);
}

const __customerApiCache = new Map();
const __customerApiInFlight = new Map();

async function api(path, { method = "GET", body, cacheTtl = 0 } = {}) {
  const key = `${method} ${path}`;
  if (method === "GET" && __customerApiInFlight.has(key)) {
    return __customerApiInFlight.get(key);
  }
  if (method === "GET" && cacheTtl > 0) {
    const cached = __customerApiCache.get(key);
    if (cached && cached.exp > Date.now()) return cached.data;
  }
  const promise = (async () => {
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json", accept: "application/json" } : { accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const ct = String(response.headers.get("content-type") || "");
    let data = {};
    try {
      data = ct.includes("application/json") ? await response.json() : { message: await response.text() };
    } catch {
      data = {};
    }
    if (response.status === 401 && path !== "/api/portal/login") {
      showLogin();
      throw new Error("نشست شما منقضی شده است. دوباره وارد شوید.");
    }
    if (!response.ok) {
      throw new Error(data.message || data.error || "خطای سرور");
    }
    // Saves can change cached lists; clear them so the next load is fresh.
    if (method !== "GET") __customerApiCache.clear();
    if (method === "GET" && cacheTtl > 0) {
      __customerApiCache.set(key, { data, exp: Date.now() + cacheTtl });
    }
    return data;
  })();
  if (method === "GET") __customerApiInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (method === "GET") __customerApiInFlight.delete(key);
  }
}

function showLogin() {
  $("#boot").classList.add("hidden");
  $("#panelView").classList.add("hidden");
  $("#loginView").classList.remove("hidden");
  document.title = "ورود · پنل مشتری منشی";
  $("#loginError").textContent = "";
  setTimeout(() => $("#loginUsername")?.focus(), 60);
}

function startPanel() {
  $("#loginView").classList.add("hidden");
  $("#boot").classList.add("hidden");
  $("#panelView").classList.remove("hidden");
  $("#sideCustomer").textContent = state.customer?.name || state.customer?.username || "حساب من";
  const plan = state.customer?.planTitle || "پلن";
  $("#sidePlan").textContent = `${plan} · ${num(state.customer?.botLimit)} ربات`;
  $("#chipPlan").innerHTML = `<span class="dot"></span> ${esc(plan)}`;
  $("#botLimitHint").textContent = `سقف پلن: ${num(state.customer?.botLimit)} ربات`;
  renderAccess();
  switchView("dashboard");
}

// Only the account owner may rename the login, manage operators or delete the
// account; everyone else sees the same panels without those controls.
function renderAccess() {
  const owner = !state.operator || state.operator.role === "owner";
  for (const id of ["#operatorsCard", "#deleteAccountCard", "#usernameForm"]) {
    $(id)?.classList.toggle("hidden", !owner);
  }
}

async function init() {
  try {
    const session = await api("/api/portal/session");
    if (!session.authenticated) throw new Error("unauthorized");
    state.customer = session.customer;
    state.operator = session.operator || null;
    await loadOverview();
    await loadBots();
    startPanel();
    const payState = new URLSearchParams(location.search).get("pay");
    if (payState) {
      const ok = payState === "ok";
      toast(
        ok ? "پرداخت با موفقیت انجام شد و اشتراک فعال گردید." : payState === "canceled" ? "پرداخت لغو شد." : "پرداخت ناموفق بود؛ دوباره تلاش کنید.",
        ok ? "success" : "error"
      );
      history.replaceState(null, "", location.pathname);
      if (ok) await loadOverview();
    }
  } catch {
    showLogin();
  }
}

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#loginBtn");
  $("#loginError").textContent = "";
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال بررسی…";
  try {
    const result = await api("/api/portal/login", {
      method: "POST",
      body: { username: $("#loginUsername").value.trim(), password: $("#loginPassword").value },
    });
    state.customer = result.customer;
    state.operator = result.operator || null;
    $("#loginPassword").value = "";
    await loadOverview();
    await loadBots();
    startPanel();
  } catch (error) {
    $("#loginError").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "ورود به پنل";
  }
});

$("#forgotPasswordBtn")?.addEventListener("click", () => openForgotModal());

/* ---------- theme toggle ---------- */
function applyTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.classList.toggle("dark", dark);
  const btn = $("#themeToggleBtn");
  if (btn) btn.textContent = dark ? "☀️" : "🌙";
}
const savedTheme = (typeof localStorage !== "undefined" && localStorage.getItem("monchi-theme")) || "light";
applyTheme(savedTheme);
$("#themeToggleBtn")?.addEventListener("click", () => {
  const next = document.documentElement.classList.contains("dark") ? "light" : "dark";
  try { localStorage.setItem("monchi-theme", next); } catch {}
  applyTheme(next);
});

/* ---------- forgot password modal ---------- */
let forgotTimerId = null;
let forgotResendAt = 0;

function setForgotStep(step) {
  const doneThrough = step === "success" ? 4 : step;
  $$(".forgot-step").forEach((node) => {
    const n = Number(node.dataset.step);
    node.classList.toggle("is-active", n === step);
    node.classList.toggle("is-done", n < doneThrough);
  });
  $$(".forgot-panel").forEach((node) => {
    node.classList.toggle("is-active", node.dataset.panel === String(step) || (step === "success" && node.dataset.panel === "success"));
  });
}

function openForgotModal() {
  const modal = $("#forgotModal");
  if (!modal) return;
  $("#forgotUsername").value = $("#loginUsername").value.trim();
  $("#forgotError1").textContent = "";
  $("#forgotError2").textContent = "";
  $("#forgotError3").textContent = "";
  $("#forgotNewPassword").value = "";
  $("#forgotConfirmPassword").value = "";
  $$("#forgotCodeBoxes .code-box").forEach((box) => { box.value = ""; box.classList.remove("filled"); });
  updateStrength("");
  setForgotStep(1);
  modal.classList.remove("hidden");
  setTimeout(() => $("#forgotUsername").focus(), 60);
}

function closeForgotModal() {
  $("#forgotModal")?.classList.add("hidden");
  if (forgotTimerId) { clearInterval(forgotTimerId); forgotTimerId = null; }
}

$$("[data-close-forgot]").forEach((node) => node.addEventListener("click", closeForgotModal));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#forgotModal")?.classList.contains("hidden")) closeForgotModal();
});

async function sendForgotCode() {
  const username = $("#forgotUsername").value.trim();
  const error = $("#forgotError1");
  error.textContent = "";
  if (!username) { error.textContent = "نام کاربری را وارد کنید."; return; }
  const btn = $("#forgotSendBtn");
  btn.disabled = true;
  btn.textContent = "در حال ارسال…";
  try {
    await api("/api/portal/auth/forgot", { method: "POST", body: { username } });
    $("#loginUsername").value = username;
    startResendTimer(60);
    setForgotStep(2);
    setTimeout(() => $$("#forgotCodeBoxes .code-box")[0]?.focus(), 80);
  } catch (e) {
    error.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "ارسال کد به تلگرام";
  }
}

$("#forgotSendBtn")?.addEventListener("click", sendForgotCode);

function startResendTimer(seconds) {
  const btn = $("#forgotResendBtn");
  const timer = $("#forgotTimer");
  if (forgotTimerId) clearInterval(forgotTimerId);
  forgotResendAt = Date.now() + seconds * 1000;
  btn.disabled = true;
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((forgotResendAt - Date.now()) / 1000));
    timer.textContent = remaining ? `(${remaining}s)` : "";
    if (remaining <= 0) {
      btn.disabled = false;
      btn.textContent = "ارسال دوبارهٔ کد";
      clearInterval(forgotTimerId);
      forgotTimerId = null;
    }
  };
  tick();
  forgotTimerId = setInterval(tick, 1000);
}

$("#forgotResendBtn")?.addEventListener("click", async () => {
  const username = $("#forgotUsername").value.trim();
  try {
    await api("/api/portal/auth/forgot", { method: "POST", body: { username } });
    startResendTimer(60);
    $("#forgotError2").textContent = "کد جدید ارسال شد.";
  } catch (e) {
    $("#forgotError2").textContent = e.message;
  }
});

// code box navigation
const codeBoxes = $$("#forgotCodeBoxes .code-box");
codeBoxes.forEach((box, index) => {
  box.addEventListener("input", (event) => {
    const value = event.target.value.replace(/\D/g, "").slice(0, 1);
    event.target.value = value;
    event.target.classList.toggle("filled", Boolean(value));
    if (value && index < codeBoxes.length - 1) codeBoxes[index + 1].focus();
    if (codeBoxes.every((b) => b.value)) $("#forgotVerifyBtn").focus();
  });
  box.addEventListener("keydown", (event) => {
    if (event.key === "Backspace" && !box.value && index > 0) {
      codeBoxes[index - 1].focus();
      codeBoxes[index - 1].value = "";
      codeBoxes[index - 1].classList.remove("filled");
    }
    if (event.key === "ArrowLeft" && index > 0) codeBoxes[index - 1].focus();
    if (event.key === "ArrowRight" && index < codeBoxes.length - 1) codeBoxes[index + 1].focus();
  });
  box.addEventListener("paste", (event) => {
    const text = (event.clipboardData?.getData("text") || "").replace(/\D/g, "").slice(0, 6);
    if (!text) return;
    event.preventDefault();
    text.split("").forEach((digit, i) => {
      if (codeBoxes[i]) {
        codeBoxes[i].value = digit;
        codeBoxes[i].classList.add("filled");
      }
    });
    const next = Math.min(text.length, codeBoxes.length - 1);
    codeBoxes[next].focus();
  });
});

$("#forgotVerifyBtn")?.addEventListener("click", () => {
  const code = codeBoxes.map((b) => b.value).join("");
  const error = $("#forgotError2");
  error.textContent = "";
  if (code.length !== 6) { error.textContent = "کد ۶ رقمی را وارد کنید."; return; }
  setForgotStep(3);
  setTimeout(() => $("#forgotNewPassword").focus(), 80);
});

function passwordStrength(value) {
  if (!value) return "";
  let score = 0;
  if (value.length >= 6) score++;
  if (value.length >= 10) score++;
  if (/[A-Z]/.test(value) && /[a-z]/.test(value)) score++;
  if (/\d/.test(value)) score++;
  if (/[^A-Za-z0-9]/.test(value)) score++;
  if (score <= 2) return "weak";
  if (score <= 3) return "medium";
  return "strong";
}

function updateStrength(value) {
  const node = $("#forgotStrength");
  node.classList.remove("weak", "medium", "strong");
  const level = passwordStrength(value);
  if (level) node.classList.add(level);
}

$("#forgotNewPassword")?.addEventListener("input", (event) => updateStrength(event.target.value));

$$("[data-toggle-password]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = document.getElementById(btn.dataset.togglePassword);
    if (!input) return;
    input.type = input.type === "password" ? "text" : "password";
    btn.textContent = input.type === "password" ? "👁" : "🙈";
  });
});

$("#forgotResetBtn")?.addEventListener("click", async () => {
  const username = $("#forgotUsername").value.trim();
  const code = codeBoxes.map((b) => b.value).join("");
  const password = $("#forgotNewPassword").value;
  const confirm = $("#forgotConfirmPassword").value;
  const error = $("#forgotError3");
  error.textContent = "";
  if (password.length < 6) { error.textContent = "رمز جدید باید حداقل ۶ نویسه باشد."; return; }
  if (password !== confirm) { error.textContent = "رمز و تکرار آن یکسان نیستند."; return; }
  const btn = $("#forgotResetBtn");
  btn.disabled = true;
  btn.textContent = "در حال ثبت…";
  try {
    await api("/api/portal/auth/reset", { method: "POST", body: { username, code, password } });
    setForgotStep("success");
    $("#loginUsername").value = username;
    $("#loginPassword").value = "";
  } catch (e) {
    error.textContent = e.message;
    if (e.message.includes("کد")) setForgotStep(2);
  } finally {
    btn.disabled = false;
    btn.textContent = "ثبت رمز جدید";
  }
});

$("#forgotDoneBtn")?.addEventListener("click", () => {
  closeForgotModal();
  $("#loginError").textContent = "رمز با موفقیت تغییر کرد؛ حالا وارد شوید.";
  $("#loginPassword").focus();
});

$("#logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/portal/logout", { method: "POST" });
  } catch {
    /* ignore */
  }
  state.customer = null;
  showLogin();
});

function setTitle(view) {
  const [title, subtitle] = TITLES[view] || TITLES.dashboard;
  $("#pageTitle").textContent = title;
  $("#pageSubtitle").textContent = subtitle;
  document.title = `${title} · پنل مشتری منشی`;
}

function switchView(view) {
  state.view = view;
  $$(".nav-item").forEach((item) => item.classList.toggle("is-active", item.dataset.view === view));
  $$(".page").forEach((page) => page.classList.toggle("is-active", page.dataset.page === view));
  document.body.classList.remove("nav-open");
  setTitle(view);
  if (view === "dashboard") loadOverview().catch((error) => toast(error.message, "error"));
  if (view === "bots") loadBots().catch((error) => toast(error.message, "error"));
  if (view === "inbox") loadInbox().catch((error) => toast(error.message, "error"));
  if (view === "rules") loadRules().catch((error) => toast(error.message, "error"));
  if (view === "settings") loadSettings().catch((error) => toast(error.message, "error"));
  if (view === "billing") loadBilling().catch((error) => toast(error.message, "error"));
}

$$("[data-view]").forEach((node) => node.addEventListener("click", () => switchView(node.dataset.view)));
$("#sidebarToggle").addEventListener("click", () => document.body.classList.toggle("nav-open"));
document.addEventListener("click", (event) => {
  if (document.body.classList.contains("nav-open") && !event.target.closest("#sidebar") && !event.target.closest("#sidebarToggle")) {
    document.body.classList.remove("nav-open");
  }
});
$("#refreshBtn").addEventListener("click", async () => {
  try {
    await Promise.all([loadOverview(), loadBots()]);
    if (state.view === "inbox") await loadInbox();
    toast("تازه شد");
  } catch (error) {
    toast(error.message, "error");
  }
});

function planDays() {
  const expires = Number(state.customer?.expiresAt || 0);
  if (!expires) return null;
  return Math.ceil((expires - Date.now()) / 86400_000);
}

function renderOverview() {
  const data = state.overview || {};
  const stats = data.stats || {};
  const customer = data.customer || state.customer || {};
  state.bots = data.bots || state.bots;
  $("#statContacts").textContent = num(stats.contacts);
  $("#statMessages").textContent = num(stats.messages);
  $("#statUnread").textContent = num(stats.unread);
  $("#statIncoming").textContent = `${num(stats.incoming24h)} در ۲۴ ساعت`;
  $("#statBots").textContent = num(stats.bots);
  $("#statBotsSub").textContent = `${num(stats.online)} آنلاین`;

  const days = planDays();
  const expired = customer.status === "expired" || (days !== null && days < 0);
  const plan = customer.planTitle || "شروع";
  $("#planBadge").textContent = expired ? "منقضی" : customer.status === "suspended" ? "غیرفعال" : "فعال";
  $("#planBadge").className = `badge ${expired || customer.status === "suspended" ? "warn" : "ok"}`;
  $("#chipPlan").innerHTML = `<span class="dot"></span> ${esc(plan)}`;
  $("#planStatus").innerHTML = [
    ["پلن", esc(plan)],
    ["هزینهٔ ماهانه", `${money.format(Number(customer.price) || 0)} تومان`],
    ["سقف ربات", `${num(customer.botLimit)} ربات`],
    ["تاریخ تمدید", customer.expiresAt ? date(customer.expiresAt) : "بدون انقضا"],
    ["روزهای باقی‌مانده", days === null ? "—" : days < 0 ? "منقضی" : `${num(days)} روز`],
  ]
    .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");

  const warning = $("#planWarning");
  if (expired || customer.status === "suspended") {
    warning.classList.remove("hidden");
    $("#planWarningText").textContent = expired
      ? "اشتراک شما به پایان رسیده است. از دکمهٔ تمدید، فاکتور بسازید."
      : "حساب شما غیرفعال است. برای فعال‌سازی با پشتیبانی تماس بگیرید.";
  } else {
    warning.classList.add("hidden");
  }

  $("#dashboardBots").innerHTML = state.bots.length
    ? state.bots.map((bot) => `<div class="status-row"><span dir="ltr">@${esc(bot.username || bot.label || bot.id)}</span><strong>${bot.webhookRemote ? "روی نسخهٔ اصلی" : bot.tokenInvalid ? "توکن نامعتبر" : bot.webhookStale ? "وبهوک قدیمی" : bot.webhookConfigured ? "متصل" : bot.status === "disabled" ? "خاموش" : "نیازمند اتصال"}</strong></div>`).join("")
    : `<div class="empty"><strong>هنوز رباتی اضافه نشده</strong><span>از بخش «ربات‌های من» توکن ربات را وارد کنید.</span></div>`;

  const recent = data.recent || [];
  $("#recentMessages").innerHTML = recent.length
    ? recent.map((item) => `<div class="feed-row">${contactAvatar(item.chat_id, item.bot_id, item.first_name, "feed-avatar")}<div><strong>${esc(item.first_name || item.username || "کاربر")}</strong><span>${esc(item.text || "")}</span></div><time>${clock(item.created_at)}</time></div>`).join("")
    : `<div class="empty"><strong>پیامی ثبت نشده</strong><span>پس از دریافت پیام، اینجا نمایش داده می‌شود.</span></div>`;
}

async function loadPortalChatSessions() {
  try {
    const data = await api("/api/portal/chat-sessions?gap=30", { cacheTtl: 30000 });
    const summaryNode = $("#portalChatSessionSummary");
    if (summaryNode && data.summary) {
      const sum = data.summary;
      summaryNode.innerHTML = [
        ["تعداد جلسات", num(sum.totalSessions)],
        ["کل دقیقهٔ گفت‌وگو", (Math.round(sum.totalMinutes * 10) / 10).toLocaleString("fa-IR")],
        ["شروع/پایان دوباره", num(sum.totalRestarts)],
        ["بلندترین جلسه (دقیقه)", (Math.round(sum.longestSessionMinutes * 10) / 10).toLocaleString("fa-IR")],
      ].map(([label, value]) => '<div class="status-row"><span>' + label + '</span><strong>' + value + '</strong></div>').join("");
    }
    const body = $("#portalChatSessionsBody");
    if (body) {
      const rows = data.sessions || [];
      const fmtTime = (ms) => new Date(ms).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
      body.innerHTML = rows.length
        ? rows.map((row) => '<tr><td>' + esc(row.name) + '</td><td>' + esc(row.date) + '</td><td dir="ltr">' + fmtTime(row.start) + '</td><td dir="ltr">' + fmtTime(row.end) + '</td><td>' + (Math.round(row.durationMinutes * 10) / 10) + '</td><td>' + num(row.messages) + '</td></tr>').join("")
        : '<tr><td colspan="6"><div class="empty"><strong>جلسه‌ای ثبت نشد</strong><span>در این بازه گفت‌وگویی نبود.</span></div></td></tr>';
    }
  } catch (e) {
    /* ignore */
  }
}

async function loadOverview() {
  state.overview = await api("/api/portal/overview", { cacheTtl: 30000 });
  state.customer = state.overview.customer || state.customer;
  renderOverview();
  renderPortalExtras();
  loadPortalChatSessions().catch(() => {});
}

function botLabel(bot) {
  return bot.username ? `@${bot.username}` : bot.label || bot.id;
}

function renderBots() {
  $("#botsBadge").textContent = `${num(state.bots.length)} ربات`;
  $("#botsBadge").className = `badge ${state.bots.length ? "ok" : "warn"}`;
  $("#botsList").innerHTML = state.bots.length
    ? state.bots.map((bot) => {
        const stateText = bot.webhookRemote
          ? `وبهوک روی نسخهٔ اصلی است · ${bot.primaryOrigin || ""}`
          : bot.tokenInvalid
          ? "توکن نامعتبر · Unauthorized"
          : bot.webhookStale
            ? "وبهوک نیازمند به‌روزرسانی"
            : bot.webhookConfigured
              ? "وبهوک ثبت شده"
              : bot.status === "disabled"
                ? "خاموش"
                : "نیازمند اتصال";
        const businessText = bot.businessConnected
          ? `حساب Business متصل: ${esc(bot.businessName || "متصل")}`
          : "حساب Business وصل نشده · برای اتصال، لینک «اتصال حساب تلگرام» را باز کنید و در Settings → Chat Automation همین ربات را اضافه کنید.";
        return `<div class="bot-row">
          <div class="bot-body"><strong dir="ltr">${esc(botLabel(bot))}</strong><small>${bot.tokenInvalid ? "توکن را از BotFather دوباره بگیرید و ربات را حذف/دوباره اضافه کنید." : stateText}${bot.status === "online" ? " · آنلاین" : ""}</small><small>${businessText}</small></div>
          <span class="badge ${bot.businessConnected ? "ok" : bot.webhookRemote ? "ok" : bot.tokenInvalid || bot.webhookStale ? "warn" : bot.webhookConfigured ? "ok" : ""}">${bot.businessConnected ? "Business متصل" : bot.webhookRemote ? "نسخهٔ اصلی" : bot.tokenInvalid ? "نامعتبر" : bot.webhookConfigured ? "متصل" : "بررسی"}</span>
          <div class="inline-actions">
            ${bot.telegramLink ? `<a class="btn btn-soft" href="${esc(bot.telegramLink)}" target="_blank" rel="noopener">اتصال حساب تلگرام</a><button class="btn btn-ghost" type="button" data-copy-text="${esc(bot.telegramLink)}">کپی لینک</button>` : ""}
            <button class="btn btn-soft" type="button" data-bot-action="connect" data-bot-id="${esc(bot.id)}">اتصال دوباره</button>
            <button class="btn btn-ghost" type="button" data-bot-action="disable" data-bot-id="${esc(bot.id)}">خاموش</button>
            <button class="btn btn-ghost" type="button" data-bot-action="remove" data-bot-id="${esc(bot.id)}">حذف</button>
          </div>
        </div>`;
      }).join("")
    : `<div class="empty"><strong>هنوز رباتی اضافه نشده</strong><span>توکن BotFather را در فرم کنار وارد کنید.</span></div>`;
}

async function loadBots() {
  const data = await api("/api/portal/bots", { cacheTtl: 30000 });
  state.bots = data.bots || [];
  renderBots();
  const filter = $("#inboxBotFilter");
  if (filter) {
    const current = filter.value;
    filter.innerHTML = `<option value="">همهٔ ربات‌ها</option>` + state.bots.map((bot) => `<option value="${esc(bot.id)}">${esc(botLabel(bot))}</option>`).join("");
    filter.value = state.bots.some((bot) => bot.id === current) ? current : "";
  }
  syncBotSelects();
}

function syncBotSelects() {
  for (const id of ["#ruleBotSelect", "#settingsBotSelect"]) {
    const select = $(id);
    if (!select) continue;
    const current = select.value;
    select.innerHTML = state.bots.length
      ? state.bots.map((bot) => `<option value="${esc(bot.id)}">${esc(botLabel(bot))}</option>`).join("")
      : `<option value="">رباتی ثبت نشده</option>`;
    select.value = state.bots.some((bot) => bot.id === current) ? current : state.bots[0]?.id || "";
  }
}

const DAYS = [
  [6, "شنبه"],
  [0, "یکشنبه"],
  [1, "دوشنبه"],
  [2, "سه‌شنبه"],
  [3, "چهارشنبه"],
  [4, "پنجشنبه"],
  [5, "جمعه"],
];

function renderHours(hours) {
  const map = new Map();
  try {
    for (const item of JSON.parse(hours || "[]")) map.set(Number(item.d), item);
  } catch {
    /* fall back to defaults */
  }
  $("#hoursGrid").innerHTML = DAYS.map(([day, label]) => {
    const item = map.get(day) || { on: day !== 5, from: "09:00", to: "18:00" };
    return `<div class="hours-row" data-day="${day}"><strong>${label}</strong><input type="checkbox" data-hour-on ${item.on ? "checked" : ""} /><input type="time" data-hour-from value="${esc(item.from || "09:00")}" /><input type="time" data-hour-to value="${esc(item.to || "18:00")}" /></div>`;
  }).join("");
}

function collectHours() {
  return $$("#hoursGrid .hours-row").map((row) => ({
    d: Number(row.dataset.day),
    on: $("[data-hour-on]", row).checked,
    from: $("[data-hour-from]", row).value || "09:00",
    to: $("[data-hour-to]", row).value || "18:00",
  }));
}

async function loadSettings() {
  if (!state.bots.length) await loadBots();
  const botId = $("#settingsBotSelect").value;
  if (!botId) {
    $("#settingsBotBadge").textContent = "بدون ربات";
    return;
  }
  const data = await api(`/api/portal/settings?botId=${encodeURIComponent(botId)}`, { cacheTtl: 30000 });
  state.settings = data.settings || {};
  const settings = state.settings;
  $("#settingsBotBadge").textContent = data.bot?.username ? `@${data.bot.username}` : botId;
  $("#setSecretary").value = settings.secretary_enabled ? "1" : "0";
  $("#setNotify").value = settings.notify_admin ? "1" : "0";
  $("#setConcise").value = settings.concise_mode === "1" || settings.concise_mode === true ? "1" : "0";
  $("#setTyping").value = settings.typing_indicator === "0" || settings.typing_indicator === false ? "0" : "1";
  $("#setTimezone").value = settings.timezone || "Asia/Tehran";
  $("#setAdminChat").value = settings.admin_chat_id || "";
  $("#setGreeting").value = settings.greeting_message || "";
  if ($("#setTtsGender")) $("#setTtsGender").value = settings.tts_gender || "female";
  if ($("#setTtsSpeed")) $("#setTtsSpeed").value = settings.tts_speed || "0";
  if ($("#setTtsStyle")) $("#setTtsStyle").value = settings.tts_style || "friendly";
  if ($("#setTtsVoice")) $("#setTtsVoice").value = settings.tts_voice || "en-US-AvaMultilingualNeural";
  $("#setAck").value = settings.ack_message || "";
  if ($("#setReceipt")) $("#setReceipt").value = settings.billing_receipt || "";
  if ($("#setReceiptFail")) $("#setReceiptFail").value = settings.billing_receipt_fail || "";
  $("#setAway").value = settings.away_message || "";
  renderHours(settings.work_hours);
}

$("#settingsBotSelect").addEventListener("change", () => loadSettings().catch((error) => toast(error.message, "error")));
let portalSettingsTimer = null;
let pendingPortalSettings = null;
let portalSettingsSaving = false;

function queuePortalSettings(body, button) {
  pendingPortalSettings = body;
  if (button) {
    button.disabled = true;
    button.textContent = "در حال ذخیره…";
  }
  if (portalSettingsTimer) clearTimeout(portalSettingsTimer);
  portalSettingsTimer = setTimeout(flushPortalSettings, 450);
}

async function flushPortalSettings() {
  portalSettingsTimer = null;
  if (portalSettingsSaving || !pendingPortalSettings) return;
  const body = pendingPortalSettings;
  pendingPortalSettings = null;
  portalSettingsSaving = true;
  const button = $("#settingsForm")?.querySelector("button[type=submit]");
  try {
    await api("/api/portal/settings", { method: "PUT", body });
    toast("تنظیمات این ربات ذخیره شد");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    portalSettingsSaving = false;
    if (button) {
      button.disabled = false;
      button.textContent = "ذخیره تنظیمات";
    }
    if (pendingPortalSettings) queuePortalSettings(pendingPortalSettings, button);
  }
}

$("#settingsForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  const botId = $("#settingsBotSelect").value;
  queuePortalSettings(
    {
      botId,
      settings: {
        secretary_enabled: $("#setSecretary").value === "1",
        notify_admin: $("#setNotify").value === "1",
        concise_mode: $("#setConcise").value === "1",
        typing_indicator: $("#setTyping").value === "1",
        timezone: $("#setTimezone").value.trim(),
        admin_chat_id: $("#setAdminChat").value.trim(),
        greeting_message: $("#setGreeting").value,
        tts_voice: $("#setTtsVoice")?.value || "en-US-AvaMultilingualNeural",
        tts_gender: $("#setTtsGender")?.value || "female",
        tts_speed: $("#setTtsSpeed")?.value || "0",
        tts_style: $("#setTtsStyle")?.value || "friendly",
        ack_message: $("#setAck").value,
        billing_receipt: $("#setReceipt")?.value || "",
        billing_receipt_fail: $("#setReceiptFail")?.value || "",
        away_message: $("#setAway").value,
        work_hours: collectHours(),
      },
    },
    button
  );
});

async function loadRules() {
  if (!state.bots.length) await loadBots();
  const botId = $("#ruleBotSelect").value;
  if (!botId) {
    state.rules = [];
    renderRules();
    return;
  }
  const data = await api(`/api/portal/rules?botId=${encodeURIComponent(botId)}`, { cacheTtl: 30000 });
  state.rules = data.rules || [];
  renderRules();
}

function renderRules() {
  $("#rulesBadge").textContent = `${num(state.rules.length)} قاعده`;
  $("#rulesEmpty").classList.toggle("hidden", state.rules.length > 0);
  $("#rulesBody").innerHTML = state.rules
    .map(
      (rule) => `<tr>
        <td><strong>${esc(rule.name)}</strong><small class="muted-line">${esc(rule.match_type)} · ${num(rule.hits)} اجرا</small></td>
        <td><span class="chip" dir="auto">${esc(ruleKeywordList(rule.keywords).join(", "))}</span></td>
        <td><span class="badge ${Number(rule.enabled) ? "ok" : "warn"}">${Number(rule.enabled) ? "فعال" : "خاموش"}</span></td>
        <td><div class="inline-actions"><button class="btn btn-ghost" type="button" data-rule-toggle="${rule.id}">${Number(rule.enabled) ? "خاموش کن" : "روشن کن"}</button><button class="btn btn-ghost" type="button" data-rule-edit="${rule.id}">ویرایش</button><button class="btn btn-ghost" type="button" data-rule-del="${rule.id}">حذف</button></div></td>
      </tr>`
    )
    .join("");
}

function resetRuleForm() {
  $("#ruleId").value = "";
  $("#ruleName").value = "";
  $("#ruleKeywords").value = "";
  $("#ruleReply").value = "";
  $("#rulePriority").value = "100";
  $("#ruleEnabled").value = "1";
  $("#ruleMatchType").value = "contains";
  $("#ruleFormMode").textContent = "جدید";
}

$("#ruleBotSelect").addEventListener("change", () => {
  resetRuleForm();
  loadRules().catch((error) => toast(error.message, "error"));
});
$("#ruleCancel").addEventListener("click", resetRuleForm);
$("#ruleForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  const label = button.textContent;
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال ذخیره…";
  try {
    const id = $("#ruleId").value;
    await api(id ? `/api/portal/rules/${id}` : "/api/portal/rules", {
      method: id ? "PUT" : "POST",
      body: {
        botId: $("#ruleBotSelect").value,
        name: $("#ruleName").value.trim(),
        keywords: $("#ruleKeywords").value.trim(),
        match_type: $("#ruleMatchType").value,
        reply: $("#ruleReply").value.trim(),
        priority: Number($("#rulePriority").value) || 100,
        enabled: $("#ruleEnabled").value === "1",
      },
    });
    resetRuleForm();
    await loadRules();
    toast(id ? "قاعده به‌روز شد" : "قاعده ساخته شد");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

$("#rulesBody").addEventListener("click", async (event) => {
  const edit = event.target.closest("[data-rule-edit]");
  const remove = event.target.closest("[data-rule-del]");
  const toggle = event.target.closest("[data-rule-toggle]");
  if (toggle) {
    const rule = state.rules.find((item) => String(item.id) === toggle.dataset.ruleToggle);
    if (!rule) return;
    toggle.disabled = true;
    try {
      await api(`/api/portal/rules/${rule.id}`, {
        method: "PUT",
        body: { botId: $("#ruleBotSelect").value, enabled: !Number(rule.enabled) },
      });
      await loadRules();
      toast(Number(rule.enabled) ? "قاعده خاموش شد" : "قاعده روشن شد");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      toggle.disabled = false;
    }
    return;
  }
  if (edit) {
    const rule = state.rules.find((item) => String(item.id) === edit.dataset.ruleEdit);
    if (!rule) return;
    $("#ruleId").value = rule.id;
    $("#ruleName").value = rule.name || "";
    $("#ruleKeywords").value = ruleKeywordList(rule.keywords).join(", ");
    $("#ruleMatchType").value = rule.match_type || "contains";
    $("#ruleReply").value = rule.reply || "";
    $("#rulePriority").value = String(rule.priority ?? 100);
    $("#ruleEnabled").value = Number(rule.enabled) ? "1" : "0";
    $("#ruleFormMode").textContent = "ویرایش";
    $("#ruleName").focus();
    return;
  }
  if (remove) {
    if (!confirm("این قاعده حذف شود؟")) return;
    try {
      await api(`/api/portal/rules/${remove.dataset.ruleDel}`, {
        method: "DELETE",
        body: { botId: $("#ruleBotSelect").value },
      });
      await loadRules();
      toast("قاعده حذف شد");
    } catch (error) {
      toast(error.message, "error");
    }
  }
});

$("#botForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال اتصال…";
  try {
    const result = await api("/api/portal/bots", {
      method: "POST",
      body: { token: $("#botToken").value.trim(), label: $("#botLabel").value.trim() },
    });
    $("#botToken").value = "";
    $("#botLabel").value = "";
    state.bots = result.bots || state.bots;
    renderBots();
    await loadOverview();
    toast(`ربات ${result.username ? `@${result.username}` : ""} اضافه شد`);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "افزودن و اتصال";
  }
});

$("#botsList").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-bot-action]");
  if (!button) return;
  const action = button.dataset.botAction;
  const id = button.dataset.botId;
  if (action === "remove" && !confirm("این ربات و وبهوکش حذف شود؟")) return;
  if (button.disabled) return;
  button.disabled = true;
  try {
    const data = await api(`/api/portal/bots/${encodeURIComponent(id)}${action === "remove" ? "" : `/${action}`}`, {
      method: action === "remove" ? "DELETE" : "POST",
    });
    state.bots = data.bots || state.bots;
    renderBots();
    await loadOverview();
    toast(action === "remove" ? "ربات حذف شد" : "وضعیت ربات به‌روز شد");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

// Contact avatars: the initial letter stays as a fallback and is covered by
// the Telegram profile photo when the worker can fetch one.
const failedAvatars = new Set();
function contactAvatar(chatId, botId, name, cls = "avatar") {
  const id = Number(chatId);
  const letter = esc((name || "؟").slice(0, 1));
  const fallback = `<span class="${cls}">${letter}</span>`;
  const key = `${botId || ""}:${id}`;
  if (!Number.isFinite(id) || failedAvatars.has(key)) return fallback;
  const src = `/api/portal/conversations/${id}/avatar${botId ? `?botId=${encodeURIComponent(botId)}` : ""}`;
  return `<span class="${cls} avatar-photo"><span class="avatar-txt">${letter}</span><img src="${src}" alt="" loading="lazy" decoding="async" data-contact-avatar="${esc(key)}" /></span>`;
}
document.addEventListener(
  "error",
  (event) => {
    const img = event.target;
    if (!img || img.tagName !== "IMG" || !img.dataset.contactAvatar) return;
    failedAvatars.add(img.dataset.contactAvatar);
    img.remove();
  },
  true
);

async function loadInbox() {
  const params = new URLSearchParams();
  if (state.activeBotId) params.set("botId", state.activeBotId);
  const query = $("#inboxSearch").value.trim();
  if (query) params.set("q", query);
  const data = await api(`/api/portal/conversations?${params}`, { cacheTtl: 15000 });
  state.conversations = data.conversations || [];
  $("#navUnread").textContent = num(state.conversations.reduce((sum, item) => sum + Number(item.unread || 0), 0));
  $("#navUnread").classList.toggle("hidden", !state.conversations.some((item) => item.unread > 0));
  $("#convList").innerHTML = state.conversations.length
    ? state.conversations.map((item) => `<button class="conv-item ${state.activeConversation?.chatId === item.chatId ? "is-active" : ""}" type="button" data-chat="${item.chatId}" data-bot="${esc(item.botId)}">
        ${contactAvatar(item.chatId, item.botId, item.name, "feed-avatar")}
        <span class="conv-body"><span class="conv-top"><strong>${esc(item.name)}</strong><time>${clock(item.lastAt)}</time></span><span class="conv-preview">${esc(item.lastText || "—")}</span></span>
        ${item.unread > 0 ? `<span class="unread">${num(item.unread)}</span>` : ""}
      </button>`).join("")
    : `<div class="empty"><strong>گفتگویی نیست</strong><span>با دریافت اولین پیام، اینجا نمایش داده می‌شود.</span></div>`;
  if (!state.conversations.length) {
    $("#threadPane").innerHTML = `<div class="thread-empty"><div class="empty-orb">💬</div><strong>گفتگویی نیست</strong><span>هنوز پیامی از مخاطبین این ربات‌ها ثبت نشده است.</span></div>`;
  }
}

$("#convList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-chat]");
  if (!button) return;
  openConversation(Number(button.dataset.chat), button.dataset.bot).catch((error) => toast(error.message, "error"));
});

$("#inboxBotFilter").addEventListener("change", () => {
  state.activeBotId = $("#inboxBotFilter").value;
  state.activeConversation = null;
  loadInbox().catch((error) => toast(error.message, "error"));
});
$("#inboxSearch").addEventListener("input", () => {
  clearTimeout(window.__portalSearch);
  window.__portalSearch = setTimeout(() => loadInbox().catch(() => {}), 220);
});

async function openConversation(chatId, botId) {
  const data = await api(`/api/portal/conversations/${chatId}/messages?botId=${encodeURIComponent(botId)}`, { cacheTtl: 15000 });
  state.activeConversation = data.contact;
  state.activeConversation.chatId = chatId;
  state.activeConversation.botId = botId;
  $$(".conv-item").forEach((item) => item.classList.toggle("is-active", Number(item.dataset.chat) === chatId));
  $("#threadPane").innerHTML = `<div class="thread-wrap">
    <header class="thread-head">
      ${contactAvatar(chatId, botId, data.contact.name, "avatar")}
      <div class="thread-meta"><strong>${esc(data.contact.name)}</strong><span dir="ltr">${data.contact.username ? `@${esc(data.contact.username)}` : data.contact.chatId}</span></div>
      <span class="badge">${data.contact.business ? "Business" : "ربات"}</span>
    </header>
    <form class="thread-meta-form" id="portalMetaForm">
      <input id="portalMetaTags" type="text" placeholder="برچسب‌ها با کاما…" value="${esc((data.contact.tags || []).join(", "))}" />
      <input id="portalMetaNote" type="text" placeholder="یادداشت دربارهٔ این گفتگو…" value="${esc(data.contact.note || "")}" />
      <button class="btn btn-ghost btn-sm" type="submit">ذخیره</button>
    </form>
    <div class="thread-messages" id="threadMessages">
      ${(data.messages || []).map((message) => `<div class="bubble ${message.direction === "in" ? "in" : message.direction === "auto" ? "auto" : "out"}"><span dir="auto">${esc(message.text)}</span><time>${clock(message.created_at)}</time>${message.status?.startsWith("failed") ? `<small class="bubble-error">${esc(message.status)}</small>` : ""}</div>`).join("") || `<div class="thread-empty"><strong>پیامی ثبت نشده</strong></div>`}
    </div>
    <div class="quick-replies" id="portalQuickReplies"></div>
    <form class="composer" id="portalReplyForm"><textarea id="portalReplyInput" rows="1" maxlength="4000" placeholder="پاسخ خود را بنویسید…"></textarea><button class="btn btn-primary" type="submit">ارسال</button></form>
  </div>`;
  const box = $("#threadMessages");
  box.scrollTop = box.scrollHeight;
  $("#portalReplyForm").addEventListener("submit", sendReply);
  bindPortalMeta(chatId, botId);
  renderQuickReplies();
}

async function sendReply(event) {
  event.preventDefault();
  const input = $("#portalReplyInput");
  const text = input.value.trim();
  if (!text) return;
  const button = event.target.querySelector("button[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  try {
    await api(`/api/portal/conversations/${state.activeConversation.chatId}/reply`, { method: "POST", body: { text } });
    input.value = "";
    await openConversation(state.activeConversation.chatId, state.activeConversation.botId);
    toast("پاسخ ارسال شد");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}


/* ------------------------------------------------------------------ */
/* subscription & billing                                              */
/* ------------------------------------------------------------------ */

const INVOICE_STATUS = {
  pending: "در انتظار پرداخت",
  review: "در انتظار تأیید",
  paid: "پرداخت‌شده",
  rejected: "ردشده",
  canceled: "لغوشده",
};

function daysLeftOf(expiresAt) {
  if (!Number(expiresAt)) return null;
  return Math.ceil((Number(expiresAt) - Date.now()) / 86400_000);
}

function renderBilling(data) {
  const customer = data.customer || {};
  const plan = data.plan || {};
  const usage = data.usage || {};
  const days = daysLeftOf(customer.expiresAt);
  const expired = customer.status === "expired" || (days !== null && days < 0);
  $("#billingBadge").textContent = expired ? "منقضی" : customer.status === "suspended" ? "غیرفعال" : "فعال";
  $("#billingBadge").className = `badge ${expired || customer.status === "suspended" ? "warn" : "ok"}`;
  $("#billingStatus").innerHTML = [
    ["پلن", esc(plan.title || "—")],
    ["هزینهٔ ماهانه", `${money.format(Number(data.monthlyPrice) || 0)} تومان`],
    ["سقف ربات", `${num(customer.botLimit)} ربات`],
    ["تاریخ تمدید", customer.expiresAt ? date(customer.expiresAt) : "بدون انقضا"],
    ["روزهای باقی‌مانده", days === null ? "—" : days < 0 ? "منقضی" : `${num(days)} روز`],
    ["مصرف این ماه", `${num(usage.used)} از ${num(usage.limit)} پاسخ خودکار`],
  ]
    .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");
  const ratio = Number(usage.limit) > 0 ? Math.min(100, (Number(usage.used) / Number(usage.limit)) * 100) : 0;
  $("#billingUsageBar").style.width = `${ratio}%`;
  $("#billingUsageBar").className = ratio >= 90 ? "danger" : ratio >= 70 ? "warn" : "";

  const months = data.months || [1, 3, 6, 12];
  $("#renewMonths").innerHTML = months
    .map((count) => `<option value="${count}">${count} ماه · ${money.format((Number(data.monthlyPrice) || 0) * count)} ت</option>`)
    .join("");
  updateRenewAmount();

  const billing = data.billing || {};
  const coin = data.coin || {};
  $("#payInfo").innerHTML = [
    ["شمارهٔ کارت", billing.card ? `<span dir="ltr">${esc(billing.card)}</span> <button class="btn btn-ghost btn-sm" type="button" data-copy-text="${esc(billing.card)}">کپی</button>` : "با پشتیبانی تماس بگیرید"],
    ["به نام", billing.holder ? esc(billing.holder) : "—"],
    ["پشتیبانی", billing.support ? esc(billing.support) : "—"],
    ["روش پرداخت", billing.gatewayReady ? "درگاه آنلاین، کارت‌به‌کارت یا F-coin" : "کارت‌به‌کارت یا F-coin"],
    [
      "موجودی F-coin",
      coin.registered
        ? `${num(coin.balance)} f-coin · هر واحد ${money.format(Number(coin.valueToman) || 0)} تومان`
        : "اول شناسهٔ تلگرام را ثبت کنید",
    ],
    coin.price ? ["یک ماه با F-coin", `${num(coin.price)} f-coin`] : null,
  ]
    .filter(Boolean)
    .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
    .join("") + (billing.note ? `<p class="hint-box">${esc(billing.note)}</p>` : "");

  const invoices = data.invoices || [];
  $("#invoicesEmpty").classList.toggle("hidden", invoices.length > 0);
  $("#invoicesBody").innerHTML = invoices
    .map(
      (invoice) => `<tr>
        <td><strong>#${invoice.id}</strong><small class="muted-line">${esc(INVOICE_STATUS[invoice.status] || invoice.status)}</small></td>
        <td>${num(invoice.months)} ماه</td>
        <td>${money.format(invoice.amount)} ت${invoice.discountAmount ? `<small class="muted-line">تخفیف ${money.format(invoice.discountAmount)}</small>` : ""}</td>
        <td><span class="badge ${invoice.status === "paid" ? "ok" : invoice.status === "rejected" ? "warn" : ""}">${esc(INVOICE_STATUS[invoice.status] || invoice.status)}</span></td>
        <td>${invoice.paidAt ? date(invoice.paidAt) : date(invoice.createdAt)}</td>
      </tr>`
    )
    .join("");

  const open = invoices.find((invoice) => invoice.status === "pending" || invoice.status === "review");
  const proofForm = $("#proofForm");
  proofForm.classList.toggle("hidden", !open);
  if (open) {
    $("#proofInvoiceId").value = open.id;
    $("#invoiceBox").classList.remove("hidden");
    $("#invoiceBox").innerHTML = `<strong>فاکتور #${open.id}</strong><span>مبلغ ${money.format(open.amount)} تومان · ${num(open.months)} ماه — بعد از واریز، کد پیگیری را ثبت کنید.</span>`;
  }
  $("#gatewayBtn").classList.toggle("hidden", !(open && billing.gatewayReady));
  if (open && billing.gatewayReady) $("#gatewayBtn").dataset.invoice = String(open.id);

  $("#accountChatId").value = customer.telegramChatId || "";
  $("#accountNotify").value = customer.notifyTelegram ? "1" : "0";
  $("#accountName").value = customer.name || "";
  $("#accountCompany").value = customer.company || "";
  $("#accountPhone").value = customer.phone || "";
  $("#accountEmail").value = customer.email || "";
  $("#accountUsername").value = customer.username || "";

  const siteUrl = location.origin;
  const panelUrl = `${siteUrl}${location.pathname}`;
  $("#accountSiteLink").href = siteUrl;
  $("#accountSiteLink").textContent = siteUrl;
  $("#sideSiteLink").href = siteUrl;
  $("#sideSiteLink").textContent = siteUrl;
  $("#accountLogin").innerHTML = [
    ["نام کاربری", `<span dir="ltr" class="mono">${esc(customer.username || "—")}</span>`],
    ["نشانی سایت", `<a href="${esc(siteUrl)}" target="_blank" rel="noopener" dir="ltr">${esc(siteUrl)}</a>`],
    ["لینک پنل", `<span dir="ltr">${esc(panelUrl)}</span>`],
  ]
    .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");

  const referral = data.referral || {};
  $("#referralBadge").textContent = referral.code || "—";
  $("#referralStatus").innerHTML = [
    ["کد دعوت", `<span dir="ltr">${esc(referral.code || "—")}</span>`],
    ["دعوت‌شده‌ها", num(referral.invited)],
    ["هدیهٔ هر خرید", `${num(referral.bonusDays)} روز`],
  ]
    .map(([label, value]) => `<div class="status-row"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");
  $("#copyReferralBtn").dataset.link = referral.link || "";
}

function coinCostForMonths(months) {
  const coin = state.billing?.coin || {};
  const price = Number(state.billing?.monthlyPrice) || 0;
  const value = Number(coin.valueToman) || 0;
  if (!price || !value) return 0;
  return Math.max(1, Math.ceil((price * months) / value));
}

function updateRenewAmount() {
  const months = Number($("#renewMonths")?.value) || 1;
  const price = Number(state.billing?.monthlyPrice) || 0;
  $("#renewAmount").textContent = price ? `${money.format(price * months)} تومان` : "مبلغ با پشتیبانی هماهنگ می‌شود";
  const coinBtn = $("#coinBtn");
  if (!coinBtn) return;
  const coin = state.billing?.coin || {};
  const cost = coinCostForMonths(months);
  coinBtn.classList.toggle("hidden", !cost);
  if (!cost) return;
  coinBtn.textContent = `پرداخت با F-coin (${num(cost)})`;
  const enough = coin.registered && Number(coin.balance) >= cost;
  coinBtn.disabled = !enough;
  coinBtn.title = enough
    ? ""
    : coin.registered
      ? "موجودی F-coin کافی نیست"
      : "اول شناسهٔ تلگرام را در «حساب من» ثبت کنید";
}

async function loadBilling() {
  const data = await api("/api/portal/billing", { cacheTtl: 30000 });
  state.billing = data;
  state.customer = data.customer || state.customer;
  renderBilling(data);
  // Operators are owner-only; a 403 here just leaves the card empty.
  loadOperators().catch(() => {});
}

function renderOperators(data) {
  const operators = data.operators || [];
  state.operators = operators;
  const limit = Number(data.limit) || 1;
  $("#operatorsBadge").textContent = `${num(operators.length)} کاربر`;
  $("#operatorHint").textContent = `سقف پلن شما ${num(limit)} کاربر`;
  $("#operatorsList").innerHTML = operators.length
    ? operators
        .map(
          (op) => `<div class="status-row">
            <span dir="ltr">${esc(op.username)}</span>
            <strong>${op.role === "viewer" ? "فقط مشاهده" : "اپراتور"}</strong>
            <span class="inline-actions">
              <button class="btn btn-ghost" type="button" data-operator-edit="${op.id}">ویرایش</button>
              <button class="btn btn-ghost" type="button" data-operator-delete="${op.id}">حذف</button>
            </span>
          </div>`
        )
        .join("")
    : `<div class="empty"><strong>کاربری ساخته نشده</strong><span>فقط حساب مالک فعال است.</span></div>`;
}

async function loadOperators() {
  renderOperators(await api("/api/portal/operators", { cacheTtl: 15000 }));
}

function resetOperatorForm() {
  $("#operatorId").value = "";
  $("#operatorUsername").value = "";
  $("#operatorName").value = "";
  $("#operatorRole").value = "agent";
  $("#operatorPassword").value = "";
}

$("#renewMonths")?.addEventListener("change", updateRenewAmount);

$("#renewForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const data = await api("/api/portal/billing/invoice", {
      method: "POST",
      body: { months: Number($("#renewMonths").value) || 1, code: $("#renewCode").value.trim() },
    });
    $("#renewCode").value = "";
    toast(`فاکتور #${data.invoice.id} ساخته شد`);
    await loadBilling();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("#proofForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  try {
    await api("/api/portal/billing/proof", {
      method: "POST",
      body: { id: Number($("#proofInvoiceId").value), reference: $("#proofRef").value.trim() },
    });
    $("#proofRef").value = "";
    toast("رسید ثبت شد؛ منتظر تأیید مدیر بمانید");
    await loadBilling();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("#coinBtn")?.addEventListener("click", async (event) => {
  const months = Number($("#renewMonths")?.value) || 1;
  const cost = coinCostForMonths(months);
  if (!cost || !window.confirm(`اشتراک ${months} ماهه با ${cost} f-coin پرداخت شود؟`)) return;
  event.target.disabled = true;
  try {
    await api("/api/portal/billing/coin", { method: "POST", body: { months } });
    toast("اشتراک با F-coin تمدید شد");
    await loadBilling();
  } catch (error) {
    toast(error.message, "error");
    event.target.disabled = false;
  }
});

$("#gatewayBtn")?.addEventListener("click", async (event) => {
  const id = Number(event.target.dataset.invoice || 0);
  if (!id) return;
  event.target.disabled = true;
  try {
    const data = await api("/api/portal/billing/checkout", { method: "POST", body: { id } });
    window.location.href = data.payUrl;
  } catch (error) {
    toast(error.message, "error");
    event.target.disabled = false;
  }
});

$("#accountForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  const label = button.textContent;
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال ذخیره…";
  try {
    const data = await api("/api/portal/account", {
      method: "PUT",
      body: {
        telegram_chat_id: $("#accountChatId").value.trim(),
        notify_telegram: $("#accountNotify").value === "1",
        name: $("#accountName").value.trim(),
        company: $("#accountCompany").value.trim(),
        phone: $("#accountPhone").value.trim(),
        email: $("#accountEmail").value.trim(),
      },
    });
    // Show what the server actually stored, not what was typed.
    const customer = data.customer || {};
    if (customer.telegramChatId !== undefined) $("#accountChatId").value = customer.telegramChatId || "";
    if (customer.notifyTelegram !== undefined) $("#accountNotify").value = customer.notifyTelegram ? "1" : "0";
    if (customer.name !== undefined) $("#accountName").value = customer.name || "";
    if (customer.company !== undefined) $("#accountCompany").value = customer.company || "";
    if (customer.phone !== undefined) $("#accountPhone").value = customer.phone || "";
    if (customer.email !== undefined) $("#accountEmail").value = customer.email || "";
    toast("حساب ذخیره شد");
    await loadBilling();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

$("#passwordForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  const label = button.textContent;
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال تغییر…";
  try {
    await api("/api/portal/account/password", {
      method: "PUT",
      body: { current: $("#passwordCurrent").value, next: $("#passwordNext").value },
    });
    $("#passwordCurrent").value = "";
    $("#passwordNext").value = "";
    toast("رمز عوض شد؛ دستگاه‌های دیگر از حساب خارج شدند");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

$("#copyReferralBtn")?.addEventListener("click", async (event) => {
  const link = event.target.dataset.link || "";
  if (!link) return;
  try {
    await navigator.clipboard.writeText(link);
    toast("لینک دعوت کپی شد");
  } catch {
    toast(link);
  }
});

$("#usernameForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  const label = button.textContent;
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال ذخیره…";
  try {
    const data = await api("/api/portal/account/username", {
      method: "PUT",
      body: { username: $("#accountUsername").value.trim() },
    });
    state.customer = data.customer || state.customer;
    $("#accountUsername").value = state.customer?.username || "";
    toast("نام کاربری ذخیره شد؛ از این به بعد با همین نام وارد شوید");
    await loadBilling();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

$("#copyPanelLink")?.addEventListener("click", async () => {
  const link = `${location.origin}${location.pathname}`;
  try {
    await navigator.clipboard.writeText(link);
    toast("لینک پنل کپی شد");
  } catch {
    toast(link);
  }
});

$("#operatorForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  const editing = Number($("#operatorId").value) > 0;
  if (button.disabled) return;
  button.disabled = true;
  try {
    const data = await api("/api/portal/operators", {
      method: "POST",
      body: {
        id: Number($("#operatorId").value) || 0,
        username: $("#operatorUsername").value.trim(),
        name: $("#operatorName").value.trim(),
        role: $("#operatorRole").value,
        password: $("#operatorPassword").value,
      },
    });
    resetOperatorForm();
    renderOperators(data);
    toast(editing ? "کاربر ذخیره شد" : "کاربر اضافه شد");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("#operatorCancel")?.addEventListener("click", resetOperatorForm);

$("#operatorsList")?.addEventListener("click", async (event) => {
  const edit = event.target.closest("[data-operator-edit]");
  const remove = event.target.closest("[data-operator-delete]");
  try {
    if (edit) {
      const operator = state.operators.find((item) => Number(item.id) === Number(edit.dataset.operatorEdit));
      if (!operator) return;
      $("#operatorId").value = operator.id;
      $("#operatorUsername").value = operator.username || "";
      $("#operatorName").value = operator.name || "";
      $("#operatorRole").value = operator.role === "viewer" ? "viewer" : "agent";
      $("#operatorPassword").value = "";
      return;
    }
    if (remove) {
      const id = Number(remove.dataset.operatorDelete);
      const operator = state.operators.find((item) => Number(item.id) === id);
      if (!window.confirm(`کاربر «${operator?.username || id}» حذف شود؟`)) return;
      const data = await api(`/api/portal/operators/${id}`, { method: "DELETE" });
      renderOperators(data);
      toast("کاربر حذف شد");
    }
  } catch (error) {
    toast(error.message, "error");
  }
});

$("#deleteAccountForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!window.confirm("حساب، ربات‌ها و همهٔ داده‌های شما برای همیشه پاک شود؟ این کار برگشت‌پذیر نیست.")) return;
  const button = event.target.querySelector("button[type=submit]");
  const label = button.textContent;
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "در حال حذف…";
  try {
    await api("/api/portal/account/delete", {
      method: "POST",
      body: { password: $("#deleteAccountPassword").value },
    });
    $("#deleteAccountPassword").value = "";
    state.customer = null;
    state.operator = null;
    toast("حساب حذف شد");
    showLogin();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

/* ------------------------------------------------------------------ */
/* extra customer features: notice, chart, quick replies, meta, sim   */
/* ------------------------------------------------------------------ */

function portalWeekday(dateStr) {
  try {
    return new Intl.DateTimeFormat("fa-IR", { weekday: "short" }).format(new Date(`${dateStr}T00:00:00Z`));
  } catch { return dateStr; }
}

function renderPortalExtras() {
  const data = state.overview || {};
  const noticeBox = $("#portalNotice");
  if (noticeBox) {
    const text = String(data.notice || "").trim();
    let dismissed = "";
    try { dismissed = localStorage.getItem("monchi_portal_notice_dismissed") || ""; } catch {}
    const show = Boolean(text) && dismissed !== text;
    noticeBox.classList.toggle("hidden", !show);
    if (show) $("#portalNoticeText").textContent = text;
    noticeBox.dataset.text = text;
  }

  const chart = $("#portalChart");
  if (chart) {
    const rows = data.chart || [];
    const total = rows.reduce((sum, item) => sum + Number(item.count || 0), 0);
    if ($("#portalChartTotal")) $("#portalChartTotal").textContent = `${num(total)} پیام`;
    const max = Math.max(1, ...rows.map((item) => Number(item.count) || 0));
    chart.innerHTML = rows.length
      ? rows.map((item) => {
          const count = Number(item.count) || 0;
          const height = count === 0 ? 4 : Math.max(10, Math.round((count / max) * 118));
          return `<div class="chart-col"><span class="chart-value">${count ? num(count) : ""}</span><div class="chart-bar ${count ? "" : "zero"}" style="height:${height}px"></div><span class="chart-label">${esc(portalWeekday(item.date))}</span></div>`;
        }).join("")
      : `<div class="empty"><strong>داده‌ای نیست</strong><span>پس از دریافت پیام، نمودار پر می‌شود.</span></div>`;
  }

  const rulesBox = $("#portalTopRules");
  if (rulesBox) {
    const rules = data.topRules || [];
    rulesBox.innerHTML = rules.length
      ? rules.map((rule, index) => `<div class="rank-item"><span class="rank-index">${num(index + 1)}</span><strong>${esc(rule.name)}</strong><span>${num(rule.hits)} اجرا</span></div>`).join("")
      : `<div class="empty"><strong>قاعده‌ای نیست</strong><span>از بخش «قواعد پاسخ» اولین قاعده را بسازید.</span></div>`;
  }
}

$("#portalNoticeClose")?.addEventListener("click", () => {
  const box = $("#portalNotice");
  const text = box?.dataset.text || "";
  if (text) {
    try { localStorage.setItem("monchi_portal_notice_dismissed", text); } catch {}
  }
  box?.classList.add("hidden");
});

document.addEventListener("click", async (event) => {
  const copy = event.target.closest("[data-copy-text]");
  if (!copy) return;
  const text = copy.dataset.copyText || "";
  if (!text) return;
  try { await navigator.clipboard.writeText(text); toast("کپی شد"); } catch { toast(text); }
});

function bindPortalMeta(chatId, botId) {
  const form = $("#portalMetaForm");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.target.querySelector("button[type=submit]");
    if (button.disabled) return;
    button.disabled = true;
    try {
      const result = await api(`/api/portal/conversations/${chatId}/meta`, {
        method: "PUT",
        body: {
          botId,
          tags: $("#portalMetaTags").value.trim(),
          note: $("#portalMetaNote").value.trim(),
        },
      });
      if (state.activeConversation) {
        state.activeConversation.tags = result.tags || [];
        state.activeConversation.note = result.note || "";
      }
      $("#portalMetaTags").value = (result.tags || []).join(", ");
      $("#portalMetaNote").value = result.note || "";
      toast("یادداشت و برچسب ذخیره شد");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  });
}

const QUICK_REPLY_KEY = "monchi_portal_quick_replies";
function getQuickReplies() {
  try {
    const list = JSON.parse(localStorage.getItem(QUICK_REPLY_KEY) || "[]");
    return Array.isArray(list) ? list.filter((item) => typeof item === "string" && item.trim()).slice(0, 20) : [];
  } catch { return []; }
}
function saveQuickReplies(list) {
  try { localStorage.setItem(QUICK_REPLY_KEY, JSON.stringify(list.slice(0, 20))); } catch {}
}
function renderQuickReplies() {
  const box = $("#portalQuickReplies");
  if (!box) return;
  const list = getQuickReplies();
  box.innerHTML = list
    .map((text, index) => `<span class="quick-chip-wrap"><button class="quick-chip" type="button" data-quick-reply="${index}" title="${esc(text)}">${esc(text.slice(0, 28))}</button><button class="quick-chip-remove" type="button" data-quick-reply-remove="${index}" aria-label="حذف پاسخ آماده">✕</button></span>`)
    .join("") + `<button class="quick-chip quick-chip-add" type="button" data-quick-reply-add>＋ پاسخ آماده</button>`;
}

document.addEventListener("click", (event) => {
  const use = event.target.closest("[data-quick-reply]");
  if (use) {
    const text = getQuickReplies()[Number(use.dataset.quickReply)] || "";
    const input = $("#portalReplyInput");
    if (input && text) {
      input.value = input.value ? `${input.value}\n${text}` : text;
      input.focus();
    }
    return;
  }
  const remove = event.target.closest("[data-quick-reply-remove]");
  if (remove) {
    const list = getQuickReplies();
    const index = Number(remove.dataset.quickReplyRemove);
    if (!confirm(`پاسخ آماده «${(list[index] || "").slice(0, 30)}» حذف شود؟`)) return;
    list.splice(index, 1);
    saveQuickReplies(list);
    renderQuickReplies();
    return;
  }
  const add = event.target.closest("[data-quick-reply-add]");
  if (add) {
    const input = $("#portalReplyInput");
    const typed = input?.value.trim() || "";
    const text = prompt("متن پاسخ آماده را بنویسید:", typed || "");
    if (!text || !text.trim()) return;
    const list = getQuickReplies();
    if (!list.includes(text.trim())) list.push(text.trim());
    saveQuickReplies(list);
    renderQuickReplies();
    toast("پاسخ آماده ذخیره شد");
  }
});

function ruleKeywordList(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list.map((item) => String(item).trim()).filter(Boolean);
    } catch { /* fall through to comma split */ }
  }
  return raw.split(/[,\n،]/).map((item) => item.trim()).filter(Boolean);
}

function normalizeRuleText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[\u064A\u0649]/g, "ی")
    .replace(/\u0643/g, "ک")
    .replace(/[\u200c\u200f\u200e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function renderRuleSim() {
  const input = $("#ruleSimInput");
  const box = $("#ruleSimResult");
  if (!input || !box) return;
  const text = normalizeRuleText(input.value);
  if (!text) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  const rules = (state.rules || [])
    .filter((rule) => Number(rule.enabled))
    .sort((a, b) => Number(a.priority || 100) - Number(b.priority || 100));
  let matched = null;
  for (const rule of rules) {
    const keywords = ruleKeywordList(rule.keywords).map(normalizeRuleText).filter(Boolean);
    const type = rule.match_type || "contains";
    const hit = keywords.some((keyword) => {
      if (type === "exact") return text === keyword;
      if (type === "starts") return text.startsWith(keyword);
      if (type === "regex") {
        try { return new RegExp(keyword, "i").test(text); } catch { return false; }
      }
      return text.includes(keyword);
    });
    if (hit) { matched = rule; break; }
  }
  box.classList.remove("hidden");
  box.classList.toggle("notice-ok", Boolean(matched));
  box.innerHTML = matched
    ? `<strong>قاعده «${esc(matched.name)}» پاسخ می‌دهد</strong><span>${esc(matched.reply || "")}</span>`
    : `<strong>هیچ قاعده‌ای پاسخ نمی‌دهد</strong><span>اگر پاسخ خودکار روشن باشد، پیام به منشی هوشمند یا مدیر می‌رسد.</span>`;
}

$("#ruleSimInput")?.addEventListener("input", renderRuleSim);

/* customer command palette */
function customerPaletteItems() {
  const items = Object.entries(TITLES).map(([view, meta]) => ({
    title: meta[0], sub: `بخش پنل · ${meta[1]}`, run: () => switchView(view),
  }));
  for (const bot of state.bots || []) {
    items.push({ title: botLabel(bot), sub: "ربات من", run: () => switchView("bots") });
  }
  for (const rule of state.rules || []) {
    items.push({ title: rule.name || "قاعده", sub: `قاعده پاسخ · ${ruleKeywordList(rule.keywords).join(", ")}`, run: () => switchView("rules") });
  }
  for (const item of state.conversations || []) {
    items.push({ title: item.name, sub: `گفتگو · ${item.lastText || ""}`, run: () => switchView("inbox").then(() => openConversation(item.chatId, item.botId)) });
  }
  items.push(
    { title: "تغییر تم روشن/تاریک", sub: "عملیات سریع", run: () => $("#themeToggleBtn")?.click() },
    { title: "تازه‌سازی", sub: "عملیات سریع", run: () => $("#refreshBtn")?.click() }
  );
  return items;
}

function renderCustomerPalette(query = "") {
  const q = String(query || "").trim().toLowerCase();
  const items = customerPaletteItems().filter((item) => !q || `${item.title} ${item.sub}`.toLowerCase().includes(q)).slice(0, 20);
  state.paletteItems = items;
  const box = $("#customerPaletteResults");
  if (!box) return;
  box.innerHTML = items.length
    ? items.map((item, index) => `<button class="palette-item" type="button" data-palette-index="${index}"><strong>${esc(item.title)}</strong><small>${esc(item.sub)}</small></button>`).join("")
    : `<div class="palette-empty">چیزی پیدا نشد. عبارت دیگری امتحان کنید.</div>`;
}

function openCustomerPalette() {
  const modal = $("#customerPaletteModal");
  if (!modal) return;
  modal.classList.remove("hidden");
  $("#customerPaletteInput").value = "";
  renderCustomerPalette("");
  setTimeout(() => $("#customerPaletteInput")?.focus(), 40);
}
function closeCustomerPalette() { $("#customerPaletteModal")?.classList.add("hidden"); }

$("#customerPaletteBtn")?.addEventListener("click", openCustomerPalette);
$("#customerPaletteInput")?.addEventListener("input", (event) => renderCustomerPalette(event.target.value));
$("#customerPaletteInput")?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    const first = state.paletteItems?.[0];
    if (first) { closeCustomerPalette(); first.run(); }
  }
});
$("#customerPaletteResults")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-palette-index]");
  if (!button) return;
  const item = state.paletteItems?.[Number(button.dataset.paletteIndex)];
  if (!item) return;
  closeCustomerPalette();
  item.run();
});
$$("[data-close-customer-palette]").forEach((node) => node.addEventListener("click", closeCustomerPalette));
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if ($("#customerPaletteModal")?.classList.contains("hidden")) openCustomerPalette(); else closeCustomerPalette();
  }
  if (event.key === "Escape") closeCustomerPalette();
});

init();

installLiquidSave({ formatNumber: (value) => num(value) });
