/**
 * Admin panel save regression tests (site, payment/billing, bot profile and
 * main-bot users).
 *
 * Each test writes through the same route the panel uses, reads the value back
 * from the API and from D1, and checks that a rejected value never lands in the
 * database while the previously saved values stay intact. These cover the save
 * paths that are not exercised by the other suites, so a moved brace or a
 * changed validation rule fails here instead of silently in the panel.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "save-regression-password";
const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "savepanel",
    SESSION_SECRET: "save-session",
    TELEGRAM_BOT_TOKEN: "",
  },
});

let cookie = "";
let failures = 0;

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function json(path, { method = "GET", body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await worker.fetch(
    new Request(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env
  );
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  return { response, data };
}

async function settingValue(key) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? String(row.value) : "";
}

console.log("منشی — تست ذخیرهٔ مسیرهای پنل ادمین\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: adminPassword },
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر برقرار است", result.response.status === 200 && Boolean(cookie));

/* ------------------------------------------------------------------ */
/* site settings                                                       */
/* ------------------------------------------------------------------ */

result = await json("/api/admin/site");
check("تنظیمات سایت خوانده می‌شود", result.response.status === 200 && Boolean(result.data.site), JSON.stringify(result.data).slice(0, 160));

const sitePayload = {
  site_title: "منشی | تست ذخیره",
  site_description: "توضیح تستی سایت برای بررسی ذخیره‌سازی",
  site_brand: "برند تست",
  site_hero_eyebrow: "برای تست",
  site_hero_title: "عنوان هیرو تست",
  site_hero_lead: "متن معرفی تست",
  site_cta_label: "شروع تست",
  site_keywords: "منشی، تست",
  site_og_image: "https://example.test/og.png",
  site_contact_email: "test@example.com",
  site_contact_phone: "09120000000",
  site_accent: "#1A2B3C",
  site_announcement: "اطلاعیهٔ تست",
  site_announcement_link: "/pricing",
  site_announcement_enabled: "1",
  site_maintenance: "0",
  site_maintenance_text: "در حال به‌روزرسانی",
  site_analytics: "1",
};
result = await json("/api/admin/site", { method: "PUT", body: sitePayload });
check("تنظیمات سایت ذخیره می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data).slice(0, 200));

result = await json("/api/admin/site");
const savedSite = result.data.site || {};
check(
  "همهٔ فیلدهای سایت بعد از ذخیره برمی‌گردند",
  savedSite.site_title === sitePayload.site_title &&
    savedSite.site_description === sitePayload.site_description &&
    savedSite.site_brand === sitePayload.site_brand &&
    savedSite.site_hero_title === sitePayload.site_hero_title &&
    savedSite.site_cta_label === sitePayload.site_cta_label &&
    savedSite.site_contact_email === sitePayload.site_contact_email &&
    savedSite.site_contact_phone === sitePayload.site_contact_phone,
  JSON.stringify(savedSite).slice(0, 300)
);
check("رنگ سایت ذخیره و یکسان‌سازی می‌شود", savedSite.site_accent === "#1a2b3c", savedSite.site_accent);
check(
  "لینک و سوییچ‌های سایت ذخیره می‌شوند",
  savedSite.site_og_image === sitePayload.site_og_image &&
    savedSite.site_announcement_link === "/pricing" &&
    savedSite.site_announcement_enabled === "1" &&
    savedSite.site_analytics === "1",
  JSON.stringify({
    og: savedSite.site_og_image,
    link: savedSite.site_announcement_link,
    ann: savedSite.site_announcement_enabled,
    analytics: savedSite.site_analytics,
  })
);
check("تنظیمات سایت در D1 نشسته‌اند", (await settingValue("site_title")) === sitePayload.site_title);

result = await json("/api/admin/site", { method: "PUT", body: { site_title: "فقط عنوان" } });
check("ذخیرهٔ یک فیلد سایت موفق است", result.response.status === 200, JSON.stringify(result.data).slice(0, 160));
result = await json("/api/admin/site");
check(
  "ذخیرهٔ یک فیلد بقیهٔ تنظیمات سایت را پاک نمی‌کند",
  result.data.site?.site_title === "فقط عنوان" &&
    result.data.site?.site_brand === sitePayload.site_brand &&
    result.data.site?.site_accent === "#1a2b3c",
  JSON.stringify(result.data.site).slice(0, 300)
);

result = await json("/api/admin/site", { method: "PUT", body: { site_accent: "سبز" } });
check("رنگ نامعتبر سایت رد می‌شود", result.response.status === 400, JSON.stringify(result.data));
check("رنگ نامعتبر در D1 ذخیره نمی‌شود", (await settingValue("site_accent")) === "#1a2b3c");

result = await json("/api/admin/site", { method: "PUT", body: { site_og_image: "javascript:alert(1)" } });
check("لینک نامعتبر سایت رد می‌شود", result.response.status === 400, JSON.stringify(result.data));

result = await json("/api/admin/site", { method: "PUT", body: { site_contact_email: "بدون‌ایمیل" } });
check("ایمیل نامعتبر سایت رد می‌شود", result.response.status === 400, JSON.stringify(result.data));
check("ایمیل قبلی سایت حفظ می‌شود", (await settingValue("site_contact_email")) === sitePayload.site_contact_email);

result = await json("/api/admin/site", { method: "PUT", body: { unknown_key: "x" } });
check("درخواست بدون فیلد شناخته‌شدهٔ سایت رد می‌شود", result.response.status === 400);

const page = await worker.fetch(new Request(`${base}/`), env);
const html = await page.text();
check("صفحهٔ اصلی عنوان ذخیره‌شده را نشان می‌دهد", page.status === 200 && html.includes("فقط عنوان"));

/* ------------------------------------------------------------------ */
/* payment / billing settings                                          */
/* ------------------------------------------------------------------ */

result = await json("/api/admin/billing", { method: "PUT", body: { card: "6037-1111-2222-3333", holder: "سارا تست", support: "@savetest", note: "کارت‌به‌کارت تست", trialDays: 7 } });
check("تنظیمات پرداخت ذخیره می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data).slice(0, 200));
check(
  "اطلاعات پرداخت بعد از ذخیره برمی‌گردد",
  result.data.card === "6037-1111-2222-3333" &&
    result.data.holder === "سارا تست" &&
    result.data.support === "@savetest" &&
    result.data.note === "کارت‌به‌کارت تست" &&
    result.data.trialDays === 30,
  JSON.stringify(result.data).slice(0, 300)
);
check("درگاه بدون کلید مرچنت فعال نشان داده نمی‌شود", result.data.gatewayReady === false);

result = await json("/api/admin/billing");
check(
  "خواندن تنظیمات پرداخت همان مقادیر را می‌دهد و بخش رایگان یک ماه می‌ماند",
  result.data.card === "6037-1111-2222-3333" && result.data.trialDays === 30,
  String(result.data.trialDays)
);

result = await json("/api/admin/billing", { method: "PUT", body: { note: "فقط توضیح" } });
check("ذخیرهٔ یک فیلد پرداخت موفق است", result.response.status === 200 && result.data.note === "فقط توضیح");
check("ذخیرهٔ یک فیلد پرداخت بقیه را پاک نمی‌کند", result.data.card === "6037-1111-2222-3333" && result.data.holder === "سارا تست");

result = await json("/api/admin/billing", { method: "PUT", body: { trialDays: 90 } });
check("روزهای رایگان همیشه ۳۰ می‌ماند", result.response.status === 200 && result.data.trialDays === 30, String(result.data.trialDays));
check("روزهای رایگان در D1 هم ۳۰ است", (await settingValue("trial_days")) === "30");

result = await json("/api/admin/billing", { method: "PUT", body: { card: "x".repeat(200) } });
check("شمارهٔ کارت طولانی بریده و ذخیره می‌شود", result.response.status === 200 && String(result.data.card).length === 60, String(result.data.card).length);

/* ------------------------------------------------------------------ */
/* bot profile                                                         */
/* ------------------------------------------------------------------ */

await json("/api/admin/settings", { method: "PUT", body: { settings: { admin_chat_id: "123456789" } } });

result = await json("/api/admin/bot/profile", {
  method: "POST",
  body: {
    profile: {
      bot_name: "منشی تست",
      bot_about: "دستیار تست",
      bot_description: "توضیح پروفایل تست",
      bot_commands: [
        { command: "start", description: "شروع" },
        { command: "help", description: "راهنما" },
      ],
    },
  },
});
check("پروفایل ربات ذخیره می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data).slice(0, 200));
check("پروفایل بدون توکن در حالت آزمایشی گزارش می‌شود", result.data.simulated === true);

result = await json("/api/admin/settings");
check(
  "نام، درباره و توضیح ربات بعد از ذخیره برمی‌گردند",
  result.data.settings?.bot_name === "منشی تست" &&
    result.data.settings?.bot_about === "دستیار تست" &&
    result.data.settings?.bot_description === "توضیح پروفایل تست",
  JSON.stringify(result.data.settings).slice(0, 300)
);
let commands = [];
try {
  commands = JSON.parse(result.data.settings?.bot_commands || "[]");
} catch {
  commands = [];
}
check(
  "دستورهای ربات ذخیره می‌شوند",
  commands.length === 2 && commands[0].command === "start" && commands[1].description === "راهنما",
  JSON.stringify(commands)
);
check("ذخیرهٔ پروفایل شناسهٔ مدیر را پاک نمی‌کند", result.data.settings?.admin_chat_id === "123456789");

result = await json("/api/admin/bot/profile", { method: "POST", body: { profile: {} } });
check("پروفایل خالی رد می‌شود", result.response.status === 400, JSON.stringify(result.data));

result = await json("/api/admin/bot/profile", {
  method: "POST",
  body: { profile: { bot_name: "اسم تازه", main_bot_token: "999:should-not-save" } },
});
check("پروفایل فقط فیلدهای پروفایل را می‌نویسد", result.response.status === 200, JSON.stringify(result.data).slice(0, 160));
result = await json("/api/admin/settings");
check(
  "فیلد غیرپروفایل از مسیر پروفایل ذخیره نمی‌شود",
  result.data.settings?.bot_name === "اسم تازه" && (await settingValue("main_bot_token")) === "",
  await settingValue("main_bot_token")
);

/* ------------------------------------------------------------------ */
/* main bot users                                                      */
/* ------------------------------------------------------------------ */

result = await json("/api/admin/main-bot-users", {
  method: "POST",
  body: { chat_id: "900100", name: "کاربر تست", username: "saveuser" },
});
check("کاربر ربات اصلی اضافه می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data));

result = await json("/api/admin/main-bot-users");
check(
  "کاربر اضافه‌شده در فهرست دیده می‌شود",
  (result.data.users || []).some((user) => String(user.chat_id) === "900100" && user.name === "کاربر تست"),
  JSON.stringify(result.data).slice(0, 200)
);

const userHours = [
  { d: 0, on: true, from: "08:00", to: "16:00" },
  { d: 1, on: false, from: "09:00", to: "17:00" },
  { d: 2, on: true, from: "09:00", to: "17:00" },
  { d: 3, on: true, from: "09:00", to: "17:00" },
  { d: 4, on: true, from: "09:00", to: "17:00" },
  { d: 5, on: false, from: "09:00", to: "17:00" },
  { d: 6, on: true, from: "10:00", to: "14:00" },
];
result = await json("/api/admin/main-bot-users/900100/settings", {
  method: "POST",
  body: {
    secretary_enabled: "0",
    away_message: "الان نیستم",
    ack_message: "پیامت رسید",
    timezone: "Asia/Tehran",
    work_hours: userHours,
  },
});
check("تنظیمات کاربر ربات اصلی ذخیره می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data));

const savedUser = await env.DB.prepare("SELECT settings_json FROM main_bot_users WHERE chat_id = ?")
  .bind("900100")
  .first();
let overrides = {};
try {
  overrides = JSON.parse(savedUser?.settings_json || "{}");
} catch {
  overrides = {};
}
check(
  "تنظیمات کاربر در D1 ذخیره می‌شود",
  overrides.secretary_enabled === "0" &&
    overrides.away_message === "الان نیستم" &&
    overrides.ack_message === "پیامت رسید" &&
    overrides.timezone === "Asia/Tehran",
  JSON.stringify(overrides).slice(0, 300)
);
let savedHours = [];
try {
  savedHours = JSON.parse(overrides.work_hours || "[]");
} catch {
  savedHours = [];
}
check(
  "ساعات کاری کاربر ربات اصلی روز‌محور ذخیره می‌شود",
  savedHours.length === 7 &&
    savedHours[0]?.on === true &&
    savedHours[0]?.from === "08:00" &&
    savedHours[6]?.on === true &&
    savedHours[6]?.from === "10:00" &&
    savedHours[1]?.on === false,
  JSON.stringify(savedHours)
);

result = await json("/api/admin/main-bot-users/900100/settings", {
  method: "POST",
  body: { work_hours: [{ d: 0, on: true, from: "07:00", to: "10:00" }] },
});
check("ساعات کاری ناقص رد می‌شود", result.response.status === 400, JSON.stringify(result.data));
check(
  "ساعات کاری ردشده مقدار قبلی را خراب نمی‌کند",
  JSON.parse(
    (
      await env.DB.prepare("SELECT settings_json FROM main_bot_users WHERE chat_id = ?")
        .bind("900100")
        .first()
    )?.settings_json || "{}"
  ).work_hours === overrides.work_hours
);

/* Group chats arrive with a negative chat_id; the settings route used to
   accept only digits, so every save for a group user answered 404. */
result = await json("/api/admin/main-bot-users", {
  method: "POST",
  body: { chat_id: "-100200300", name: "گروه تست", username: "" },
});
check("کاربر گروهی با شناسهٔ منفی اضافه می‌شود", result.response.status === 200, JSON.stringify(result.data));
result = await json("/api/admin/main-bot-users/-100200300/settings", {
  method: "POST",
  body: { away_message: "گروه نیستم" },
});
check("تنظیمات کاربر گروهی با شناسهٔ منفی ذخیره می‌شود", result.response.status === 200 && result.data.ok === true, JSON.stringify(result.data));
const groupRow = await env.DB.prepare("SELECT settings_json FROM main_bot_users WHERE chat_id = ?")
  .bind("-100200300")
  .first();
check(
  "تنظیمات کاربر گروهی در D1 ذخیره شده است",
  JSON.parse(groupRow?.settings_json || "{}").away_message === "گروه نیستم",
  String(groupRow?.settings_json)
);

result = await json("/api/admin/main-bot-users/999999/settings", {
  method: "POST",
  body: { away_message: "بی‌صاحب" },
});
check("تنظیمات کاربر ناموجود ۴۰۴ است", result.response.status === 404, JSON.stringify(result.data));

result = await json("/api/admin/main-bot-users/900100/settings", { method: "POST", body: { reset: true } });
check("بازنشانی تنظیمات کاربر موفق است", result.response.status === 200);
const resetRow = await env.DB.prepare("SELECT settings_json FROM main_bot_users WHERE chat_id = ?")
  .bind("900100")
  .first();
check("بازنشانی تنظیمات کاربر را خالی می‌کند", resetRow?.settings_json === "{}", String(resetRow?.settings_json));

result = await json("/api/admin/main-bot-users/900100", { method: "DELETE" });
const removedUser = await env.DB.prepare("SELECT COUNT(*) AS c FROM main_bot_users WHERE chat_id = ?")
  .bind("900100")
  .first();
check("حذف کاربر ربات اصلی از فهرست و D1 انجام می‌شود", result.response.status === 200 && Number(removedUser.c) === 0);

db.close();
if (failures) {
  console.error(`\n${failures} تست ناموفق`);
  process.exit(1);
}
console.log("\nهمهٔ تست‌های ذخیرهٔ پنل ادمین موفق");
