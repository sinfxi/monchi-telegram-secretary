import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import worker from "../bot.js";
import { createEnv, loadVars } from "./local-runtime.mjs";

const PORT = Number(process.env.PORT) || 45001;
const HOST = process.env.HOST || "127.0.0.1";
// A container mounts a persistent volume and points DATA_DIR at it; a normal
// local run keeps writing under .wrangler like before.
const DB_PATH =
  process.env.DB_PATH ||
  (process.env.DATA_DIR
    ? join(process.env.DATA_DIR, "monchi.sqlite")
    : ".wrangler/local/preview.sqlite");
const TRUST_PROXY = String(process.env.TRUST_PROXY || "").trim() === "1";
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  } catch {
    return "0.0.0";
  }
})();
const STARTED_AT = Date.now();

if (!existsSync("dist/index.html")) {
  console.error("dist/ ساخته نشده است. اول `npm run build` را اجرا کنید.");
  process.exit(1);
}

// A fresh copy/clone has no .dev.vars (secrets are never committed). Generate
// strong secrets instead of copying a known demo password: an install that keeps
// A short or sample password on a public server leaves the panel open to anyone.
// A container passes its secrets as environment variables, so nothing is written.
const random = (bytes) => randomBytes(bytes).toString("base64url");
const secretsFromEnv = Boolean(process.env.ADMIN_PASSWORD && process.env.PANEL_SECRET);

if (!secretsFromEnv && !existsSync(".dev.vars") && existsSync(".env.example")) {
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
const { env, db } = createEnv({ dbPath: DB_PATH, vars });
const panelPath = vars.PANEL_SECRET ? `/p/${vars.PANEL_SECRET}` : "";

/* Health for the load balancer and the Kubernetes probes. `/healthz` answers
 * even before the database is warm (liveness), `/readyz` touches the database
 * so a pod with an unmounted volume never receives traffic (readiness). */
function probe(path, ready) {
  const payload = {
    ok: true,
    service: "monchi",
    version: VERSION,
    uptime: Math.round((Date.now() - STARTED_AT) / 1000),
    db: "skipped",
  };
  if (ready) {
    try {
      db.prepare("SELECT 1 AS ok").first();
      payload.db = "ok";
    } catch (error) {
      return {
        status: 503,
        body: { ...payload, ok: false, db: "error", error: String(error?.message || error) },
      };
    }
  }
  return { status: 200, body: payload };
}

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const headers = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }

    const pathname = String(request.url || "/").split("?")[0];
    if (request.method === "GET" || request.method === "HEAD") {
      if (pathname === "/healthz" || pathname === "/readyz") {
        const result = probe(pathname, pathname === "/readyz");
        response.statusCode = result.status;
        response.setHeader("content-type", "application/json; charset=utf-8");
        response.setHeader("cache-control", "no-store");
        response.end(JSON.stringify(result.body));
        return;
      }
    }

    // Behind nginx/ingress the public origin is the forwarded one, so links and
    // the Secure cookie flag match what the browser actually uses.
    const forwardedProto = String(headers["x-forwarded-proto"] || "").split(",")[0].trim();
    const forwardedHost = String(headers["x-forwarded-host"] || "").split(",")[0].trim();
    const proto = (TRUST_PROXY && forwardedProto) || "http";
    const host = (TRUST_PROXY && forwardedHost) || headers.host || `${HOST}:${PORT}`;
    const url = `${proto}://${host}${request.url || "/"}`;
    const init = { method: request.method || "GET", headers };
    if (init.method !== "GET" && init.method !== "HEAD" && chunks.length) {
      init.body = Buffer.concat(chunks);
    }
    const result = await worker.fetch(new Request(url, init), env);
    response.statusCode = result.status;
    for (const [key, value] of result.headers.entries()) {
      response.setHeader(key, value);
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
  console.log(`پایگاه‌داده: ${DB_PATH}`);
  if (panelPath) console.log(`پنل خصوصی: http://${HOST}:${PORT}${panelPath}`);
  console.log("رمز پنل در فایل .dev.vars است (ADMIN_PASSWORD).");
});

function shutdown(signal) {
  console.log(`${signal}: خاموشی تمیز…`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  // A stuck keep-alive connection must not block the orchestrator's SIGKILL.
  setTimeout(() => process.exit(0), 9000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
