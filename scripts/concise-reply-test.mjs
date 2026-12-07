/**
 * Concise mode must only shorten ordinary prose. Menus, commands, links,
 * prices and credential/payment replies have to arrive complete.
 */
import { conciseText, isProtectedReply } from "../bot.js";

let failures = 0;
function check(name, condition, extra = "") {
  if (condition) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

console.log("منشی — concise reply regression test\n");

const plain = "سلام، این یک متن آزمایشی برای بررسی کوتاه‌سازی پاسخ‌های عادی است. ".repeat(12).trim();
const shortened = conciseText(plain);
check("متن عادی بلند کوتاه می‌شود", shortened.length < plain.length, `${shortened.length}/${plain.length}`);
check("متن کوتاه‌شده با سه‌نقطه تمام می‌شود", shortened.endsWith("…"));
check("متن عادی حساس نیست", isProtectedReply(plain) === false);
check("متن کوتاه دست‌نخورده می‌ماند", conciseText("سلام 👋") === "سلام 👋");

const menu = ["منوی اصلی:", "• خرید اشتراک", "• تمدید حساب", "• پشتیبانی"].join("\n");
check("پیام منو بریده نمی‌شود", conciseText(menu.repeat(8)) === menu.repeat(8));
check("منو محافظت‌شده تشخیص داده می‌شود", isProtectedReply(menu));

const commands = "برای شروع /start را بزنید و برای راهنما /help. " + plain;
check("پیام دارای دستور بریده نمی‌شود", conciseText(commands) === commands);
check("دستور محافظت‌شده است", isProtectedReply("/help"));

const sensitive = "نام کاربری: user1 — رمز عبور: M-abc123. " + plain;
check("پاسخ حساس (رمز) بریده نمی‌شود", conciseText(sensitive) === sensitive);

const card = "شماره کارت: 6037-1234-5678-9012 — مبلغ را واریز کنید. " + plain;
check("پاسخ پرداخت/کارت بریده نمی‌شود", conciseText(card) === card);

const link = "لینک ورود: https://example.com/login. " + plain;
check("پاسخ دارای لینک بریده نمی‌شود", conciseText(link) === link);

const unknownCommand = "برای ادامه /whatever را بزنید. " + plain;
check("هر دستور /… بریده نمی‌شود", conciseText(unknownCommand) === unknownCommand);
check("دستور ناشناخته محافظت‌شده است", isProtectedReply("/whatever"));

const shortMenu = ["یک گزینه را انتخاب کنید:", "• خرید", "• تمدید"].join("\n");
check("منوی کوتاه دوخطی بریده نمی‌شود", conciseText(shortMenu + " " + plain) === shortMenu + " " + plain);

const numberedMenu = ["۱- خرید اشتراک", "۲- تمدید اشتراک"].join("\n");
check("منوی شماره‌دار کوتاه بریده نمی‌شود", conciseText(numberedMenu + " " + plain) === numberedMenu + " " + plain);
check("منوی شماره‌دار محافظت‌شده است", isProtectedReply(numberedMenu));

check("یک خط بولت هم محافظت می‌شود", isProtectedReply("• فقط یک گزینه"));
check("عنوان + فهرست دوخطی محافظت می‌شود", isProtectedReply("گزینه‌ها:\nخرید یا تمدید"));

console.log(failures ? `\n${failures} تست ناموفق` : "\nPASS — concise reply guard");
process.exit(failures ? 1 : 0);
