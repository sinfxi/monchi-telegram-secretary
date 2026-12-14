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

function voiceFor(lang, gender) {
  const l = String(lang || "en").toLowerCase().slice(0, 2);
  if (l === "fa") return "fa";
  const g = String(gender || "female").toLowerCase();
  if (g === "male") return "en+m3";
  if (g === "boy") return "en+m7";
  if (g === "girl") return "en+f4";
  return "en+f3";
}

export async function synthesizeOffline(env, text, opts = {}) {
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