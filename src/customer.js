import "./admin.css";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const faNum = new Intl.NumberFormat("fa-IR");
const money = new Intl.NumberFormat("fa-IR");
const TITLES = {
  dashboard: ["داشبورد", "نمای کلی ربات‌های شما"],
  bots: ["ربات‌های من", "افزودن، اتصال و وضعیت وبهوک"],
  inbox: ["گفتگوها", "پیام‌های مخاطبین ربات‌های شما"],
};

const state = {
  customer: null,
  overview: null,
  bots: [],
  conversations: [],
  activeConversation: null,
  activeBotId: "",
  view: "dashboard",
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
  const wrap = $("#toast");
  const node = document.createElement("div");
  node.className = `toast ${type === "error" ? "error" : ""}`;
  node.textContent = message;
  wrap.appendChild(node);
  setTimeout(() => node.remove(), 4200);
}

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await response.json();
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
  return data;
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
  switchView("dashboard");
}

async function init() {
  try {
    const session = await api("/api/portal/session");
    if (!session.authenticated) throw new Error("unauthorized");
    state.customer = session.customer;
    await loadOverview();
    await loadBots();
    startPanel();
  } catch {
    showLogin();
  }
}

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#loginBtn");
  $("#loginError").textContent = "";
  button.disabled = true;
  button.textContent = "در حال بررسی…";
  try {
    const result = await api("/api/portal/login", {
      method: "POST",
      body: { username: $("#loginUsername").value.trim(), password: $("#loginPassword").value },
    });
    state.customer = result.customer;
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
      ? "اشتراک شما به پایان رسیده است. برای تمدید با پشتیبانی تماس بگیرید."
      : "حساب شما غیرفعال است. برای فعال‌سازی با پشتیبانی تماس بگیرید.";
  } else {
    warning.classList.add("hidden");
  }

  $("#dashboardBots").innerHTML = state.bots.length
    ? state.bots.map((bot) => `<div class="status-row"><span dir="ltr">@${esc(bot.username || bot.label || bot.id)}</span><strong>${bot.tokenInvalid ? "توکن نامعتبر" : bot.webhookStale ? "وبهوک قدیمی" : bot.webhookConfigured ? "متصل" : bot.status === "disabled" ? "خاموش" : "نیازمند اتصال"}</strong></div>`).join("")
    : `<div class="empty"><strong>هنوز رباتی اضافه نشده</strong><span>از بخش «ربات‌های من» توکن ربات را وارد کنید.</span></div>`;

  const recent = data.recent || [];
  $("#recentMessages").innerHTML = recent.length
    ? recent.map((item) => `<div class="feed-row"><span class="feed-avatar">${esc((item.first_name || "؟").slice(0, 1))}</span><div><strong>${esc(item.first_name || item.username || "کاربر")}</strong><span>${esc(item.text || "")}</span></div><time>${clock(item.created_at)}</time></div>`).join("")
    : `<div class="empty"><strong>پیامی ثبت نشده</strong><span>پس از دریافت پیام، اینجا نمایش داده می‌شود.</span></div>`;
}

async function loadOverview() {
  state.overview = await api("/api/portal/overview");
  state.customer = state.overview.customer || state.customer;
  renderOverview();
}

function botLabel(bot) {
  return bot.username ? `@${bot.username}` : bot.label || bot.id;
}

function renderBots() {
  $("#botsBadge").textContent = `${num(state.bots.length)} ربات`;
  $("#botsBadge").className = `badge ${state.bots.length ? "ok" : "warn"}`;
  $("#botsList").innerHTML = state.bots.length
    ? state.bots.map((bot) => {
        const stateText = bot.tokenInvalid
          ? "توکن نامعتبر · Unauthorized"
          : bot.webhookStale
            ? "وبهوک نیازمند به‌روزرسانی"
            : bot.webhookConfigured
              ? "وبهوک ثبت شده"
              : bot.status === "disabled"
                ? "خاموش"
                : "نیازمند اتصال";
        return `<div class="bot-row">
          <div class="bot-body"><strong dir="ltr">${esc(botLabel(bot))}</strong><small>${bot.tokenInvalid ? "توکن را از BotFather دوباره بگیرید و ربات را حذف/دوباره اضافه کنید." : stateText}${bot.status === "online" ? " · آنلاین" : ""}</small></div>
          <span class="badge ${bot.tokenInvalid || bot.webhookStale ? "warn" : bot.webhookConfigured ? "ok" : ""}">${bot.tokenInvalid ? "نامعتبر" : bot.webhookConfigured ? "متصل" : "بررسی"}</span>
          <div class="inline-actions">
            <button class="btn btn-soft" type="button" data-bot-action="connect" data-bot-id="${esc(bot.id)}">اتصال دوباره</button>
            <button class="btn btn-ghost" type="button" data-bot-action="disable" data-bot-id="${esc(bot.id)}">خاموش</button>
            <button class="btn btn-ghost" type="button" data-bot-action="remove" data-bot-id="${esc(bot.id)}">حذف</button>
          </div>
        </div>`;
      }).join("")
    : `<div class="empty"><strong>هنوز رباتی اضافه نشده</strong><span>توکن BotFather را در فرم کنار وارد کنید.</span></div>`;
}

async function loadBots() {
  const data = await api("/api/portal/bots");
  state.bots = data.bots || [];
  renderBots();
  const filter = $("#inboxBotFilter");
  if (filter) {
    const current = filter.value;
    filter.innerHTML = `<option value="">همهٔ ربات‌ها</option>` + state.bots.map((bot) => `<option value="${esc(bot.id)}">${esc(botLabel(bot))}</option>`).join("");
    filter.value = state.bots.some((bot) => bot.id === current) ? current : "";
  }
}

$("#botForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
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

async function loadInbox() {
  const params = new URLSearchParams();
  if (state.activeBotId) params.set("botId", state.activeBotId);
  const query = $("#inboxSearch").value.trim();
  if (query) params.set("q", query);
  const data = await api(`/api/portal/conversations?${params}`);
  state.conversations = data.conversations || [];
  $("#navUnread").textContent = num(state.conversations.reduce((sum, item) => sum + Number(item.unread || 0), 0));
  $("#navUnread").classList.toggle("hidden", !state.conversations.some((item) => item.unread > 0));
  $("#convList").innerHTML = state.conversations.length
    ? state.conversations.map((item) => `<button class="conv-item ${state.activeConversation?.chatId === item.chatId ? "is-active" : ""}" type="button" data-chat="${item.chatId}" data-bot="${esc(item.botId)}">
        <span class="feed-avatar">${esc((item.name || "؟").slice(0, 1))}</span>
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
  const data = await api(`/api/portal/conversations/${chatId}/messages?botId=${encodeURIComponent(botId)}`);
  state.activeConversation = data.contact;
  state.activeConversation.chatId = chatId;
  state.activeConversation.botId = botId;
  $$(".conv-item").forEach((item) => item.classList.toggle("is-active", Number(item.dataset.chat) === chatId));
  $("#threadPane").innerHTML = `<div class="thread-wrap">
    <header class="thread-head">
      <span class="avatar">${esc((data.contact.name || "؟").slice(0, 1))}</span>
      <div class="thread-meta"><strong>${esc(data.contact.name)}</strong><span dir="ltr">${data.contact.username ? `@${esc(data.contact.username)}` : data.contact.chatId}</span></div>
      <span class="badge">${data.contact.business ? "Business" : "ربات"}</span>
    </header>
    <div class="thread-messages" id="threadMessages">
      ${(data.messages || []).map((message) => `<div class="bubble ${message.direction === "in" ? "in" : message.direction === "auto" ? "auto" : "out"}"><span dir="auto">${esc(message.text)}</span><time>${clock(message.created_at)}</time>${message.status?.startsWith("failed") ? `<small class="bubble-error">${esc(message.status)}</small>` : ""}</div>`).join("") || `<div class="thread-empty"><strong>پیامی ثبت نشده</strong></div>`}
    </div>
    <form class="composer" id="portalReplyForm"><textarea id="portalReplyInput" rows="1" maxlength="4000" placeholder="پاسخ خود را بنویسید…"></textarea><button class="btn btn-primary" type="submit">ارسال</button></form>
  </div>`;
  const box = $("#threadMessages");
  box.scrollTop = box.scrollHeight;
  $("#portalReplyForm").addEventListener("submit", sendReply);
}

async function sendReply(event) {
  event.preventDefault();
  const input = $("#portalReplyInput");
  const text = input.value.trim();
  if (!text) return;
  const button = event.target.querySelector("button[type=submit]");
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

init();
