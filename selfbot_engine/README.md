# موتور سلف‌بات

این بخشی از همان پروژه است که در تلگرام با **هویت حساب خودتان** کار می‌کند.
پنل و API روی Cloudflare Worker اجرا می‌شوند؛ اما Telegram MTProto به یک
اتصال پایدار نیاز دارد که Worker نمی‌تواند نگه دارد، پس موتور روی کامپیوتر
خودتان (ویندوز/مک/لینوکس) اجرا می‌شود و به API پنل وصل می‌شود.

```
پنل و API  ←  Cloudflare Worker + D1   (/p/<PANEL_SECRET>/selfbot)
                      ↑  long-poll با ENGINE_TOKEN
موتور      ←  Python 3.12 + Telethon    (نشست رمزنگاری‌شده، بیرون از مخزن)
```

## پیش‌نیاز

- Python 3.12+
- `API_ID` و `API_HASH` از [my.telegram.org](https://my.telegram.org) → API development tools
- آیدی عددی خودتان در تلگرام (`OWNER_ID`) — با `@userinfobot` یا دستور `/id`
- برای اتصال ایمن‌تر، در پنل سلف‌بات یک رمز یکبارمصرف بسازید (به جای گذاشتن `ENGINE_TOKEN` ثابت)

## نصب

```bash
cd selfbot_engine
python -m venv .venv
.venv\Scripts\activate        # ویندوز
# یا: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

`.env` را پر کنید. این فایل و فایل نشست هرگز نباید در مخزن commit شوند
(`.gitignore` فقط `.env.example` را نگه می‌دارد).

## ورود

ورود **تعاملی** است و تلگرام کد تأیید (و در صورت فعال‌بودن، رمز دومرحله‌ای)
می‌خواهد:

```bash
python -m selfbot_engine login
```

پس از ورود، نشست به‌صورت رمزنگاری‌شده در مسیر دادهٔ کاربر ذخیره می‌شود
(ویندوز: `%APPDATA%\monchi-selfbot\telegram.session`). اگر حساب واردشده با
`OWNER_ID` یکی نباشد، ورود رد می‌شود.

## اتصال به پنل با رمز یکبارمصرف

در پنل سلف‌بات روی «ساخت رمز اتصال» بزنید. رمز فقط ۲ دقیقه اعتبار دارد، یک بار
قابل استفاده است و بعد از دو دقیقه از پایگاه‌داده پاک می‌شود:

```bash
python -m selfbot_engine pair
```

رمز را وارد کنید؛ توکن موتور بیرون از مخزن ذخیره می‌شود و `run` از همان
استفاده می‌کند. اتصال‌های متصل در همان کارت پنل دیده و قابل قطع‌شدن هستند.
`ENGINE_TOKEN` ثابت هم همچنان پشتیبانی می‌شود.

## اجرا

```bash
python -m selfbot_engine run            # اجرای واقعی
python -m selfbot_engine run --dry-run  # بدون ارسال واقعی
python -m selfbot_engine status         # تنظیمات، بدون راز
python -m selfbot_engine logout         # پاک‌کردن نشست
```

موتور هر ۳۰ ثانیه ضربان می‌فرستد، هر ۲ ثانیه صف کارهای پنل را می‌پرسد و
قواعد فعال را هر ۶۰ ثانیه تازه می‌کند.

## مرزهای ایمنی

- فقط پیام‌های **حساب خودتان**؛ هیچ multi-account یا tenant وجود ندارد.
- پاسخ‌ها فقط به پیام‌های ورودی و طبق قواعد خودتان است؛ هیچ ارسال انبوه،
  اسپم یا دورزدن محدودیت تلگرام وجود ندارد. در `FloodWait` موتور صبر می‌کند.
- فاصلهٔ حداقل و سقف ساعتی هر قاعده در موتور هم اعمال می‌شود، نه فقط در پنل.
- متن پیام‌ها با `parse_mode=None` ارسال می‌شود تا HTML/مارک‌داون تفسیر نشود.

## تست

```bash
python -m pytest selfbot_engine/tests
```
