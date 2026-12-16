# سلف‌بات — بازنویسی روی همین پروژه

این سند تصمیم‌های معماری بازنویسی «منشی» به پلتفرم سلف‌بات را ثبت می‌کند:
همین مخزن، همان Worker و همان D1؛ پنل و API روی **Cloudflare** می‌مانند و
موتور تلگرام روی **کامپیوتر خودتان** اجرا می‌شود، چون MTProto یک اتصال پایدار
می‌خواهد که Workers نمی‌تواند نگه دارد.

## چه چیزی کجا اجرا می‌شود

| لایه | محل | فایل |
| --- | --- | --- |
| پنل مالک + API قواعد/کارها/لاگ | Cloudflare Worker + D1 | `selfbot.js`, `selfbot.html`, `src/selfbot.js` |
| موتور حساب تلگرام (Telethon) | کامپیوتر خودتان (Python 3.12) | `selfbot_engine/` |
| صف کار و ضربان موتور | D1، از طریق API با `ENGINE_TOKEN` | `/api/selfbot/engine/*` |

مسیر پنل: `https://<دامنه>/p/<PANEL_SECRET>/selfbot` — فقط برای مالک.
موتور یا با `ENGINE_TOKEN` که در Secrets کلودفلر ست شده به صف وصل می‌شود، یا با
رمز یکبارمصرف ۲ دقیقه‌ای که از پنل ساخته می‌شود (`python -m selfbot_engine pair`).

## راه‌اندازی روی Cloudflare

```bash
npm install
npm run build
npx wrangler secret put ENGINE_TOKEN
npx wrangler deploy
```

- `ENGINE_TOKEN` را با یک رشتهٔ تصادفی بلند پر کنید
  (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`).
- همان مقدار را در `selfbot_engine/.env` هم بگذارید.
- پنل از دکمهٔ «سلف‌بات» در نوار کناری پنل مادر یا از مسیر مخفی باز می‌شود.

پیش‌نمایش محلی بدون Wrangler:

```bash
npm start        # http://127.0.0.1:45001
```

`ENGINE_TOKEN` را در `.dev.vars` هم بگذارید تا پنل محلی آن را ببیند.

## اجرای موتور

```bash
cd selfbot_engine
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env      # و پر کردن مقادیر
python -m selfbot_engine login
python -m selfbot_engine run
```

جزئیات: [`selfbot_engine/README.md`](selfbot_engine/README.md).

## مرزهای سلف‌بات

- فقط حساب **خود مالک** (`OWNER_ID`)، بدون tenant و بدون multi-account.
- پنل فقط برای مالک؛ API مشتری و مسیر عمومی به این بخش راه ندارند.
- پاسخ‌ها دوستانه و متن ساده‌اند (`parse_mode=None`)، بدون ارسال انبوه.
- ارسال دستی می‌تواند زمان‌بندی شود: پنل تاریخ/ساعت را می‌فرستد، Worker آن را
  به‌صورت `run_at` در همان صف `selfbot_jobs` نگه می‌دارد و موتور فقط کارهای
  رسیده را برمی‌دارد (حداقل یک دقیقه بعد، حداکثر یک سال آینده).
- محدودیت‌ها دو جا اعمال می‌شوند: پنل (فاصله/سقف هر قاعده) و موتور (همان
  قاعده‌ها + سقف ساعتی کل با `MAX_MESSAGES_PER_HOUR`).
- نشست تلگرام رمزنگاری‌شده و بیرون از مخزن ذخیره می‌شود؛ `SELFBOT_SESSION_KEY`
  جدا از بقیهٔ رازهاست.
- در `FloodWait` موتور فقط صبر می‌کند؛ هیچ دورزدن محدودیتی وجود ندارد.

## تست‌ها

```bash
node --experimental-sqlite scripts/selfbot-test.mjs   # API پنل، صف، قواعد
python -m pytest selfbot_engine/tests                  # موتور، نشست، قواعد، محدودیت
```

`npm test` هر دو بخش پروژه را جدا اجرا می‌کند؛ تست سلف‌بات Worker به آن اضافه
شده و تست موتور با pytest اجرا می‌شود.

## نبودِ عمدی

- referral، F-coin و اشتراک مشتری جزء سلف‌بات نیستند؛ این بخش فقط مالک را
  می‌شناسد. بخش کارمند/منشی قبلی دست‌نخورده کنار همین بخش می‌ماند.
