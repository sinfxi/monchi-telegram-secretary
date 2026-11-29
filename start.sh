#!/usr/bin/env sh
# macOS / Linux launcher: ./start.sh
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js نصب نیست. نسخه 22.5 یا جدیدتر را از https://nodejs.org نصب کنید."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "در حال نصب پیش‌نیازها..."
  npm install --no-fund --no-audit
fi

echo "در حال ساخت و اجرای منشی..."
exec npm start
