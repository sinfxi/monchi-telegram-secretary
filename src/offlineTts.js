import EspeakNg from "./espeak-ng-patched.js";

const WASM_PATH = "/espeak/espeak-ng.wasm";
const BUNDLE_PATH = "/espeak/bundle.bin";
const BUNDLE_MANIFEST_PATH = "/espeak/bundle.manifest.json";

let cache = null;

async function fetchAsset(env, urlPath) {
  if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
    const res = await env.ASSETS.fetch(new Request("https://assets.local" + urlPath));
    if (!res.ok) throw new Error("asset " + res.status + " " + urlPath);
    return new Uint8Array(await res.arrayBuffer());
  }
  const res = await fetch(urlPath);
  if (!res.ok) throw new Error("fetch " + res.status + " " + urlPath);
  return new Uint8Array(await res.arrayBuffer());
}

async function ensureLoaded(env) {
  if (cache) return cache;
  const manifest = JSON.parse(new TextDecoder().decode(await fetchAsset(env, BUNDLE_MANIFEST_PATH)));
  const bundle = await fetchAsset(env, BUNDLE_PATH);
  const files = new Map();
  for (const entry of manifest) {
    files.set(entry.p, bundle.subarray(entry.o, entry.o + entry.l));
  }
  const wasm = await fetchAsset(env, WASM_PATH);
  cache = { wasm, files };
  return cache;
}

const BUNDLED_LANGS = new Set(["af","am","an","ar","as","az","bg","bn","bpy","bs","ca","cs","cy","da","de","el","en","eo","es","et","fa","fi","fr","fr-BE","fr-CH","ga","gd","gn","grc","gu","hak","hi","hr","ht","hu","hy","hyw","ia","id","is","it","ja","jbo","ka","kk","kl","kn","ko","kok","ku","ky","la","lfn","lt","lv","mi","mk","ml","mr","ms","mt","my","nb","ne","nl","om","or","pa","pap","pl","pt","pt-BR","quc","ro","ru","sd","shn","si","sk","sl","sq","sr","sv","sw","ta","te","tn","tr","tt","ur","vi","yue"]);

function voiceFor(lang, gender) {
  const raw = String(lang || "en").trim();
  const l = raw.toLowerCase();
  const code = l.slice(0, 2);
  let voice = null;
  if (BUNDLED_LANGS.has(l)) voice = l;
  else if (BUNDLED_LANGS.has(code)) voice = code;
  else voice = "en";
  if (voice === "en" || voice.startsWith("en")) {
    const g = String(gender || "female").toLowerCase();
    if (g === "male") return "en+m3";
    if (g === "boy") return "en+m7";
    if (g === "girl") return "en+f4";
    return "en+f3";
  }
  return voice;
}

async function cacheKey(text, opts) {
  const raw = JSON.stringify({ t: text, l: opts.lang || "en", g: opts.gender || "female", s: opts.speed || 1, p: opts.pitch || 0 });
  const buf = new TextEncoder().encode(raw);
  const hash = await crypto.subtle.digest("SHA-256", buf);
  const hex = Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return "https://tts-cache.local/offline/" + hex;
}

async function synthesizeOfflineImpl(env, text, opts = {}) {
  const body = String(text || "").trim().slice(0, 4000);
  if (!body) return { ok: false, error: "empty" };
  try {
    const { wasm, files } = await ensureLoaded(env);
    const gender = String(opts.gender || "female").toLowerCase();
    const speed = Math.max(0.25, Math.min(4, Number(opts.speed) || 1));
    const pitchBase = { boy: 15, girl: 12, male: -8, female: 0 }[gender] || 0;
    const pitch = 50 + pitchBase + (Number.isFinite(opts.pitch) ? opts.pitch : 0);
    const rate = Math.round(175 * speed);
    const voice = voiceFor(opts.lang || "en", gender);
    const args = [body, "-w", "wav.wav", "-v", voice, "-s", String(rate), "-p", String(pitch)];

    let audioBytes = null;
    let resolvePost;
    const postPromise = new Promise((r) => { resolvePost = r; });
    const Module = {
      arguments: args,
      preRun: [function () {
        const FS = Module.FS;
        try { FS.mkdir("/usr"); } catch (e) {}
        try { FS.mkdir("/usr/share"); } catch (e) {}
        try { (Module.ENV = Module.ENV || {}).ESPEAK_DATA_PATH = "/usr/share"; } catch (e) {}
        for (const [rel, data] of files) {
          const parts = rel.split("/");
          let cur = "/usr/share";
          for (let i = 0; i < parts.length - 1; i++) {
            cur += "/" + parts[i];
            try { FS.mkdir(cur); } catch (e) {}
          }
          try { FS.writeFile("/usr/share/" + rel, data); } catch (e) {}
        }
      }],
      postRun: function () {
        try { resolvePost(); } catch (e) {}
        try {
          const d = Module.FS.root.contents["wav.wav"];
          if (d && d.contents) audioBytes = new Uint8Array(d.contents);
        } catch (e) {}
      },
      locateFile: (p) => p,
      wasmBinary: wasm,
    };
    EspeakNg(Module);
    await postPromise;
    await new Promise((r) => setTimeout(r, 50));
    if (!audioBytes || audioBytes.byteLength < 256) return { ok: false, error: "no audio" };
    return { ok: true, bytes: audioBytes, mime: "audio/wav", model: "espeak-offline" };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  }
}

export async function synthesizeOffline(env, text, opts = {}) {
  const body = String(text || "").trim().slice(0, 4000);
  if (!body) return { ok: false, error: "empty" };
  // Cache repeated requests to cut CPU and cold-start cost.
  try {
    const key = await cacheKey(body, opts);
    const c = caches.default;
    const hit = await c.match(key);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      if (bytes.byteLength >= 256) return { ok: true, bytes, mime: "audio/wav", model: "espeak-offline-cache" };
    }
    const result = await synthesizeOfflineImpl(env, body, opts);
    if (result.ok) {
      try {
        const resp = new Response(result.bytes, { headers: { "content-type": result.mime || "audio/wav", "cache-control": "public, max-age=86400" } });
        await c.put(key, resp);
      } catch (e) {}
    }
    return result;
  } catch (e) {
    return synthesizeOfflineImpl(env, body, opts);
  }
}