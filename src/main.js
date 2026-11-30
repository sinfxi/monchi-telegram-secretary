import "./style.css";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

document.documentElement.classList.add("js");

/* ---------- header ---------- */
const header = $("#siteHeader");
const onScroll = () => header.classList.toggle("is-scrolled", window.scrollY > 10);
onScroll();
window.addEventListener("scroll", onScroll, { passive: true });

/* ---------- scroll progress ---------- */
const progress = $("#scrollProgress");
const updateProgress = () => {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  progress.style.width = `${max > 0 ? Math.min(100, (window.scrollY / max) * 100) : 0}%`;
};
updateProgress();
window.addEventListener("scroll", updateProgress, { passive: true });
window.addEventListener("resize", updateProgress);

/* ---------- mobile menu ---------- */
const menuBtn = $("#menuBtn");
const navLinks = $("#navLinks");

menuBtn.addEventListener("click", () => {
  const open = navLinks.classList.toggle("is-open");
  menuBtn.setAttribute("aria-expanded", String(open));
  menuBtn.setAttribute("aria-label", open ? "بستن منو" : "باز کردن منو");
});

navLinks.addEventListener("click", (event) => {
  if (event.target.closest("a")) {
    navLinks.classList.remove("is-open");
    menuBtn.setAttribute("aria-expanded", "false");
  }
});

/* ---------- footer year ---------- */
try {
  $("#year").textContent = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { year: "numeric" })
    .format(new Date())
    .replace(/\D+$/u, "");
} catch {
  /* keep static year */
}

/* ---------- live bot link ---------- */
(async () => {
  const status = $("#botStatus");
  try {
    const response = await fetch("/api/public/config", { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error("unavailable");
    const config = await response.json();
    applySiteConfig(config.site);
    const username = String(config.botUsername || "").replace(/^@/, "").trim();
    const ready = Boolean(config.tokenConfigured);
    const setLive = (key, state, text) => {
      const dot = $(`#live${key}Dot`);
      const value = $(`#live${key}`);
      if (dot) dot.dataset.state = state;
      if (value) value.textContent = text;
    };
    setLive("Bot", ready && username ? "ok" : "idle", username ? `@${username}` : "در انتظار توکن");
    setLive("Business", config.businessConnected ? "ok" : "idle", config.businessConnected ? "متصل" : "وصل نشده");
    setLive("Secretary", config.secretary ? "ok" : "idle", config.secretary ? "روشن" : "خاموش");
    const businessState = $("#businessState");
    if (businessState) {
      businessState.dataset.state = config.businessConnected ? "ok" : "idle";
      businessState.textContent = config.businessConnected ? "متصل" : "وصل نشده";
    }

    if (username) {
      const url = `https://t.me/${username}`;
      $$(".js-bot-link").forEach((link) => {
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener";
      });
      if (ready) {
        status.dataset.state = "online";
        status.innerHTML = `<span class="dot"></span> @${username}`;
        $("#botNote").textContent = "ربات فعال است؛ روی دکمه بزنید و در تلگرام شروع کنید.";
        $("#botNoteBottom").textContent = "با زدن دکمه، تلگرام باز می‌شود و گفتگو با ربات شروع می‌شود.";
      } else {
        status.dataset.state = "offline";
        status.innerHTML = `<span class="dot"></span> @${username} · در انتظار توکن`;
        if (businessState) businessState.textContent = "در انتظار توکن";
      }
    } else {
      status.dataset.state = "offline";
      status.innerHTML = `<span class="dot"></span> در انتظار اتصال ربات`;
      if (businessState) businessState.textContent = "در انتظار توکن";
    }
  } catch {
    status.dataset.state = "offline";
    status.innerHTML = `<span class="dot"></span> در انتظار اتصال ربات`;
    const businessState = $("#businessState");
    if (businessState) {
      businessState.dataset.state = "idle";
      businessState.textContent = "نامشخص";
    }
    ["Bot", "Business", "Secretary"].forEach((key) => {
      const dot = $(`#live${key}Dot`);
      const value = $(`#live${key}`);
      if (dot) dot.dataset.state = "unknown";
      if (value) value.textContent = "نامشخص";
    });
  }
})();

/* ---------- scroll reveal ---------- */
const revealTargets = $$(
  ".section-head, .reason, .feature-card, .timeline li, .panel-lock, .step, .checklist, .cta, .faq-item, .login-copy, .login-box"
);
revealTargets.forEach((element) => element.classList.add("reveal"));
if ("IntersectionObserver" in window && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -40px" }
  );
  revealTargets.forEach((element) => observer.observe(element));
} else {
  revealTargets.forEach((element) => element.classList.add("is-visible"));
}

/* ---------- setup checklist (local only) ---------- */
const setupBoxes = $$("[data-setup]");
const checklistKey = "monchi_setup_v1";
let savedSetup = {};
try {
  savedSetup = JSON.parse(localStorage.getItem(checklistKey) || "{}") || {};
} catch {
  savedSetup = {};
}

const updateChecklist = () => {
  const done = setupBoxes.filter((box) => box.checked).length;
  const total = setupBoxes.length;
  const count = $("#checklistCount");
  const bar = $("#checklistBar");
  if (count) count.textContent = `${done.toLocaleString("fa-IR")} از ${total.toLocaleString("fa-IR")}`;
  if (bar) bar.style.width = `${total ? (done / total) * 100 : 0}%`;
  try {
    localStorage.setItem(checklistKey, JSON.stringify(Object.fromEntries(setupBoxes.map((box) => [box.dataset.setup, box.checked]))));
  } catch {
    /* storage may be disabled */
  }
};

setupBoxes.forEach((box) => {
  box.checked = Boolean(savedSetup[box.dataset.setup]);
  box.addEventListener("change", updateChecklist);
});
updateChecklist();

/* ---------- panel login ---------- */
const siteLogin = $("#siteLogin");
if (siteLogin) {
  const passwordInput = $("#sitePassword");
  const message = $("#siteLoginMsg");
  const button = $("#siteLoginBtn");
  const say = (state, text) => {
    message.dataset.state = state;
    message.textContent = text;
  };

  siteLogin.addEventListener("submit", async (event) => {
    event.preventDefault();
    const password = passwordInput.value.trim();
    if (!password) {
      say("error", "رمز عبور را وارد کنید.");
      passwordInput.focus();
      return;
    }
    button.disabled = true;
    say("", "در حال بررسی…");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        say("error", data.message || "ورود ناموفق بود.");
        return;
      }
      say("ok", "ورود موفق؛ در حال انتقال…");
      window.location.href = data.redirect;
    } catch {
      say("error", "ارتباط با سرور برقرار نشد.");
    } finally {
      button.disabled = false;
    }
  });
}

/* ---------- copy to clipboard ---------- */
$$("[data-copy]").forEach((button) => {
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy || "");
    } catch {
      return;
    }
    const original = button.textContent;
    button.textContent = "کپی شد";
    button.classList.add("is-copied");
    setTimeout(() => {
      button.textContent = original;
      button.classList.remove("is-copied");
    }, 1600);
  });
});

/* ---------- owner-managed site content ---------- */
function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function applySiteConfig(site) {
  if (!site) return;
  if (/^#[0-9a-f]{6}$/i.test(String(site.accent || ""))) {
    document.documentElement.style.setProperty("--sage", site.accent);
  }
  $$("[data-site-brand]").forEach((node) => {
    if (site.brand) node.textContent = site.brand;
  });

  const setCustom = (selector, value) => {
    const node = $(selector);
    if (!node || !value) return;
    if (normalizeText(node.dataset.siteDefault) === normalizeText(value)) return;
    node.textContent = value;
  };
  setCustom("#siteEyebrow", site.heroEyebrow);
  setCustom("#siteHeroTitle", site.heroTitle);
  setCustom("#siteHeroLead", site.heroLead);
  $$(".site-cta-label").forEach((node) => {
    if (!site.ctaLabel) return;
    if (normalizeText(node.dataset.siteDefault) === normalizeText(site.ctaLabel)) return;
    node.textContent = site.ctaLabel;
  });

  if (site.title) {
    document.title = site.title;
    $('meta[property="og:title"]')?.setAttribute("content", site.title);
  }
  if (site.description) {
    $('meta[name="description"]')?.setAttribute("content", site.description);
    $('meta[property="og:description"]')?.setAttribute("content", site.description);
  }

  renderAnnouncement(site.announcement);
  renderContactLinks(site.contact);
  bindLeadForm();
  if (site.analytics !== false) trackVisit();
}

function renderAnnouncement(announcement) {
  let banner = $("#siteNotice");
  if (!announcement) {
    banner?.remove();
    return;
  }
  if (!banner) {
    banner = document.createElement("div");
    banner.className = "site-notice";
    banner.id = "siteNotice";
    banner.setAttribute("role", "status");
    banner.innerHTML = `<div class="container"><span></span><a class="site-notice-link"></a></div>`;
    document.body.prepend(banner);
  }
  let link = banner.querySelector(".site-notice-link");
  if (!link) {
    link = document.createElement("a");
    link.className = "site-notice-link";
    banner.querySelector(".container")?.append(link);
  }
  let text = banner.querySelector("span");
  if (!text) {
    text = document.createElement("span");
    banner.querySelector(".container")?.prepend(text);
  }
  if (text) text.textContent = announcement.text;
  if (link) {
    const href = String(announcement.link || "").trim();
    link.textContent = "بیشتر بدانید ←";
    link.hidden = !href;
    if (href) {
      link.href = href;
      if (/^https?:\/\//i.test(href)) {
        link.target = "_blank";
        link.rel = "noopener";
      } else {
        link.removeAttribute("target");
      }
    }
  }
}

function renderContactLinks(contact) {
  if (!contact) return;
  const email = String(contact.email || "").trim();
  const phone = String(contact.phone || "").trim();
  const emailItem = $("#siteContactEmailItem");
  const emailLink = $("#siteContactEmailLink");
  if (emailItem && emailLink) {
    emailItem.classList.toggle("hidden", !email);
    if (email) {
      emailLink.href = `mailto:${email}`;
      emailLink.textContent = email;
    }
  }
  const phoneItem = $("#siteContactPhoneItem");
  const phoneLink = $("#siteContactPhoneLink");
  if (phoneItem && phoneLink) {
    phoneItem.classList.toggle("hidden", !phone);
    if (phone) {
      phoneLink.href = `tel:${phone.replace(/\s+/g, "")}`;
      phoneLink.textContent = phone;
    }
  }
}

let leadFormBound = false;
function bindLeadForm() {
  const form = $("#siteContactForm");
  if (!form || leadFormBound) return;
  leadFormBound = true;
  const message = $("#leadFormMsg");
  const button = $("#leadSubmitBtn");
  const say = (state, text) => {
    if (!message) return;
    message.dataset.state = state;
    message.textContent = text;
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      name: $("#leadName").value.trim(),
      contact: $("#leadContact").value.trim(),
      message: $("#leadMessage").value.trim(),
      website: $("#leadWebsite").value,
      source: window.location.pathname,
    };
    if (payload.name.length < 2) return say("error", "نام را کامل بنویسید.");
    if (payload.contact.length < 3) return say("error", "ایمیل یا آیدی تلگرام را وارد کنید.");
    button.disabled = true;
    say("", "در حال ارسال…");
    try {
      const response = await fetch("/api/site/lead", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        say("error", data.message || "ارسال نشد؛ دوباره تلاش کنید.");
        return;
      }
      form.reset();
      say("ok", "پیام رسید؛ به‌زودی پاسخ می‌دهیم.");
    } catch {
      say("error", "ارتباط با سرور برقرار نشد.");
    } finally {
      button.disabled = false;
    }
  });
}

function trackVisit() {
  try {
    const payload = JSON.stringify({ path: window.location.pathname, referrer: document.referrer || "" });
    if (navigator.sendBeacon) {
      navigator.sendBeacon("/api/site/hit", new Blob([payload], { type: "application/json" }));
      return;
    }
    fetch("/api/site/hit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* analytics is optional */
  }
}

bindLeadForm();
