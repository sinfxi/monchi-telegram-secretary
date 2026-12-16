/**
 * Adding a contact must not wait on Telegram, and the background profile fill
 * must respect names typed by the admin.
 */
import worker from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = {
  ADMIN_PASSWORD: "contact-timing-password",
  PANEL_SECRET: "contacttiming123",
  SESSION_SECRET: "contact-timing-session",
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
};
const { env } = createEnv({ dbPath: ":memory:", vars });
const base = "http://localhost";
let cookie = "";
let failures = 0;

const realFetch = globalThis.fetch;
// "silent": Telegram accepts the connection and never answers (worst case).
// "profile": Telegram answers with a real profile for the requested chat.
let mode = "silent";
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input.url || String(input);
  if (!url.includes("api.telegram.org")) return realFetch(input, init);
  const body = init?.body ? JSON.parse(init.body) : {};
  if (mode === "profile") {
    // A @name lookup resolves to a fixed id, the way getChat would.
    const id = String(body.chat_id).startsWith("@") ? 777000 : Number(body.chat_id);
    return Promise.resolve(
      new Response(
        JSON.stringify({
          ok: true,
          result: { id, first_name: "Ali", last_name: "Rezaei", username: "ali" },
        }),
        { headers: { "content-type": "application/json" } }
      )
    );
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve(
        new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: chat not found" }), {
          headers: { "content-type": "application/json" },
        })
      );
    }, 20000);
    init?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    });
  });
};

function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}${extra ? ` — ${extra}` : ""}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function json(path, { method = "GET", body, withCookie = true } = {}) {
  const headers = {};
  if (withCookie && cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await worker.fetch(new Request(`${base}${path}`, { method, headers, body: payload }), env);
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 120));
const contactOf = async (chatId) => {
  const { data } = await json("/api/admin/contacts");
  const rows = (data?.contacts || []).filter((item) => Number(item.chatId) === Number(chatId));
  return { rows, row: rows[0] };
};

console.log("منشی — افزودن سریع مخاطب\n");

let result = await json("/api/auth/login", {
  method: "POST",
  body: { password: vars.ADMIN_PASSWORD },
  withCookie: false,
});
cookie = String(result.response.headers.get("set-cookie") || "").split(";")[0];
check("ورود برقرار است", result.response.status === 200 && cookie.includes("monchi_session"));

/* 1. numeric id is stored without waiting for Telegram */
let started = Date.now();
result = await json("/api/admin/contacts", { method: "POST", body: { query: "5550123" } });
let elapsed = Date.now() - started;
check("افزودن با شناسهٔ عددی موفق است", result.response.status === 200, `status=${result.response.status}`);
check("شناسهٔ عددی سریع ذخیره می‌شود", elapsed < 1500, `${elapsed}ms`);
check("در پاسخ، تکمیل پروفایل در پس‌زمینه اعلام می‌شود", result.data?.profilePending === true);
let found = await contactOf(5550123);
check("مخاطب بلافاصله در لیست است", Boolean(found.row), found.row ? found.row.name : "not found");

/* 2. adding the same id again does not duplicate the contact */
started = Date.now();
result = await json("/api/admin/contacts", { method: "POST", body: { query: "5550123" } });
elapsed = Date.now() - started;
found = await contactOf(5550123);
check("افزودن تکراری هم سریع است", result.response.status === 200 && elapsed < 1500, `${elapsed}ms`);
check("افزودن تکراری مخاطب جدید نمی‌سازد", found.rows.length === 1, `rows=${found.rows.length}`);

/* 3. user-visible placeholder survives when Telegram has no profile */
found = await contactOf(5550123);
check("نام جایگزین به‌عنوان «در حال دریافت» نشان داده می‌شود", found.row?.namePending === true, String(found.row?.namePending));
await new Promise((resolve) => setTimeout(resolve, 3600));
found = await contactOf(5550123);
check("بدون پاسخ تلگرام، نام جایگزین می‌ماند", found.row?.name === "کاربر 5550123", found.row?.name);
check("پس از پایان جستجو نشانهٔ انتظار برداشته می‌شود", found.row?.namePending === false, String(found.row?.namePending));

/* 4. with a profile available the placeholder is filled in */
mode = "profile";
result = await json("/api/admin/contacts", { method: "POST", body: { query: "5550130" } });
check("افزودن با پروفایل موجود موفق است", result.response.status === 200);
await settle();
found = await contactOf(5550130);
check("نام از تلگرام تکمیل می‌شود", found.row?.name === "Ali Rezaei", found.row?.name);
check("نام کاربری از تلگرام تکمیل می‌شود", found.row?.username === "ali", found.row?.username);

/* 5. a name typed by the admin is kept, the username is still filled */
result = await json("/api/admin/contacts", { method: "POST", body: { query: "5550131", name: "مشتری تست" } });
check("افزودن با نام دستی موفق است", result.response.status === 200);
await settle();
found = await contactOf(5550131);
check("نام دستی حفظ می‌شود", found.row?.name === "مشتری تست", found.row?.name);
check("نام تایپ‌شده نشانهٔ انتظار نمی‌گیرد", found.row?.namePending === false, String(found.row?.namePending));
check("نام کاربری با نام دستی هم تکمیل می‌شود", found.row?.username === "ali", found.row?.username);

/* 6. an existing contact created earlier is filled in later, not duplicated */
mode = "silent";
await json("/api/admin/contacts", { method: "POST", body: { query: "5550140" } });
await settle();
mode = "profile";
await json("/api/admin/contacts", { method: "POST", body: { query: "5550140" } });
await settle();
found = await contactOf(5550140);
check("مخاطب موجود تکراری نمی‌شود", found.rows.length === 1, `rows=${found.rows.length}`);
check("نام مخاطب موجود هم تکمیل می‌شود", found.row?.name === "Ali Rezaei", found.row?.name);

/* 7. username still needs one short lookup, never the 20s wait */
mode = "silent";
started = Date.now();
result = await json("/api/admin/contacts", { method: "POST", body: { query: "@someone_unknown" } });
elapsed = Date.now() - started;
check("نام کاربری ناشناس خطای راهنما می‌دهد", result.response.status === 400, `status=${result.response.status}`);
check("جستجوی نام کاربری طولانی نمی‌شود", elapsed < 8000, `${elapsed}ms`);

mode = "profile";
result = await json("/api/admin/contacts", { method: "POST", body: { query: "@ali" } });
check("نام کاربری شناخته‌شده اضافه می‌شود", result.response.status === 200 && result.data?.contact?.username === "ali");
found = await contactOf(777000);
check("مخاطب با شناسهٔ برگشتی تلگرام ثبت می‌شود", Number(result.data?.contact?.chatId) === 777000, `chatId=${result.data?.contact?.chatId}`);
check("مخاطب نام کاربری در لیست است", found.row?.username === "ali", found.row?.username);

/* 8. a typed name is applied to a contact that already exists */
mode = "profile";
result = await json("/api/admin/contacts", { method: "POST", body: { query: "5550130", name: "مشتری قدیمی" } });
check("پاسخ نام تایپ‌شده را برمی‌گرداند", result.data?.contact?.name === "مشتری قدیمی", result.data?.contact?.name);
await settle();
found = await contactOf(5550130);
check("نام تایپ‌شده روی مخاطب موجود اعمال می‌شود", found.row?.name === "مشتری قدیمی", found.row?.name);
check("نام خانوادگی قبلی با نام تایپ‌شده ترکیب نمی‌شود", !String(found.row?.name || "").includes("Rezaei"), found.row?.name);
check("تکمیل پروفایل نام تایپ‌شده را بازنویسی نمی‌کند", found.row?.name === "مشتری قدیمی", found.row?.name);
check("نام کاربری مخاطب موجود حفظ می‌شود", found.row?.username === "ali", found.row?.username);

/* 9. the same through a username that already exists in the list */
result = await json("/api/admin/contacts", { method: "POST", body: { query: "@ali", name: "از راه یوزرنیم" } });
check("یوزرنیم موجود با نام تایپ‌شده موفق است", result.response.status === 200, `status=${result.response.status}`);
found = await contactOf(777000);
check("نام تایپ‌شده در مسیر یوزرنیم هم اعمال می‌شود", found.row?.name === "از راه یوزرنیم", found.row?.name);

console.log(failures === 0 ? "\nهمهٔ تست‌های افزودن سریع مخاطب موفق بودند." : `\n${failures} تست ناموفق.`);
globalThis.fetch = realFetch;
process.exit(failures === 0 ? 0 : 1);
