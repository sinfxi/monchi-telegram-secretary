/**
 * Editable replies for messages the bot cannot read:
 * - an empty setting means "stay silent",
 * - a saved setting answers that media type,
 * - video/animation share one text, voice/audio share one text,
 * - the panel can save and read the texts back.
 */
import worker, { mediaReplyFor } from "../bot.js";
import { createEnv } from "./local-runtime.mjs";

const vars = { ADMIN_PASSWORD: "media-admin-password", PANEL_SECRET: "mediapanel", SESSION_SECRET: "media-session", TELEGRAM_BOT_TOKEN: "" };
const BASE = "http://localhost";

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

console.log("منشی — editable media replies\n");

const empty = {};
const photo = { photo: [{ file_id: "p1" }] };
const video = { video: { file_id: "v1" } };
const gif = { animation: { file_id: "a1" } };
const voice = { voice: { file_id: "s1" } };
const audio = { audio: { file_id: "s2" } };
const document = { document: { file_id: "d1", file_name: "a.pdf" } };
const sticker = { sticker: { file_id: "k1" } };
const location = { location: { latitude: 1, longitude: 2 } };
const contact = { contact: { phone_number: "1", first_name: "ali" } };

check("بدون متن ذخیره‌شده، هیچ پاسخی فرستاده نمی‌شود", mediaReplyFor(empty, photo) === "", mediaReplyFor(empty, photo));

const settings = {
  media_photo_message: "عکس شما رسید، ممنون 📷",
  media_video_message: "ویدیو را دیدم 🎬",
  media_voice_message: "صدا را شنیدم 🎤",
  media_document_message: "فایل شما رسید 📄",
  media_sticker_message: "استیکر گرفتم 🙂",
  media_location_message: "موقعیت را دیدم 📍",
  media_other_message: "پیام شما رسید",
};
check("پاسخ عکس از تنظیمات خوانده می‌شود", mediaReplyFor(settings, photo) === settings.media_photo_message);
check("ویدیو و گیف یک متن دارند", mediaReplyFor(settings, video) === settings.media_video_message && mediaReplyFor(settings, gif) === settings.media_video_message);
check("ویس و فایل صوتی یک متن دارند", mediaReplyFor(settings, voice) === settings.media_voice_message && mediaReplyFor(settings, audio) === settings.media_voice_message);
check("فایل و استیکر متن جدا دارند", mediaReplyFor(settings, document) === settings.media_document_message && mediaReplyFor(settings, sticker) === settings.media_sticker_message);
check("موقعیت مکانی متن خودش را دارد", mediaReplyFor(settings, location) === settings.media_location_message);
check("نوع ناشناس به متن عمومی می‌رسد", mediaReplyFor(settings, contact) === settings.media_other_message, mediaReplyFor(settings, contact));
check("پیام متنی پاسخ خودکار غیرمتنی نمی‌گیرد", mediaReplyFor(settings, { text: "سلام" }) === "");
check("متن خالی برای یک نوع، همان نوع را خاموش می‌کند", mediaReplyFor({ ...settings, media_photo_message: "   " }, photo) === "");

/* The panel must be able to save and read the same texts. */
const { env, db } = createEnv({ dbPath: ":memory:", vars });
const login = await worker.fetch(
  new Request(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: vars.ADMIN_PASSWORD }),
  }),
  env
);
const cookie = String(login.headers.get("set-cookie") || "").split(";")[0];
check("ورود مدیر برقرار است", login.status === 200);

const saved = await worker.fetch(
  new Request(`${BASE}/api/admin/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      media_photo_message: "عکس شما رسید، ممنون 📷",
      media_other_message: "پیام شما رسید",
    }),
  }),
  env
);
check("ذخیرهٔ متن‌های غیرمتنی کار می‌کند", saved.status === 200, String(saved.status));

const after = await worker.fetch(new Request(`${BASE}/api/admin/settings`, { headers: { cookie } }), env);
const payload = await after.json();
check(
  "متن عکس در تنظیمات برگشت",
  payload?.settings?.media_photo_message === "عکس شما رسید، ممنون 📷",
  String(payload?.settings?.media_photo_message || "")
);
check("متن خالی ذخیره‌نشده خالی می‌ماند", (payload?.settings?.media_video_message ?? "") === "");

db.close();
console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — editable media replies");
process.exit(failures ? 1 : 0);
