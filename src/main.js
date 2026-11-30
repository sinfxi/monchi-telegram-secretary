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
