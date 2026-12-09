// Text, message and work-hour helpers extracted from bot.js (no behavior change).
// Rules match on normalised Persian text, the bot shows media as a short label,
// and the work-hour window is computed in the owner's time zone.

export const DEFAULT_WORK_HOURS = [
  { d: 0, on: true, from: "09:00", to: "17:00" },
  { d: 1, on: true, from: "09:00", to: "17:00" }, // دوشنبه
  { d: 2, on: true, from: "09:00", to: "17:00" }, // سه‌شنبه
  { d: 3, on: true, from: "09:00", to: "17:00" }, // چهارشنبه
  { d: 4, on: false, from: "09:00", to: "17:00" }, // پنجشنبه
  { d: 5, on: false, from: "09:00", to: "17:00" }, // جمعه
  { d: 6, on: true, from: "10:00", to: "14:00" }, // شنبه
];

export function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    // Persian and Arabic digits mean the same as their ASCII form, so «پلن ۲»
    // and «پلن 2» have to hit the same rule.
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    // Tatweel and the small Quranic marks only stretch a word, never change it.
    .replace(/ـ/g, "")
    .replace(/[\u064b-\u065f\u0670]/g, "")
    .replace(/[\u200c\u200f\u200e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// 0 means no match; otherwise how many of the rule's keywords matched. A higher
// number makes the rule more specific, which is how a priority tie is broken.
export function ruleKeywordScore(text, rule, timeZone = "Asia/Tehran") {
  let keywords = [];
  try {
    keywords = JSON.parse(rule.keywords || "[]");
  } catch {
    return 0;
  }
  if (!Array.isArray(keywords)) return 0;
  // Optional active window: a rule can be limited to part of the day.
  if (rule.window_from || rule.window_to) {
    const { minutes } = localTimeParts(timeZone, Date.now());
    const from = clockToMinutes(rule.window_from || "00:00");
    const to = clockToMinutes(rule.window_to || "23:59") + 1;
    const inside = from <= to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
    if (!inside) return 0;
  }
  const patterns = keywords.map((keyword) => String(keyword || "").trim()).filter(Boolean);
  if (!patterns.length) return 0;
  if (rule.match_type === "regex") {
    const hit = patterns.find((pattern) => {
      try {
        return new RegExp(pattern, "iu").test(String(text || ""));
      } catch {
        return false;
      }
    });
    return hit ? 1 : 0;
  }
  const haystack = normalizeText(text);
  const needles = patterns.map(normalizeText).filter(Boolean);
  if (!needles.length) return 0;
  if (rule.match_type === "exact") return needles.some((needle) => haystack === needle) ? 1 : 0;
  if (rule.match_type === "starts") return needles.some((needle) => haystack.startsWith(needle)) ? 1 : 0;
  // «همهٔ کلیدواژه‌ها»: every keyword has to appear, so a rule can require
  // «قیمت» together with a plan name instead of either one alone.
  if (rule.match_type === "all") {
    return needles.every((needle) => haystack.includes(needle)) ? needles.length : 0;
  }
  return needles.filter((needle) => haystack.includes(needle)).length;
}

export function ruleMatches(text, rule, timeZone = "Asia/Tehran") {
  return ruleKeywordScore(text, rule, timeZone) > 0;
}

export function extractText(message) {
  let text = (message.text || message.caption || "").trim();
  if (!text) {
    if (message.photo) text = "📷 عکس";
    else if (message.voice) text = "🎙 پیام صوتی";
    else if (message.video) text = "🎬 ویدیو";
    else if (message.video_note) text = "🎥 پیام ویدیویی";
    else if (message.audio) text = "🎧 فایل صوتی";
    else if (message.document) text = `📎 فایل${message.document.file_name ? `: ${message.document.file_name}` : ""}`;
    else if (message.sticker) text = "✨ استیکر";
    else if (message.location) text = "📍 موقعیت مکانی";
    else if (message.contact) text = "👤 مخاطب";
    else text = "—";
  }
  return text.slice(0, 4000);
}

export function extractMedia(message) {
  if (Array.isArray(message.photo) && message.photo.length) {
    const p = message.photo[message.photo.length - 1];
    return { type: "photo", fileId: p.file_id, mime: "image/jpeg", name: null };
  }
  if (message.sticker) {
    return {
      type: "sticker",
      fileId: message.sticker.file_id,
      mime: message.sticker.is_animated ? "application/x-tgsticker" : message.sticker.is_video ? "video/webm" : "image/webp",
      name: message.sticker.emoji || null,
    };
  }
  if (message.animation) {
    return { type: "animation", fileId: message.animation.file_id, mime: message.animation.mime_type || "video/mp4", name: message.animation.file_name || null };
  }
  if (message.video) {
    return { type: "video", fileId: message.video.file_id, mime: message.video.mime_type || "video/mp4", name: message.video.file_name || null };
  }
  if (message.video_note) {
    return { type: "video_note", fileId: message.video_note.file_id, mime: "video/mp4", name: null };
  }
  if (message.document) {
    return { type: "document", fileId: message.document.file_id, mime: message.document.mime_type || "application/octet-stream", name: message.document.file_name || null };
  }
  if (message.audio) {
    return { type: "audio", fileId: message.audio.file_id, mime: message.audio.mime_type || "audio/mpeg", name: message.audio.file_name || message.audio.title || null };
  }
  if (message.voice) {
    return { type: "voice", fileId: message.voice.file_id, mime: message.voice.mime_type || "audio/ogg", name: null };
  }
  return { type: "text", fileId: null, mime: null, name: null };
}

export function renderTemplate(template, from) {
  const name = [from?.first_name, from?.last_name].filter(Boolean).join(" ") || "دوست عزیز";
  return String(template || "")
    .replace(/\{name\}/g, name)
    .replace(/\{username\}/g, from?.username ? `@${from.username}` : "")
    .slice(0, 4000);
}

export function localTimeParts(timeZone, nowMs) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || "Asia/Tehran",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(nowMs));
  const lookup = {};
  for (const part of parts) lookup[part.type] = part.value;
  const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = Number(lookup.hour) % 24;
  return {
    day: days[lookup.weekday] ?? 0,
    minutes: hour * 60 + Number(lookup.minute || 0),
  };
}

export function clockToMinutes(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ""));
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function isWithinWorkHours(rawWorkHours, timeZone, nowMs = Date.now()) {
  let hours = DEFAULT_WORK_HOURS;
  try {
    const parsed = JSON.parse(rawWorkHours || "[]");
    if (Array.isArray(parsed) && parsed.length === 7) hours = parsed;
  } catch {
    /* use defaults */
  }
  const { day, minutes } = localTimeParts(timeZone, nowMs);
  const entry = hours[day];
  if (!entry || !entry.on) return false;
  const from = clockToMinutes(entry.from);
  const to = clockToMinutes(entry.to);
  if (from === to) return false;
  if (from < to) return minutes >= from && minutes < to;
  return minutes >= from || minutes < to; // overnight window
}
