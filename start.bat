@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js نصب نیست. نسخه 22.5 یا جدیدتر را از https://nodejs.org نصب کنید.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo در حال نصب پیش‌نیازها...
  call npm install --no-fund --no-audit
  if errorlevel 1 (
    echo نصب پیش‌نیازها ناموفق بود. اتصال اینترنت را بررسی کنید.
    pause
    exit /b 1
  )
)

echo در حال ساخت و اجرای منشی...
call npm start
pause
