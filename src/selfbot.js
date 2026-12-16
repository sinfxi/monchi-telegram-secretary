import "./squish.css";
import "./selfbot.css";
import { initSquish } from "./squish.js";

initSquish();

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const $ = (selector) => document.querySelector(selector);
const faNum = new Intl.NumberFormat("fa-IR");
const state = { rules: [], templates: [], loaded: false };

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);

let toastTimer = 0;
function toast(message) {
  const box = $("#sbToast");
  box.textContent = message;
  box.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.add("hidden"), 2600);
}

function showLogin() {
  $("#sbBoot").classList.add("hidden");
  $("#sbPanel").classList.add("hidden");
  $("#sbLogin").classList.remove("hidden");
}

function showPanel() {
  $("#sbBoot").classList.add("hidden");
  $("#sbLogin").classList.add("hidden");
  $("#sbPanel").classList.remove("hidden");
}

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (response.status === 401) {
    showLogin();
    throw new Error("ابتدا وارد شوید.");
  }
  if (!response.ok) throw new Error(data?.message || "درخواست ناموفق بود.");
  return data;
}

function when(timestamp) {
  if (!timestamp) return "—";
  return new Date(timestamp).toLocaleString("fa-IR");
}

/* datetime-local wants local wall-clock time without a timezone suffix. */
function toLocalInput(timestamp) {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/* ------------------------------------------------------------------ */
/* login                                                               */
/* ------------------------------------------------------------------ */

$("#sbLoginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = $("#sbLoginError");
  error.textContent = "";
  const username = $("#sbUsername").value.trim();
  const password = $("#sbPassword").value;
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.ok === false) {
      error.textContent = data?.message || "نام کاربری یا رمز درست نیست.";
      return;
    }
    $("#sbPassword").value = "";
    showPanel();
    await load();
  } catch {
    error.textContent = "اتصال برقرار نشد؛ دوباره تلاش کنید.";
  }
});

/* ------------------------------------------------------------------ */
/* overview                                                            */
/* ------------------------------------------------------------------ */

async function loadOverview() {
  const data = await api("/api/selfbot/overview");
  const engine = data.engine || {};
  const counts = data.counts || {};
  const pill = $("#sbStatusPill");
  pill.classList.remove("is-online", "is-offline");

  if (engine.online) {
    pill.textContent = "متصل";
    pill.classList.add("is-online");
  } else {
    pill.textContent = engine.lastSeen ? "قطع" : "هنوز وصل نشده";
    pill.classList.add("is-offline");
  }

  $("#sbTokenWarn").classList.toggle("hidden", Boolean(data.tokenConfigured));
  $("#sbStatusLine").textContent = engine.online
    ? "موتور سلف‌بات روی حساب خودتان در حال اجراست."
    : "موتور را روی کامپیوتر خودتان اجرا کنید تا پیام‌ها و قواعد فعال شوند.";

  const account = engine.account || {};
  $("#sbAccount").textContent = account.id
    ? `${account.name || "بدون نام"}${account.username ? ` (@${account.username})` : ""} · ${account.id}`
    : "—";
  $("#sbLastSeen").textContent = when(engine.lastSeen);
  $("#sbVersion").textContent = engine.version || "—";
  $("#sbRuleCount").textContent = `${faNum.format(counts.rulesEnabled || 0)} از ${faNum.format(
    counts.rules || 0
  )}`;
  $("#sbJobCount").textContent = `${faNum.format(counts.jobsPending || 0)} در صف · ${faNum.format(
    counts.jobsFailed || 0
  )} ناموفق`;
  $("#sbScheduled").textContent = counts.jobsScheduled
    ? `${faNum.format(counts.jobsScheduled)} کار · بعدی ${when(data.nextScheduledAt)}`
    : "—";
  renderLogs(data.logs || []);
}

/* ------------------------------------------------------------------ */
/* one-time pairing code                                               */
/* ------------------------------------------------------------------ */

let pairTimer = 0;

function stopPairCountdown() {
  clearInterval(pairTimer);
  pairTimer = 0;
}

function renderPairCountdown(expiresAt) {
  const box = $("#sbPairBox");
  const code = $("#sbPairCode");
  const timer = $("#sbPairCountdown");
  const tick = () => {
    const remaining = Math.ceil((expiresAt - Date.now()) / 1000);
    if (remaining <= 0) {
      stopPairCountdown();
      code.textContent = "";
      timer.textContent = "رمز پاک شد؛ رمز تازه بسازید.";
      return;
    }
    const minutes = Math.floor(remaining / 60);
    const seconds = String(remaining % 60).padStart(2, "0");
    timer.textContent = `اعتبار: ${minutes}:${seconds}`;
  };
  box.classList.remove("hidden");
  tick();
  stopPairCountdown();
  pairTimer = setInterval(tick, 1000);
}

async function loadPairedEngines() {
  const data = await api("/api/selfbot/engine-tokens");
  const tokens = data.tokens || [];
  const list = $("#sbPairedList");
  if (!tokens.length) {
    list.innerHTML = '<li class="sb-empty">هنوز موتوری با رمز یکبارمصرف وصل نشده است.</li>';
    return;
  }
  list.innerHTML = tokens
    .map(
      (token) => `<li>
        <div>
          <p class="sb-item-title">موتور متصل №${faNum.format(token.id)}</p>
          <p class="sb-item-meta">وصل‌شده: ${escapeHtml(when(token.createdAt))} · آخرین استفاده: ${escapeHtml(
            when(token.lastUsedAt)
          )}</p>
        </div>
        <div class="sb-item-actions">
          <button class="sb-btn sb-btn-danger" type="button" data-token-revoke="${token.id}">قطع اتصال</button>
        </div>
      </li>`
    )
    .join("");
}

$("#sbPairBtn").addEventListener("click", async () => {
  try {
    const data = await api("/api/selfbot/pair-code", { method: "POST" });
    $("#sbPairCode").textContent = data.code || "";
    renderPairCountdown(Number(data.expiresAt || 0));
    toast("رمز اتصال ساخته شد؛ ۲ دقیقه اعتبار دارد.");
    await loadOverview();
  } catch (error) {
    toast(error.message);
  }
});

$("#sbPairedList").addEventListener("click", async (event) => {
  const revoke = event.target.closest("[data-token-revoke]");
  if (!revoke) return;
  try {
    await api(`/api/selfbot/engine-tokens/${Number(revoke.dataset.tokenRevoke)}`, {
      method: "DELETE",
    });
    toast("اتصال موتور قطع شد.");
    await Promise.all([loadPairedEngines(), loadOverview()]);
  } catch (error) {
    toast(error.message);
  }
});

function renderLogs(logs) {
  const body = $("#sbLogs");
  if (!logs.length) {
    body.innerHTML = '<tr><td colspan="4" class="sb-empty">هنوز رویدادی ثبت نشده است.</td></tr>';
    return;
  }
  body.innerHTML = logs
    .map(
      (log) => `<tr>
        <td>${escapeHtml(when(log.created_at))}</td>
        <td>${escapeHtml(log.level)}</td>
        <td dir="ltr">${escapeHtml(log.event)}</td>
        <td>${escapeHtml(log.detail)}</td>
      </tr>`
    )
    .join("");
}

/* ------------------------------------------------------------------ */
/* rules                                                               */
/* ------------------------------------------------------------------ */

const MATCH_LABELS = { keyword: "کلیدواژه", regex: "عبارت منظم", any: "هر پیام" };
const SCOPE_LABELS = {
  all: "همه",
  private: "خصوصی",
  group: "گروه",
  channel: "کانال",
  bot: "ربات",
};
const ACTION_LABELS = {
  reply: "پاسخ دوستانه",
  forward: "بازفرست",
  notify: "اعلان در پنل",
  mark_read: "علامت خوانده‌شدن",
  delete: "حذف پیام",
};

function ruleForm() {
  return {
    name: $("#sbRuleName").value.trim(),
    match_type: $("#sbRuleType").value,
    pattern: $("#sbRulePattern").value.trim(),
    chat_scope: $("#sbRuleScope").value,
    action: $("#sbRuleAction").value,
    response: $("#sbRuleResponse").value.trim(),
    forward_to: $("#sbRuleForward").value.trim(),
    cooldown_seconds: Number($("#sbRuleCooldown").value || 30),
    max_per_hour: Number($("#sbRuleMax").value || 20),
    enabled: $("#sbRuleEnabled").checked,
  };
}

function syncForwardField() {
  const isForward = $("#sbRuleAction").value === "forward";
  $("#sbRuleForwardField").classList.toggle("hidden", !isForward);
  $("#sbRuleForward").required = isForward;
}

$("#sbRuleAction").addEventListener("change", syncForwardField);
syncForwardField();

async function loadRules() {
  const data = await api("/api/selfbot/rules");
  state.rules = data.rules || [];
  const list = $("#sbRuleList");
  if (!state.rules.length) {
    list.innerHTML = '<li class="sb-empty">قاعده‌ای ساخته نشده است؛ با فرم بالا یکی بسازید.</li>';
    return;
  }
  list.innerHTML = state.rules
    .map((rule) => {
      const match = rule.match_type === "any" ? "هر پیام" : `«${rule.pattern}»`;
      return `<li>
        <div>
          <p class="sb-item-title">${escapeHtml(rule.name)} ${rule.enabled ? "" : "· خاموش"}</p>
          <p class="sb-item-meta">
            ${escapeHtml(MATCH_LABELS[rule.match_type] || rule.match_type)}: ${escapeHtml(match)} ·
            ${escapeHtml(SCOPE_LABELS[rule.chat_scope] || rule.chat_scope)} ·
            ${escapeHtml(ACTION_LABELS[rule.action] || rule.action)}${
              rule.action === "forward" && rule.forward_to
                ? ` → <bdi dir="ltr">${escapeHtml(rule.forward_to)}</bdi>`
                : ""
            } ·
            ${faNum.format(rule.max_per_hour)} در ساعت
          </p>
          ${rule.response ? `<p class="sb-item-body">${escapeHtml(rule.response)}</p>` : ""}
        </div>
        <div class="sb-item-actions">
          <button class="sb-btn sb-btn-ghost" type="button" data-rule-toggle="${rule.id}">
            ${rule.enabled ? "خاموش کن" : "روشن کن"}
          </button>
          <button class="sb-btn sb-btn-danger" type="button" data-rule-delete="${rule.id}">حذف</button>
        </div>
      </li>`;
    })
    .join("");
}

$("#sbRuleForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/selfbot/rules", { method: "POST", body: ruleForm() });
    toast("قاعده ذخیره شد.");
    $("#sbRuleForm").reset();
    $("#sbRuleCooldown").value = "30";
    $("#sbRuleMax").value = "20";
    $("#sbRuleForward").value = "";
    $("#sbRuleEnabled").checked = true;
    syncForwardField();
    await Promise.all([loadRules(), loadOverview()]);
  } catch (error) {
    toast(error.message);
  }
});

$("#sbRuleList").addEventListener("click", async (event) => {
  const toggle = event.target.closest("[data-rule-toggle]");
  const remove = event.target.closest("[data-rule-delete]");
  try {
    if (toggle) {
      const id = Number(toggle.dataset.ruleToggle);
      const rule = state.rules.find((item) => item.id === id);
      if (!rule) return;
      await api(`/api/selfbot/rules/${id}`, {
        method: "PUT",
        body: { ...rule, enabled: !rule.enabled },
      });
      toast(rule.enabled ? "قاعده خاموش شد." : "قاعده روشن شد.");
      await Promise.all([loadRules(), loadOverview()]);
    }
    if (remove) {
      await api(`/api/selfbot/rules/${Number(remove.dataset.ruleDelete)}`, { method: "DELETE" });
      toast("قاعده حذف شد.");
      await Promise.all([loadRules(), loadOverview()]);
    }
  } catch (error) {
    toast(error.message);
  }
});

/* ------------------------------------------------------------------ */
/* templates                                                           */
/* ------------------------------------------------------------------ */

async function loadTemplates() {
  const data = await api("/api/selfbot/templates");
  state.templates = data.templates || [];
  const list = $("#sbTemplateList");
  if (!state.templates.length) {
    list.innerHTML = '<li class="sb-empty">قالبی ساخته نشده است.</li>';
    return;
  }
  list.innerHTML = state.templates
    .map(
      (template) => `<li>
        <div>
          <p class="sb-item-title">${escapeHtml(template.name)}</p>
          <p class="sb-item-body">${escapeHtml(template.body)}</p>
        </div>
        <div class="sb-item-actions">
          <button class="sb-btn sb-btn-ghost" type="button" data-template-copy="${template.id}">کپی</button>
          <button class="sb-btn sb-btn-danger" type="button" data-template-delete="${template.id}">حذف</button>
        </div>
      </li>`
    )
    .join("");
}

$("#sbTemplateForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/selfbot/templates", {
      method: "POST",
      body: { name: $("#sbTemplateName").value.trim(), body: $("#sbTemplateBody").value.trim() },
    });
    toast("قالب ذخیره شد.");
    $("#sbTemplateForm").reset();
    await Promise.all([loadTemplates(), loadOverview()]);
  } catch (error) {
    toast(error.message);
  }
});

$("#sbTemplateList").addEventListener("click", async (event) => {
  const copy = event.target.closest("[data-template-copy]");
  const remove = event.target.closest("[data-template-delete]");
  try {
    if (copy) {
      const template = state.templates.find((item) => item.id === Number(copy.dataset.templateCopy));
      if (!template) return;
      await navigator.clipboard.writeText(template.body);
      toast("متن قالب کپی شد.");
    }
    if (remove) {
      await api(`/api/selfbot/templates/${Number(remove.dataset.templateDelete)}`, {
        method: "DELETE",
      });
      toast("قالب حذف شد.");
      await Promise.all([loadTemplates(), loadOverview()]);
    }
  } catch (error) {
    toast(error.message);
  }
});

/* ------------------------------------------------------------------ */
/* manual send                                                         */
/* ------------------------------------------------------------------ */

$("#sbSendForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const atInput = $("#sbSendAt");
  const at = atInput.value ? new Date(atInput.value).getTime() : 0;
  if (atInput.value) {
    if (!Number.isFinite(at) || at <= Date.now()) {
      toast("زمان ارسال باید در آینده باشد.");
      return;
    }
    if (at < Date.now() + 45_000) {
      toast("زمان ارسال باید حداقل یک دقیقه بعد از الان باشد.");
      return;
    }
  }
  try {
    await api("/api/selfbot/send", {
      method: "POST",
      body: {
        chat_id: $("#sbSendChat").value.trim(),
        text: $("#sbSendText").value.trim(),
        ...(at ? { scheduled_at: at } : {}),
      },
    });
    toast(at ? `پیام برای ${when(at)} زمان‌بندی شد.` : "پیام در صف ارسال گذاشته شد.");
    $("#sbSendText").value = "";
    atInput.value = "";
    await loadOverview();
  } catch (error) {
    toast(error.message);
  }
});

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

const backMatch = location.pathname.match(/^(.*)\/selfbot\/?$/);
$("#sbBack").href = backMatch && backMatch[1] ? backMatch[1] : "/";

async function load() {
  $("#sbSendAt").min = toLocalInput(Date.now() + 60_000);
  await Promise.all([loadOverview(), loadRules(), loadTemplates(), loadPairedEngines()]);
  state.loaded = true;
}

$("#sbRefresh").addEventListener("click", () => {
  load().then(() => toast("به‌روزرسانی شد.")).catch((error) => toast(error.message));
});

(async function boot() {
  try {
    const response = await fetch("/api/auth/session", { credentials: "same-origin" });
    if (!response.ok) {
      showLogin();
      return;
    }
    showPanel();
    await load();
  } catch {
    showLogin();
  }
})();
