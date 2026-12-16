import "./style.css";
import "./squish.css";
import { initSquish } from "./squish.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

document.documentElement.classList.add("js");

/* ---------- site address ---------- */
// Shown in the footer so the link people copy is always the live address.
const siteAddressLink = $("#siteAddressLink");
if (siteAddressLink) {
  siteAddressLink.href = `${location.origin}/`;
  siteAddressLink.textContent = location.origin;
}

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

// Close the mobile menu when tapping outside of it or when the viewport grows.
document.addEventListener("click", (event) => {
  if (!navLinks.classList.contains("is-open")) return;
  if (event.target.closest("#navLinks") || event.target.closest("#menuBtn")) return;
  navLinks.classList.remove("is-open");
  menuBtn.setAttribute("aria-expanded", "false");
});
window.addEventListener("resize", () => {
  if (window.innerWidth > 940) {
    navLinks.classList.remove("is-open");
    menuBtn.setAttribute("aria-expanded", "false");
  }
});

/* ---------- 3D parallax / tilt ---------- */
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const isTouch = window.matchMedia("(hover: none) and (pointer: coarse)").matches;

const heroVisual = $(".hero-visual");
const heroPanel = $(".link-panel");
const aurora = $(".aurora");

if (!reduceMotion && !isTouch) {
  // Pointer tilt on the hero visual + connection panel (CSS reads the vars).
  if (heroPanel) {
    heroPanel.addEventListener("pointermove", (event) => {
      const rect = heroPanel.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - 0.5;
      const y = (event.clientY - rect.top) / rect.height - 0.5;
      heroPanel.style.setProperty("--ry", `${x * 10}deg`);
      heroPanel.style.setProperty("--rx", `${-y * 8}deg`);
      heroPanel.style.setProperty("--mx", `${(x + 0.5) * 100}%`);
      heroPanel.style.setProperty("--my", `${(y + 0.5) * 100}%`);
    });
    heroPanel.addEventListener("pointerleave", () => {
      heroPanel.style.setProperty("--ry", "0deg");
      heroPanel.style.setProperty("--rx", "0deg");
      heroPanel.style.setProperty("--mx", "50%");
      heroPanel.style.setProperty("--my", "50%");
    });
  }
  if (heroVisual) {
    heroVisual.addEventListener("pointermove", (event) => {
      const rect = heroVisual.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - 0.5;
      const y = (event.clientY - rect.top) / rect.height - 0.5;
      heroVisual.style.setProperty("--hx", x.toFixed(3));
      heroVisual.style.setProperty("--hy", y.toFixed(3));
    });
    heroVisual.addEventListener("pointerleave", () => {
      heroVisual.style.setProperty("--hx", "0");
      heroVisual.style.setProperty("--hy", "0");
    });
  }

  // Scroll-driven parallax for aurora + hero visual
  let ticking = false;
  const onParallax = () => {
    const y = window.scrollY;
    if (aurora) {
      aurora.style.transform = `translate3d(0, ${y * 0.12}px, 0)`;
    }
    if (heroPanel) {
      const rect = heroPanel.getBoundingClientRect();
      const inView = rect.top < window.innerHeight && rect.bottom > 0;
      if (inView) {
        heroPanel.style.setProperty("--parallax", `${(rect.top - window.innerHeight / 2) * -0.05}px`);
      }
    }
    ticking = false;
  };
  window.addEventListener(
    "scroll",
    () => {
      if (!ticking) {
        requestAnimationFrame(onParallax);
        ticking = true;
      }
    },
    { passive: true }
  );
  onParallax();
}

/* ---------- 3D tilt on cards ---------- */
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
const tiltBound = new WeakSet();
function attachTilt(element) {
  if (reduceMotion || !finePointer || !element || tiltBound.has(element)) return;
  tiltBound.add(element);
  element.classList.add("tilt");
  let frame = 0;
  let pointer = null;
  const apply = () => {
    frame = 0;
    if (!pointer) return;
    const rect = element.getBoundingClientRect();
    const px = Math.min(1, Math.max(0, (pointer.x - rect.left) / rect.width));
    const py = Math.min(1, Math.max(0, (pointer.y - rect.top) / rect.height));
    element.style.setProperty("--ry", `${(px - 0.5) * 9}deg`);
    element.style.setProperty("--rx", `${(0.5 - py) * 7}deg`);
    element.style.setProperty("--mx", `${px * 100}%`);
    element.style.setProperty("--my", `${py * 100}%`);
  };
  const reset = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    pointer = null;
    element.classList.remove("is-tilting");
    element.style.setProperty("--rx", "0deg");
    element.style.setProperty("--ry", "0deg");
    element.style.setProperty("--mx", "50%");
    element.style.setProperty("--my", "50%");
  };
  element.addEventListener("pointermove", (event) => {
    if (event.pointerType && event.pointerType !== "mouse") return;
    element.classList.add("is-tilting");
    pointer = { x: event.clientX, y: event.clientY };
    if (!frame) frame = requestAnimationFrame(apply);
  });
  element.addEventListener("pointerleave", reset);
  element.addEventListener("pointercancel", reset);
}
$$(".reason, .step, .panel-lock, .timeline").forEach(attachTilt);

/* ---------- footer year ---------- */
try {
  $("#year").textContent = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { year: "numeric" })
    .format(new Date())
    .replace(/\D+$/u, "");
} catch {
  /* keep static year */
}

/* ---------- live bot link ---------- */
let siteConfigApplied = false;
let liveConfigInFlight = false;
// Short-lived client cache for the public config so a single visitor doesn't
// hammer the server on every poll; revalidated in the background after TTL.
let __publicConfigCache = { data: null, exp: 0 };
async function fetchPublicConfig() {
  if (__publicConfigCache.data && __publicConfigCache.exp > Date.now()) {
    // Revalidate in background without blocking the UI.
    if (__publicConfigCache.exp - Date.now() < 5000) {
      fetch("/api/public/config", { headers: { accept: "application/json" } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d) __publicConfigCache = { data: d, exp: Date.now() + 30000 }; })
        .catch(() => {});
    }
    return __publicConfigCache.data;
  }
  const response = await fetch("/api/public/config", { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("unavailable");
  const data = await response.json();
  __publicConfigCache = { data, exp: Date.now() + 30000 };
  return data;
}
async function refreshLiveConfig() {
  if (document.hidden) return;
  if (liveConfigInFlight) return;
  liveConfigInFlight = true;
  const status = $("#botStatus");
  try {
    const config = await fetchPublicConfig();
    const firstApply = !siteConfigApplied;
    applySiteConfig(config.site, { trackVisit: firstApply });
    siteConfigApplied = true;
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
  } finally {
    liveConfigInFlight = false;
  }
}
refreshLiveConfig();
// The strip only reports whether the bot is wired up; a page that polls it every
// second multiplied one visitor into 60 requests a minute. Fifteen seconds is
// still "live" to a reader and cuts that load by an order of magnitude.
setInterval(() => {
  if (document.hidden) return;
  refreshLiveConfig();
}, 15000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshLiveConfig();
});

/* ---------- capability catalog ---------- */
const CAP_ICONS = {
  chat: '<path d="M4 5h16v11H9l-5 4V5Z"/><path d="M8 9h8M8 12h5"/>',
  bolt: '<path d="m13 2-9 12h6l-1 8 9-12h-6l1-8Z"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  chart: '<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>',
  shield: '<path d="M12 3 5 6v6c0 4.2 2.8 7 7 9 4.2-2 7-4.8 7-9V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20a6 6 0 0 1 12 0M17 4.5a3.5 3.5 0 0 1 0 7M21 20a6 6 0 0 0-3-5.2"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18M16 14.5h2"/>',
  send: '<path d="m21 3-7 18-3-7-7-3 17-8Z"/><path d="m11 14 4-4"/>',
};

const CAP_GROUPS = [
  ["all", "همه"],
  ["reply", "پاسخ‌دهی"],
  ["automation", "خودکارسازی"],
  ["inbox", "گفتگوها"],
  ["analytics", "تحلیل و گزارش"],
  ["security", "امنیت"],
  ["billing", "فروش و مشتری"],
  ["selfbot", "سلف‌بات"],
];

const CAPABILITIES = [
  {
    cat: "reply",
    icon: "chat",
    title: "پاسخ با هویت خودت",
    desc: "پاسخ‌ها از طریق Telegram Business و با همان حساب و پروفایل شما می‌روند؛ مخاطب ربات جدا نمی‌بیند.",
  },
  {
    cat: "reply",
    icon: "chat",
    title: "قاعدهٔ کلیدواژه با اولویت",
    desc: "برای هر سوال پرتکرار یک قاعده با کلیدواژه‌ها و اولویت بنویس؛ اولین تطبیق پاسخ را می‌فرستد.",
  },
  {
    cat: "reply",
    icon: "chat",
    title: "تطبیق Regex و پنجرهٔ زمانی",
    desc: "قاعده می‌تواند Regex باشد و فقط در یک بازهٔ ساعتی اجرا شود؛ تطبیق مستقیم یا بخشی از کلمه.",
  },
  {
    cat: "reply",
    icon: "clock",
    title: "ساعات کاری هفتگی",
    desc: "برای هر روز هفته ساعت شروع و پایان تعیین کنید؛ داخل ساعت پاسخ تأیید، بیرون از آن پاسخ محترمانه.",
  },
  {
    cat: "reply",
    icon: "clock",
    title: "حالت سکوت",
    desc: "یک سکوت یک‌ساعته تا ۲۴ ساعته بگذارید؛ در این مدت پاسخ خودکار خاموش می‌شود و پیام‌ها ثبت می‌مانند.",
  },
  {
    cat: "reply",
    icon: "clock",
    title: "تأیید دریافت بدون تکرار",
    desc: "پیام تأیید حداکثر یک‌بار در ۱۲ ساعت برای هر مخاطب می‌رود؛ خروج از ساعت هم حداکثر در ۶ ساعت یک‌بار.",
  },
  {
    cat: "reply",
    icon: "send",
    title: "پاسخ دستی از پنل",
    desc: "هر گفتگو را باز کنید و مستقیم جواب بدهید؛ متن ارسالی همان لحظه با هویت شما می‌رود.",
  },
  {
    cat: "reply",
    icon: "chat",
    title: "قالب‌های پاسخ آماده",
    desc: "متن‌های تکراری را یک‌بار به عنوان قالب ذخیره کنید و با یک کلیک در پاسخ دستی بگذارید.",
  },
  {
    cat: "reply",
    icon: "shield",
    title: "بدون حلقه و بدون پاسخ بدون مجوز",
    desc: "به پیام خود صاحب حساب پاسخ خودکار نمی‌شود؛ اگر اتصال Business مجوز can_reply نداشته باشد پیام فقط ثبت می‌شود.",
  },
  {
    cat: "reply",
    icon: "bolt",
    title: "دستورهای تلگرام",
    desc: "/stats، /on، /off، /away، /back و /id از داخل ربات؛ دستورها فقط در چت خصوصی با ربات اجرا می‌شوند.",
  },
  {
    cat: "automation",
    icon: "send",
    title: "ارسال گروهی زمان‌بندی‌شده",
    desc: "پیام گروهی را برای یک زمان مشخص در صف بگذارید؛ ارسال با همان محدودیت‌های موجود انجام می‌شود.",
  },
  {
    cat: "automation",
    icon: "clock",
    title: "پیگیری خودکار",
    desc: "گفتگوهای بی‌پاسخ را با فاصلهٔ ساعتی تعیین‌شده و متن دلخواه خودتان پیگیری می‌کند.",
  },
  {
    cat: "automation",
    icon: "users",
    title: "پاک‌سازی چت‌های غیرفعال",
    desc: "گروه‌هایی که مدتی فعالیت نداشته‌اند را در حالت پیش‌نمایش ببینید یا خودکار خارج شوید.",
  },
  {
    cat: "automation",
    icon: "chat",
    title: "پیام خوش‌آمد گروه",
    desc: "برای هر چت گروهی یک متن خوش‌آمد اختصاصی بگذارید؛ فقط یک‌بار در ورود اجرا می‌شود.",
  },
  {
    cat: "automation",
    icon: "clock",
    title: "زمان‌بندی ارسال سلف‌بات",
    desc: "برای یک گفتگو تاریخ و ساعت انتخاب کنید؛ کار در صف می‌نشیند و فقط در موعدش تحویل موتور می‌شود.",
  },
  {
    cat: "automation",
    icon: "bolt",
    title: "قواعد مستقل هر ربات",
    desc: "هر رباتی که اضافه می‌کنید قواعد، تنظیمات و وبه‌وک خودش را دارد و قواعد ربات دیگر را نمی‌خواند.",
  },
  {
    cat: "automation",
    icon: "shield",
    title: "مسدودسازی مخاطب",
    desc: "هر مخاطب را مسدود کنید؛ از همان لحظه هیچ پاسخ خودکاری برایش ارسال نمی‌شود.",
  },
  {
    cat: "inbox",
    icon: "chat",
    title: "صندوق گفتگوها",
    desc: "همهٔ گفتگوها با نام، آخرین پیام و تعداد خوانده‌نشده در یک لیست مرتب؛ هر کدام را باز کنید.",
  },
  {
    cat: "inbox",
    icon: "chat",
    title: "جستجوی گفتگوها و مخاطبین",
    desc: "با نام یا یوزرنیم جستجو کنید؛ لیست مخاطبین بر اساس آخرین ارتباط مرتب می‌شود.",
  },
  {
    cat: "inbox",
    icon: "chart",
    title: "تاریخچهٔ کامل پیام‌ها",
    desc: "هر پیام با جهت (دریافتی، خودکار، ارسالی)، وضعیت ارسال و زمان در همان گفتگو می‌ماند.",
  },
  {
    cat: "inbox",
    icon: "users",
    title: "برچسب و یادداشت مخاطب",
    desc: "برای هر مخاطب برچسب و یادداشت خصوصی بگذارید؛ فقط در پنل خودتان دیده می‌شود.",
  },
  {
    cat: "inbox",
    icon: "clock",
    title: "وضعیت بی‌پاسخ",
    desc: "تحلیل به شما می‌گوید چند گفتگو آخرین پیامش از مخاطب است و هنوز جواب نگرفته.",
  },
  {
    cat: "analytics",
    icon: "chart",
    title: "تحلیل بازه‌ای کامل",
    desc: "مخاطبین، گفتگوهای فعال، دریافتی، ارسالی، خودکار، بی‌پاسخ و اجرای قواعد در هر بازهٔ زمانی.",
  },
  {
    cat: "analytics",
    icon: "chart",
    title: "نمودار روزانه، هفتگی و ماهانه",
    desc: "سه نمودار جدا روی همان داده‌های D1؛ روزها حتی اگر صفر پیام داشته باشند کامل نشان داده می‌شوند.",
  },
  {
    cat: "analytics",
    icon: "send",
    title: "خروجی CSV و JSON",
    desc: "گفتگوها، تحلیل و سرنخ‌ها را با BOM و UTF-8 بگیرید؛ تاریخچه پس از عوض‌کردن استقرار هم می‌ماند.",
  },
  {
    cat: "analytics",
    icon: "shield",
    title: "رویدادها و گزارش خطا",
    desc: "ورودها، تغییر تنظیمات، عملیات مدیریتی و خطاهای وبه‌وک با IP و زمان در تاریخچهٔ امنیتی ثبت می‌شوند.",
  },
  {
    cat: "reply",
    icon: "bolt",
    title: "چند کلید هوش مصنوعی با تعویض خودکار",
    desc: "کلیدها را از پنل مادر اضافه کنید؛ اگر یکی خطا داد یا سهمیه‌اش تمام شد، پاسخ با کلید بعدی ادامه پیدا می‌کند. کلیدها رمزنگاری‌شده‌اند و هرگز به مرورگر نمی‌آیند.",
  },
  {
    cat: "inbox",
    icon: "users",
    title: "همهٔ کاربران ربات در یک فهرست",
    desc: "کاربران ربات را با جستجو و فیلتر (فعال ۲۴ ساعت، دارای رسید، مسدود) ببینید؛ تعداد پیام، رسید و آخرین فعالیت هر کاربر و باز کردن همان گفتگو با یک کلیک.",
  },
  {
    cat: "analytics",
    icon: "chart",
    title: "آمار بازدید سایت و سرنخ‌ها",
    desc: "بازدید روزانه، مسیر پرطرفدار و منبع ورودی سایت + فرم تماس که مستقیم در پنل سرنخ می‌سازد.",
  },
  {
    cat: "analytics",
    icon: "bolt",
    title: "وضعیت زندهٔ سرویس",
    desc: "وضعیت توکن، وبه‌وک، اتصال Business، اجازهٔ پاسخ و آخرین بررسی خودکار در یک نگاه.",
  },
  {
    cat: "security",
    icon: "shield",
    title: "مسیر مخفی پنل",
    desc: "پنل روی /p/<PANEL_SECRET> است؛ /admin.html، /admin و /panel با ۴۰۴ بسته‌اند.",
  },
  {
    cat: "security",
    icon: "shield",
    title: "نشست امن ۱۲ ساعته",
    desc: "کوکی HttpOnly، SameSite=Strict و امضای HMAC؛ خروج از پنل همهٔ نشست‌های قبلی را باطل می‌کند.",
  },
  {
    cat: "security",
    icon: "shield",
    title: "محدودیت ورود و CSRF",
    desc: "حداکثر ۸ تلاش ورود در ۱۵ دقیقه برای هر IP و بررسی Origin روی همهٔ درخواست‌های تغییردهنده.",
  },
  {
    cat: "security",
    icon: "shield",
    title: "وبه‌وک با کلید امن",
    desc: "هر آپدیت تلگرام فقط با هدر X-Telegram-Bot-Api-Secret-Token همان ربات پذیرفته می‌شود.",
  },
  {
    cat: "security",
    icon: "shield",
    title: "رمزنگاری توکن در D1",
    desc: "توکن ربات‌های اضافه با AES-GCM ذخیره می‌شود و کلید آن از رمز پنل جداست؛ هیچ رمزی به مرورگر نمی‌رود.",
  },
  {
    cat: "billing",
    icon: "users",
    title: "پنل مشتری جدا",
    desc: "هر مشتری با رمز خودش فقط ربات‌ها و گفتگوهای خودش را می‌بیند؛ غیرفعال‌کردن فوری نشستش را باطل می‌کند.",
  },
  {
    cat: "billing",
    icon: "wallet",
    title: "پلن و تمدید اشتراک",
    desc: "پلن‌ها، سقف پیام، تاریخ انقضا و تمدید از پنل مادر؛ هشدار نزدیک‌شدن به پایان اشتراک.",
  },
  {
    cat: "billing",
    icon: "wallet",
    title: "فاکتور، تأیید و رد رسید",
    desc: "رسید خریدار همراه مشخصاتش به گفتگوی مدیر می‌رود و با دو دکمه تأیید یا رد می‌شود؛ هر دو روند در پنل هم هست.",
  },
  {
    cat: "billing",
    icon: "wallet",
    title: "کد هدیه، کوین و تخفیف",
    desc: "کد هدیه، موجودی کوین و کد تخفیف با سقف استفاده؛ همه از همان پنل مدیریت می‌شوند.",
  },
  {
    cat: "billing",
    icon: "users",
    title: "معرفی دوستان",
    desc: "کد معرف هر مشتری و پاداش ثبت‌شده؛ ثبت‌نام از سایت با همان معرف وصل می‌شود.",
  },
  {
    cat: "selfbot",
    icon: "bolt",
    title: "موتور Telethon روی کامپیوتر خودت",
    desc: "نشست MTProto روی دستگاه خودتان اجرا می‌شود؛ Worker پایدار برایش نیست و این محدودیت عمدی است.",
  },
  {
    cat: "selfbot",
    icon: "clock",
    title: "صف کار و ضربان موتور",
    desc: "پنل کار را در صف می‌گذارد و موتور با ENGINE_TOKEN از همان صف برمی‌دارد؛ گزارش نتیجه برمی‌گردد.",
  },
  {
    cat: "selfbot",
    icon: "clock",
    title: "ارسال زمان‌بندی‌شده",
    desc: "تاریخ و ساعت برای هر کار؛ حداقل یک دقیقه بعد و حداکثر یک سال؛ کار نرسیده تحویل داده نمی‌شود.",
  },
  {
    cat: "selfbot",
    icon: "shield",
    title: "نشست رمزنگاری‌شده بیرون از مخزن",
    desc: "نشست تلگرام رمزنگاری‌شده در پوشهٔ دادهٔ خودتان ذخیره می‌شود؛ هیچ‌وقت در git نیست و FloodWait فقط صبر می‌شود.",
  },
];

const capState = { group: "all", query: "" };
const capIcon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${CAP_ICONS[name] || CAP_ICONS.chat}</svg>`;
const capGroupLabel = (id) => (CAP_GROUPS.find(([key]) => key === id) || ["", id])[1];

function renderCapabilities() {
  const grid = $("#featureGrid");
  if (!grid) return;
  const query = capState.query.trim().toLowerCase();
  const items = CAPABILITIES.filter((item) => {
    if (capState.group !== "all" && item.cat !== capState.group) return false;
    if (!query) return true;
    return `${item.title} ${item.desc} ${capGroupLabel(item.cat)}`.toLowerCase().includes(query);
  });

  grid.innerHTML = items.length
    ? items
        .map(
          (item) => `<article class="feature-card glass-card" data-cat="${item.cat}">
            <span class="feature-cat">${capGroupLabel(item.cat)}</span>
            <span class="feature-icon" aria-hidden="true">${capIcon(item.icon)}</span>
            <h3>${item.title}</h3>
            <p>${item.desc}</p>
          </article>`
        )
        .join("")
    : `<div class="cap-empty">
        <strong>قابلیتی با این جستجو پیدا نشد</strong>
        <span>جستجو را کوتاه‌تر کنید یا دستهٔ «همه» را انتخاب کنید.</span>
        <button class="btn btn-soft btn-sm" type="button" data-cap-reset>نمایش همهٔ قابلیت‌ها</button>
      </div>`;

  const meta = $("#capMeta");
  if (meta) {
    meta.textContent = `${items.length.toLocaleString("fa-IR")} از ${CAPABILITIES.length.toLocaleString("fa-IR")} قابلیت · دستهٔ ${capGroupLabel(capState.group)}`;
  }
  grid.querySelectorAll(".feature-card").forEach((card, index) => {
    card.classList.add("reveal", "is-visible");
    card.style.animationDelay = `${Math.min(index * 30, 300)}ms`;
    attachTilt(card);
  });
  grid.querySelector("[data-cap-reset]")?.addEventListener("click", () => {
    capState.group = "all";
    capState.query = "";
    const search = $("#capSearch");
    if (search) search.value = "";
    renderCapTabs();
    renderCapabilities();
  });
}

function renderCapTabs() {
  const tabs = $("#capTabs");
  if (!tabs) return;
  tabs.innerHTML = CAP_GROUPS.map(([id, label]) => {
    const count = id === "all" ? CAPABILITIES.length : CAPABILITIES.filter((item) => item.cat === id).length;
    return `<button class="cap-tab ${capState.group === id ? "is-active" : ""}" type="button" role="tab" aria-selected="${capState.group === id}" data-cap="${id}">${label}<span>${count.toLocaleString("fa-IR")}</span></button>`;
  }).join("");
  tabs.querySelectorAll("[data-cap]").forEach((button) =>
    button.addEventListener("click", () => {
      capState.group = button.dataset.cap;
      renderCapTabs();
      renderCapabilities();
    })
  );
}

function renderCapSummary() {
  const summary = $("#capSummary");
  if (!summary) return;
  summary.innerHTML = CAP_GROUPS.filter(([id]) => id !== "all")
    .map(([id, label]) => {
      const count = CAPABILITIES.filter((item) => item.cat === id).length;
      return `<button class="cap-chip" type="button" data-cap="${id}"><strong>${count.toLocaleString("fa-IR")}</strong>${label}</button>`;
    })
    .join("");
  summary.querySelectorAll("[data-cap]").forEach((button) =>
    button.addEventListener("click", () => {
      capState.group = button.dataset.cap;
      renderCapTabs();
      renderCapabilities();
      $("#features")?.scrollIntoView({ behavior: "smooth", block: "start" });
    })
  );
}

function renderCapStrip() {
  const track = $("#capTrack");
  if (!track) return;
  const words = [
    "پاسخ با هویت خودت",
    "قواعد کلیدواژه",
    "Regex",
    "ساعات کاری",
    "حالت سکوت",
    "تأیید دریافت",
    "پاسخ دستی",
    "قالب پاسخ",
    "ارسال زمان‌بندی‌شده",
    "پیگیری خودکار",
    "پاک‌سازی چت",
    "صندوق گفتگو",
    "برچسب مخاطب",
    "تحلیل بازه‌ای",
    "CSV و JSON",
    "رویدادهای امنیتی",
    "سرنخ سایت",
    "پنل مشتری",
    "فاکتور و تمدید",
    "معرفی دوستان",
    "سلف‌بات Telethon",
    "وضعیت زندهٔ سرویس",
  ];
  const row = words.map((word) => `<span>${word}</span><i aria-hidden="true">◆</i>`).join("");
  track.innerHTML = row + row;
}

renderCapSummary();
renderCapTabs();
renderCapabilities();
renderCapStrip();

$("#capSearch")?.addEventListener("input", (event) => {
  capState.query = event.target.value;
  renderCapabilities();
});

/* ---------- scroll reveal (3D) ---------- */
const revealSelector =
  ".section-head, .reason, .feature-card, .timeline li, .panel-lock, .step, .checklist, .cta, .faq-item, .login-copy, .login-box, .hero-copy, .hero-visual, .panel-copy, .day-copy, .contact-copy, .faq-intro, .footer-brand, .footer-col, .cap-summary, .cap-toolbar, .reasons, .steps";
const revealTargets = $$(revealSelector);
const revealSet = new Set(revealTargets);

// Assign varied 3D entrance variants + per-group stagger.
const variantPool = ["", "reveal-left", "reveal-right", "reveal-scale", "reveal-rotate"];
revealTargets.forEach((element, index) => {
  element.classList.add("reveal");
  const variant = variantPool[index % variantPool.length];
  if (variant) element.classList.add(variant);
  const siblings = element.parentElement
    ? [...element.parentElement.children].filter((c) => revealSet.has(c))
    : [];
  element.style.setProperty("--reveal-delay", `${siblings.indexOf(element) * 90}ms`);
});

if ("IntersectionObserver" in window && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          // Animate in once, then stay visible.
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.14, rootMargin: "0px 0px -60px 0px" }
  );
  revealTargets.forEach((element) => observer.observe(element));
  // Ensure above-the-fold content is visible immediately (IO callback is async).
  requestAnimationFrame(() => {
    revealTargets.forEach((element) => {
      const rect = element.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.9 && rect.bottom > 0) {
        element.classList.add("is-visible");
        observer.unobserve(element);
      }
    });
  });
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

function applySiteConfig(site, options = {}) {
  const trackVisitNow = options.trackVisit !== false;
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
    // Preserve hero title formatting (highlight span) when a custom title is set
    if (selector === "#siteHeroTitle") {
      const escaped = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      // Wrap the word "منشی" in a highlight span if present
      const highlighted = escaped.replace(/(منشی)/, '<span class="hl">$1</span>');
      node.innerHTML = highlighted.replace(/\n/g, "<br />");
      return;
    }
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
  renderSlider(site.slides);
  renderContactLinks(site.contact);
  bindLeadForm();
  if (trackVisitNow && site.analytics !== false) trackVisit();
}


/* ---------- owner-managed homepage slider ---------- */
const SLIDER_ICONS = {
  announce:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11v2a1 1 0 0 0 1 1h2l4 4V6L6 10H4a1 1 0 0 0-1 1Z" /><path d="M14 8a5 5 0 0 1 0 8" /><path d="M17.5 5a9 9 0 0 1 0 14" /></svg>',
  discount:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9V5a2 2 0 0 1 2-2h4l11 11a2 2 0 0 1 0 3l-3 3a2 2 0 0 1-3 0L3 9Z" /><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" /><path d="m10 15 5-5" /></svg>',
  ad:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.4 5.4L20 9.2l-4.2 3.9 1.2 5.7L12 16l-5 2.8 1.2-5.7L4 9.2l5.6-.8L12 3Z" /></svg>',
  intro:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4V5Z" /><path d="M8 9h8M8 12.5h5" /></svg>',
};

function renderSlider(slides) {
  const root = $("#siteSlider");
  if (!root) return;
  const list = Array.isArray(slides) ? slides.filter((slide) => slide && slide.title) : [];
  const sig = JSON.stringify(list.map((slide) => [slide.id, slide.kind, slide.tone, slide.badge, slide.title, slide.text, slide.ctaLabel, slide.ctaLink, slide.code, slide.active]));
  if (sig === root.dataset.slidesSig) return;
  root.dataset.slidesSig = sig;
  if (!list.length) {
    root.innerHTML = "";
    return;
  }
  const fa = new Intl.NumberFormat("fa-IR");
  const escHtml = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const slidesHtml = list
    .map((slide, index) => {
      const kind = SLIDER_ICONS[slide.kind] ? slide.kind : "announce";
      const tone = ["mint", "violet", "amber", "rose", "sky"].includes(slide.tone) ? slide.tone : "mint";
      const code = String(slide.code || "").trim();
      const ctaLabel = String(slide.ctaLabel || "").trim();
      const ctaLink = String(slide.ctaLink || "").trim();
      let ctaHtml = "";
      if (ctaLabel) {
        if (ctaLink) {
          const external = /^https?:\/\//i.test(ctaLink);
          ctaHtml = `<a class="btn slider-cta" href="${escHtml(ctaLink)}"${external ? ' target="_blank" rel="noopener"' : ""}>${escHtml(ctaLabel)}</a>`;
        } else {
          ctaHtml = `<a class="btn slider-cta js-bot-link" href="#start">${escHtml(ctaLabel)}</a>`;
        }
      }
      const codeHtml =
        code && kind === "discount"
          ? `<div class="slider-code"><span class="slider-code-label">کد تخفیف</span><bdi dir="ltr" class="slider-code-value">${escHtml(
              code
            )}</bdi><button class="slider-copy-btn" type="button" data-slider-copy="${escHtml(code)}">کپی کد</button></div>`
          : "";
      return `<article class="slider-slide" data-kind="${kind}" data-tone="${tone}" role="group" aria-roledescription="اسلاید" aria-label="${fa.format(
        index + 1
      )} از ${fa.format(list.length)}">
        <div class="slider-copy">
          ${slide.badge ? `<span class="slider-badge">${escHtml(slide.badge)}</span>` : ""}
          <h2 class="slider-title">${escHtml(slide.title)}</h2>
          ${slide.text ? `<p class="slider-text">${escHtml(slide.text)}</p>` : ""}
          ${codeHtml}
          ${ctaHtml ? `<div class="slider-actions">${ctaHtml}</div>` : ""}
        </div>
        <div class="slider-art" aria-hidden="true">
          <i class="slider-orb slider-orb-a"></i>
          <i class="slider-orb slider-orb-b"></i>
          <span class="slider-medallion">${SLIDER_ICONS[kind]}</span>
        </div>
      </article>`;
    })
    .join("");
  const dotsHtml = list
    .map(
      (slide, index) =>
        `<button class="slider-dot" type="button" data-slider-dot="${index}" aria-label="رفتن به اسلاید ${fa.format(index + 1)}" title="${escHtml(slide.title)}"></button>`
    )
    .join("");
  root.innerHTML = `<div class="slider-viewport">${slidesHtml}</div>
    ${
      list.length > 1
        ? `<div class="slider-controls">
            <button class="slider-arrow" type="button" data-slider-prev aria-label="اسلاید قبلی">›</button>
            <div class="slider-dots" role="group" aria-label="انتخاب اسلاید">${dotsHtml}</div>
            <button class="slider-arrow" type="button" data-slider-next aria-label="اسلاید بعدی">‹</button>
          </div>
          <div class="slider-progress" aria-hidden="true"><span></span></div>`
        : ""
    }`;

  const items = [...root.querySelectorAll(".slider-slide")];
  const dots = [...root.querySelectorAll("[data-slider-dot]")];
  const bar = root.querySelector(".slider-progress span");
  const INTERVAL = 6500;
  let index = 0;
  let timer = 0;
  let paused = false;

  const restartBar = () => {
    if (!bar) return;
    bar.style.animation = "none";
    void bar.offsetWidth;
    bar.style.animation = "";
  };
  const schedule = () => {
    clearTimeout(timer);
    if (paused || reduceMotion || list.length < 2 || document.hidden) return;
    timer = setTimeout(() => show((index + 1) % list.length), INTERVAL);
  };
  function show(next) {
    index = (next + list.length) % list.length;
    items.forEach((item, i) => {
      const on = i === index;
      item.classList.toggle("is-active", on);
      item.setAttribute("aria-hidden", on ? "false" : "true");
      if (on) item.removeAttribute("inert");
      else item.setAttribute("inert", "");
    });
    dots.forEach((dot, i) => {
      dot.classList.toggle("is-active", i === index);
      dot.setAttribute("aria-current", i === index ? "true" : "false");
    });
    // Pause glides to the selected slide instead of jumping on a click.
    if (bar) {
      bar.style.animationDuration = `${INTERVAL}ms`;
      restartBar();
    }
    schedule();
  }
  const pause = () => {
    paused = true;
    clearTimeout(timer);
    if (bar) bar.style.animationPlayState = "paused";
  };
  const resume = () => {
    paused = false;
    if (bar) bar.style.animationPlayState = "running";
    schedule();
  };

  root.addEventListener("click", (event) => {
    const dot = event.target.closest("[data-slider-dot]");
    if (dot) return show(Number(dot.dataset.sliderDot) || 0);
    if (event.target.closest("[data-slider-prev]")) return show(index - 1);
    if (event.target.closest("[data-slider-next]")) return show(index + 1);
    const copy = event.target.closest("[data-slider-copy]");
    if (copy) {
      const code = copy.dataset.sliderCopy || "";
      const done = () => {
        const original = copy.dataset.label || copy.textContent;
        copy.dataset.label = original;
        copy.textContent = "کپی شد ✓";
        copy.classList.add("is-copied");
        setTimeout(() => {
          copy.textContent = original;
          copy.classList.remove("is-copied");
        }, 1600);
      };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(code).then(done).catch(() => {});
      return;
    }
    const giftLink = event.target.closest("[data-slider-code-gift]");
    if (giftLink) {
      const field = $("#giftCodeField");
      if (field) field.value = giftLink.dataset.sliderCodeGift || "";
    }
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      show(index + 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      show(index - 1);
    }
  });
  root.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "touch") pause();
  });
  root.addEventListener("pointerleave", () => {
    if (!paused) return;
    resume();
  });
  root.addEventListener("focusin", pause);
  root.addEventListener("focusout", (event) => {
    if (!root.contains(event.relatedTarget)) resume();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else schedule();
  });
  // Touch swipe: drag left for the next slide, right for the previous one.
  let startX = null;
  root.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse") return;
    startX = event.clientX;
  });
  root.addEventListener("pointerup", (event) => {
    if (startX === null) return;
    const dx = event.clientX - startX;
    startX = null;
    if (Math.abs(dx) < 42) return;
    show(dx < 0 ? index + 1 : index - 1);
  });
  root.addEventListener("pointercancel", () => {
    startX = null;
  });

  show(0);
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

function bindGiftForm() {
  const form = $("#giftForm");
  if (!form) return;
  const field = $("#giftCodeField");
  const message = $("#giftFormMsg");
  const button = $("#giftSubmitBtn");
  const link = $("#giftRedeemLink");
  const say = (state, text) => {
    if (!message) return;
    message.dataset.state = state;
    message.textContent = text;
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = field.value.trim().toUpperCase();
    if (code.length < 3) return say("error", "کد هدیه را کامل وارد کنید.");
    button.disabled = true;
    if (link) link.classList.add("hidden");
    say("", "در حال بررسی کد…");
    try {
      const response = await fetch("/api/public/gift", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        say("error", data.message || "این کد قابل استفاده نیست.");
        return;
      }
      const gift = [
        data.days ? `${data.days} روز اشتراک ${data.planTitle || ""}`.trim() : "",
        data.amount ? `${data.amount} F-coin` : "",
      ]
        .filter(Boolean)
        .join(" + ");
      say("ok", `کد معتبر است: ${gift}. برای فعال‌سازی، ربات را باز کن.`);
      if (link && data.botUrl) {
        link.href = data.botUrl;
        link.classList.remove("hidden");
      }
    } catch {
      say("error", "ارتباط با سرور برقرار نشد.");
    } finally {
      button.disabled = false;
    }
  });
}

bindLeadForm();
bindGiftForm();

/* ---------- clay widgets ---------- */
initSquish();
document.addEventListener("squish:refresh", () => {
  refreshLiveConfig();
});
