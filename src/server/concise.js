// Concise-reply helpers extracted from bot.js (no behavior change).
// Menus, commands, links, prices and anything with credentials or payment data
// must arrive complete; only ordinary prose is shortened.
export const PROTECTED_REPLY =
  /(?:رمز|پسورد|password|passcode|توکن|token|اعتبارنامه|کد ورود|کد تأیید|کد یکبار|OTP|شماره کارت|شماره حساب|شبا|IBAN|CVV|کد هدیه|کد پیگیری|فاکتور|واریز|پرداخت|مبلغ|قیمت)/i;
// Any slash command counts, including ones added later, so a menu line such as
// /whatever never gets cut in half by concise mode.
export const PROTECTED_COMMAND = /(^|\s)\/[A-Za-z][A-Za-z0-9_]{0,31}\b/;
export const PROTECTED_LINK = /https?:\/\/|www\.|t\.me\//i;
export const MENU_LINE = /(^|\n)\s*(?:[•●▪◦\-–—*]|\d+[.)-]|[۰-۹]+[.)-])\s*\S/;

export function isProtectedReply(value) {
  const body = String(value || "");
  if (!body.trim()) return false;
  if (PROTECTED_REPLY.test(body) || PROTECTED_COMMAND.test(body) || PROTECTED_LINK.test(body)) return true;
  // A bullet or numbered line is an option list even when it is only two lines.
  if (MENU_LINE.test(body)) return true;
  const lines = body.split("\n").filter((line) => line.trim());
  // A heading followed by a list is a menu even when it uses plain lines.
  if (lines.length >= 2 && /[:：]\s*$/.test(lines[0].trim())) return true;
  // Long digit runs are ids, card tails or phone numbers, not prose.
  if (/\d{8,}/.test(body)) return true;
  return false;
}

// Keeps a long rule/AI answer readable in a chat bubble: cut on a sentence edge
// instead of mid-word when the owner asked for concise replies.
export function conciseText(value, limit = 420) {
  const body = String(value || "").trim();
  if (body.length <= limit || isProtectedReply(body)) return body;
  const cut = body.slice(0, limit);
  const stop = Math.max(cut.lastIndexOf("."), cut.lastIndexOf("!"), cut.lastIndexOf("؟"), cut.lastIndexOf("\n"));
  return (stop > limit * 0.55 ? cut.slice(0, stop) : cut).trim() + "…";
}