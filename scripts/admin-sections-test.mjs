/**
 * Admin panel sections test.
 *
 * It walks the menu of the admin panel the same way a user does: every menu
 * entry must have a page, the markup must not hide a broken entry, and the
 * endpoints that the page loads must answer 200 for an admin session.
 */
import { readFileSync } from "node:fs";
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const base = "http://localhost";
const adminPassword = "sections-admin-password";
const html = readFileSync(new URL("../admin.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../src/admin.js", import.meta.url), "utf8");

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

console.log("منشی — admin panel sections test\n");

/* ------------------------------------------------------------------ */
/* markup                                                             */
/* ------------------------------------------------------------------ */

const views = [...html.matchAll(/data-view="([^"]+)"/g)].map((match) => match[1]);
const pages = new Set([...html.matchAll(/data-page="([^"]+)"/g)].map((match) => match[1]));
const seen = new Map();
for (const view of views) seen.set(view, (seen.get(view) || 0) + 1);

const duplicates = [...seen.entries()].filter(([, count]) => count > 1).map(([view]) => view);
const orphans = [...seen.keys()].filter((view) => !pages.has(view));
check("هیچ دکمهٔ منو دو بار تعریف نشده است", duplicates.length === 0, duplicates.join(", "));
check("هر دکمهٔ منو صفحهٔ خودش را دارد", orphans.length === 0, orphans.join(", "));
check(
  "هیچ دکمه‌ای داخل دکمهٔ دیگر نیست",
  !/<button[^>]*>\s*<button/i.test(html),
  "یک <button> خالی در منو ساخته می‌شود"
);

/* The customer panel copies the same sidebar markup rules. */
const customerHtml = readFileSync(new URL("../customer.html", import.meta.url), "utf8");
const customerViews = [...customerHtml.matchAll(/class="nav-item[^"]*" data-view="([^"]+)"/g)].map((match) => match[1]);
const customerPages = new Set([...customerHtml.matchAll(/data-page="([^"]+)"/g)].map((match) => match[1]));
check(
  "منوی پنل مشتری بخش تکراری ندارد",
  customerViews.length === new Set(customerViews).size,
  customerViews.join(", ")
);
check(
  "هر بخش پنل مشتری صفحهٔ خودش را دارد",
  customerViews.every((view) => customerPages.has(view)),
  customerViews.filter((view) => !customerPages.has(view)).join(", ")
);
check(
  "هیچ دکمهٔ منو در پنل مشتری داخل دکمهٔ دیگر نیست",
  !/<button[^>]*>\s*<button/i.test(customerHtml),
  "یک <button> خالی در منو ساخته می‌شود"
);
check(
  "آیکون‌های منوی پنل مشتری دوتنه‌اند",
  customerViews.every((view) => {
    const block = customerHtml.match(new RegExp(`class="nav-item[^"]*" data-view="${view}"[\\s\\S]*?</button>`));
    return block ? /opacity="\./.test(block[0]) : false;
  }),
  customerViews.join(", ")
);

const defined = new Set([...js.matchAll(/async function (load[A-Za-z]+)\(/g)].map((match) => match[1]));
const used = new Set([...js.matchAll(/await (load[A-Za-z]+)\(/g)].map((match) => match[1]));
const missing = [...used].filter((name) => !defined.has(name));
check("همهٔ توابع بارگذاری بخش‌ها تعریف شده‌اند", missing.length === 0, missing.join(", "));

/* ------------------------------------------------------------------ */
/* endpoints                                                          */
/* ------------------------------------------------------------------ */

const { env, db } = createEnv({
  dbPath: ":memory:",
  vars: {
    ADMIN_PASSWORD: adminPassword,
    PANEL_SECRET: "sectionspanel",
    SESSION_SECRET: "sections-session",
    TELEGRAM_BOT_TOKEN: "",
  },
});

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const raw = String(url);
  if (!raw.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = raw.split("/").pop().split("?")[0];
  if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "sections_bot" } });
  if (method === "getWebhookInfo") {
    return Response.json({ ok: true, result: { url: "", pending_update_count: 0, last_error_message: "" } });
  }
  return Response.json({ ok: true, result: true });
};

async function get(path, cookie) {
  const response = await worker.fetch(new Request(`${base}${path}`, { headers: { cookie } }), env);
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  return { status: response.status, data };
}

const login = await worker.fetch(
  new Request(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: adminPassword }),
  }),
  env
);
const cookie = String(login.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر برقرار است", login.status === 200 && Boolean(cookie), String(login.status));

const range = { from: new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) };
const SECTIONS = [
  { view: "dashboard", title: "داشبورد", paths: ["/api/admin/overview", "/api/admin/audit"] },
  { view: "server", title: "وضعیت سرور", paths: ["/api/admin/server"] },
  { view: "analytics", title: "تحلیل", paths: [`/api/admin/analytics?from=${range.from}&to=${range.to}`] },
  {
    view: "secretary",
    title: "حالت منشی",
    paths: ["/api/admin/settings", "/api/admin/gift-codes", "/api/admin/chats", "/api/admin/subscriptions"],
  },
  { view: "rules", title: "خودکارسازی", paths: ["/api/admin/rules"] },
  { view: "inbox", title: "گفتگوها", paths: ["/api/admin/conversations"] },
  { view: "contacts", title: "مخاطبین", paths: ["/api/admin/contacts"] },
  { view: "events", title: "رویدادها", paths: ["/api/admin/audit"] },
  { view: "users", title: "کاربران", paths: ["/api/admin/users"] },
  { view: "customers", title: "مشتریان", paths: ["/api/admin/customers", "/api/admin/sales", "/api/admin/billing"] },
  { view: "receipts", title: "رسیدها", paths: ["/api/admin/receipts"] },
  { view: "botusers", title: "همهٔ کاربران ربات", paths: ["/api/admin/bot-users"] },
  { view: "profiles", title: "پروفایل‌ها", paths: ["/api/admin/profiles"] },
  {
    view: "bot",
    title: "ربات و اتصال",
    paths: ["/api/admin/overview", "/api/admin/settings", "/api/admin/business", "/api/admin/bots", "/api/admin/contacts"],
  },
  { view: "bots", title: "ساخت ربات", paths: ["/api/admin/bots", "/api/admin/main-bot-users"] },
  { view: "site", title: "مدیریت سایت", paths: ["/api/admin/site", "/api/admin/leads"] },
];

check("همهٔ بخش‌های منو در تست آمده‌اند", views.every((view) => SECTIONS.some((section) => section.view === view)), views.join(", "));

for (const section of SECTIONS) {
  for (const path of section.paths) {
    const result = await get(path, cookie);
    check(`${section.title}: ${path.split("?")[0]} پاسخ می‌دهد`, result.status === 200, `${result.status} ${JSON.stringify(result.data).slice(0, 120)}`);
  }
}

globalThis.fetch = realFetch;
db.close();

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — admin panel sections");
process.exit(failures ? 1 : 0);
