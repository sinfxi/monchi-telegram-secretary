// Crypto and encoding helpers extracted from bot.js (no behavior change).
// Sessions, password hashes and stored bot tokens use the same byte helpers, so
// they live here instead of the bot monolith.

export const encoder = new TextEncoder();
export const decoder = new TextDecoder();

export function b64url(bytes) {
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function unb64url(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function randomHex(bytes = 24) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
}

/* Extra bots keep their token encrypted at rest. TOKEN_KEY is preferred so
   rotating the panel password never locks stored bot tokens; the legacy
   material (panel secrets) stays readable for rows sealed before it existed. */
export function botTokenMaterials(env) {
  const materials = [];
  const dedicated = String(env.TOKEN_KEY || "").trim();
  if (dedicated) materials.push(`bots|token|${dedicated}`);
  materials.push(
    `bots|${env.SESSION_SECRET || env.ADMIN_PASSWORD || "dev"}|${env.PANEL_SECRET || "panel"}`
  );
  return materials;
}

export async function botTokenKey(material) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(material));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function sealToken(env, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await botTokenKey(botTokenMaterials(env)[0]),
    encoder.encode(String(token))
  );
  return `${b64url(iv)}.${b64url(new Uint8Array(cipher))}`;
}

export async function openToken(env, sealed) {
  const [ivPart, dataPart] = String(sealed || "").split(".");
  if (!ivPart || !dataPart) return "";
  for (const material of botTokenMaterials(env)) {
    try {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: unb64url(ivPart) },
        await botTokenKey(material),
        unb64url(dataPart)
      );
      return decoder.decode(plain);
    } catch {
      /* try the next key */
    }
  }
  return "";
}
