// Plan catalogue and pricing helpers extracted from bot.js (no behavior change).
// Plans, limits and prices are used by the customer portal, the sale flow and
// the monthly usage counters, so they live in one place.

export const CUSTOMER_PLANS = {
  trial: {
    title: "آزمایشی",
    price: 0,
    botLimit: 1,
    messageLimit: 300,
    operators: 1,
    seats: 0,
    features: ["۱ ماه رایگان (۳۰ روز)", "۱ ربات", "۳۰۰ پاسخ خودکار", "همهٔ قواعد و تنظیمات"],
  },
  starter: {
    title: "شروع",
    price: 0,
    botLimit: 1,
    messageLimit: 1000,
    operators: 1,
    seats: 0,
    features: ["۱ ربات", "۱٬۰۰۰ پاسخ خودکار در ماه", "قواعد و ساعات کاری", "پنل مشتری"],
  },
  pro: {
    title: "حرفه‌ای",
    price: 490000,
    botLimit: 1,
    messageLimit: 5000,
    operators: 2,
    seats: 0,
    features: ["۱ ربات", "۵٬۰۰۰ پاسخ خودکار در ماه", "۲ اپراتور", "گزارش ارزش هفتگی"],
  },
  business: {
    title: "کسب‌وکار",
    price: 990000,
    botLimit: 3,
    messageLimit: 20000,
    operators: 5,
    seats: 0,
    features: ["۳ ربات", "۲۰٬۰۰۰ پاسخ خودکار در ماه", "۵ اپراتور", "پشتیبانی اولویت‌دار"],
  },
  agency: {
    title: "آژانس",
    price: 1990000,
    botLimit: 10,
    messageLimit: 60000,
    operators: 10,
    seats: 10,
    features: ["۱۰ ربات", "۶۰٬۰۰۰ پاسخ خودکار در ماه", "۱۰ اپراتور", "ساخت حساب برای مشتریان (نمایندگی)"],
  },
};
export const PLAN_MONTH_DAYS = 30;
export const RENEW_MONTHS = [1, 3, 6, 12];
// Plans the in-bot sale menu offers and accepts receipts for.
export const SALE_PLANS = ["starter", "pro", "business", "agency"];

export function planOf(plan) {
  return CUSTOMER_PLANS[plan] || CUSTOMER_PLANS.starter;
}

export function monthStart(ms = Date.now()) {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

export function monthKey(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 7);
}

export function saleAmount(planId, months) {
  return Math.max(0, planOf(planId).price || 0) * Math.max(1, Number(months) || 1);
}
