import { createServer } from "node:http";
import { copyFileSync, existsSync } from "node:fs";
import worker from "../bot.js";
import { createEnv, loadVars } from "./local-runtime.mjs";

const PORT = Number(process.env.PORT) || 45001;
const HOST = process.env.HOST || "127.0.0.1";

if (!existsSync("dist/index.html")) {
  console.error("dist/ ساخته نشده است. اول `npm run build` را اجرا کنید.");
  process.exit(1);
}

// A fresh copy/clone has no .dev.vars (secrets are not committed), so start from
// the public demo values instead of failing with an empty panel password.
if (!existsSync(".dev.vars") && existsSync(".env.example")) {
  copyFileSync(".env.example", ".dev.vars");
  console.log(".dev.vars از .env.example ساخته شد (رمز دمو: sinafxi).");
}

const vars = loadVars();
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
