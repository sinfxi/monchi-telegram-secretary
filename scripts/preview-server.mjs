import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import worker from "../bot.js";
import { createEnv, loadVars } from "./local-runtime.mjs";

const PORT = Number(process.env.PORT) || 45001;
const HOST = process.env.HOST || "127.0.0.1";

if (!existsSync("dist/index.html")) {
  console.error("dist/ ساخته نشده است. اول `npm run build` را اجرا کنید.");
  process.exit(1);
}

// A fresh copy/clone has no .dev.vars (secrets are never committed). Generate
// strong secrets instead of copying a known demo password: an install that keeps
// A short or sample password on a public server leaves the panel open to anyone.
const random = (bytes) => randomBytes(bytes).toString("base64url");

if (!existsSync(".dev.vars") && existsSync(".env.example")) {
  const generated = {
    ADMIN_PASSWORD: random(12),
    PANEL_SECRET: randomBytes(12).toString("hex"),
    SESSION_SECRET: random(24),
    TOKEN_KEY: random(24),
  };
  const template = readFileSync(".env.example", "utf8");
  const body = template
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/^([A-Z_]+)=(.*)$/);
      if (!match || !(match[1] in generated)) return line;
      return `${match[1]}=${generated[match[1]]}`;
    })
    .join("\n")
    .trimEnd();
  writeFileSync(".dev.vars", `${body}\n`);
  console.log("اولین اجرا: رمزهای تصادفی ساخته و در .dev.vars ذخیره شد.");
  console.log(`رمز پنل: ${generated.ADMIN_PASSWORD}`);
  console.log(`مسیر پنل: /p/${generated.PANEL_SECRET}`);
}

const vars = loadVars();
if (!vars.ADMIN_PASSWORD || vars.ADMIN_PASSWORD.length < 12) {
  console.log("هشدار: رمز پنل کوتاه است؛ پیش از استفادهٔ واقعی یک رمز بلند در .dev.vars بگذارید.");
}
const { env, db } = createEnv({ dbPath: ".wrangler/local/preview.sqlite", vars });
const panelPath = vars.PANEL_SECRET ? `/p/${vars.PANEL_SECRET}` : "";

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const headers = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }
    const url = `http://${HOST}:${PORT}${request.url || "/"}`;
    const init = { method: request.method || "GET", headers };
    if (init.method !== "GET" && init.method !== "HEAD" && chunks.length) {
      init.body = Buffer.concat(chunks);
    }
    const result = await worker.fetch(new Request(url, init), env);
    response.statusCode = result.status;
    for (const [key, value] of result.headers.entries()) {
      if (key === "set-cookie") response.setHeader(key, value);
      else response.setHeader(key, value);
    }
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) {
    response.statusCode = 500;
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.end(`خطای سرور: ${error.message}`);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`منشی روی http://${HOST}:${PORT} اجرا شد`);
  if (panelPath) console.log(`پنل خصوصی: http://${HOST}:${PORT}${panelPath}`);
  console.log("رمز پنل در فایل .dev.vars است (ADMIN_PASSWORD).");
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
