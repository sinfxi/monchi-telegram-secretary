/**
 * Local development runtime for the Worker.
 * Mimics the small slice of the D1 + ASSETS bindings the app uses, on top of
 * Node's built-in SQLite, so the full stack can run without Wrangler.
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

class LocalStatement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new LocalStatement(this.db, this.sql, params);
  }

  async all() {
    const statement = this.db.prepare(this.sql);
    const rows = this.params.length ? statement.all(...this.params) : statement.all();
    return { results: rows, success: true, meta: {} };
  }

  async first(column) {
    const statement = this.db.prepare(this.sql);
    const row = this.params.length ? statement.get(...this.params) : statement.get();
    if (!row) return null;
    return column ? row[column] ?? null : row;
  }

  async run() {
    const statement = this.db.prepare(this.sql);
    const result = this.params.length ? statement.run(...this.params) : statement.run();
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(result.changes || 0),
        last_row_id: Number(result.lastInsertRowid || 0),
      },
    };
  }
}

class LocalD1 {
  constructor(path) {
    this.db = new DatabaseSync(path);
    // WAL lets a second replica read while the first writes, and busy_timeout
    // turns a momentary write lock into a short wait instead of a 500.
    if (path !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA synchronous = NORMAL");
    }
    this.db.exec("PRAGMA busy_timeout = 5000");
  }

  prepare(sql) {
    return new LocalStatement(this.db, sql);
  }

  async batch(statements) {
    const results = [];
    for (const statement of statements) results.push(await statement.all());
    return results;
  }

  close() {
    this.db.close();
  }
}

export function createAssets(distDir = "dist") {
  const root = resolve(distDir);
  return {
    async fetch(request) {
      const url = new URL(request.url);
      let pathname = url.pathname;
      try {
        pathname = decodeURIComponent(pathname);
      } catch {
        /* keep raw */
      }
      if (!pathname || pathname === "/") pathname = "/index.html";
      const filePath = resolve(root, `.${pathname}`);
      if (!filePath.startsWith(root) || !existsSync(filePath) || !statSync(filePath).isFile()) {
        return new Response("Not found", { status: 404 });
      }
      return new Response(readFileSync(filePath), {
        headers: {
          "content-type": MIME[extname(filePath).toLowerCase()] || "application/octet-stream",
          "cache-control": "no-store",
        },
      });
    },
  };
}

export function createEnv({ dbPath = ":memory:", distDir = "dist", vars = {} } = {}) {
  if (dbPath !== ":memory:") mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  const db = new LocalD1(dbPath);
  return {
    db,
    env: {
      // Container deployments pass every setting as an environment variable
      // (PRIMARY_ORIGIN, TOKEN_KEY, ZARINPAL_MERCHANT_ID, ...), so the local
      // runtime forwards the whole map instead of a fixed whitelist.
      ...vars,
      DB: db,
      ASSETS: createAssets(distDir),
      ADMIN_PASSWORD: vars.ADMIN_PASSWORD || "",
      PANEL_SECRET: vars.PANEL_SECRET || "",
      SESSION_SECRET: vars.SESSION_SECRET || "",
      TELEGRAM_BOT_TOKEN: vars.TELEGRAM_BOT_TOKEN || "",
    },
  };
}

const ENV_KEYS = [
  "ADMIN_PASSWORD",
  "ENGINE_TOKEN",
  "PANEL_SECRET",
  "SESSION_SECRET",
  "TOKEN_KEY",
  "TELEGRAM_BOT_TOKEN",
  "PRIMARY_ORIGIN",
  "ZARINPAL_MERCHANT_ID",
  "DEMO_MODE",
];

export function loadVars(file = ".dev.vars") {
  const vars = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const index = trimmed.indexOf("=");
      if (index === -1) continue;
      vars[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
    }
  }
  // In a container there is no .dev.vars: the orchestrator injects the secrets
  // and they must win over whatever file happens to be baked in.
  for (const key of Object.keys(vars)) {
    if (process.env[key] !== undefined) vars[key] = process.env[key];
  }
  for (const key of ENV_KEYS) {
    if (vars[key] === undefined && process.env[key] !== undefined) vars[key] = process.env[key];
  }
  return vars;
}
