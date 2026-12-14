// Optional voice cloning via a self-hosted service. Disabled when voice_clone_url is empty.
// Contract expected from the service:
//   POST {url}/clone  (multipart: file, name, language)  -> JSON { id: "clone_..." }
//   POST {url}/speak (JSON: { clone_id, text, speed })   -> audio bytes (wav/mp3)

export function selfHostedAvailable(env, settings) {
  return Boolean(String(settings?.voice_clone_url || "").trim());
}

export async function cloneVoiceSelfHosted(env, settings, audioBytes, mime, name, language) {
  const url = String(settings?.voice_clone_url || "").trim().replace(/\/+$/, "");
  if (!url || !audioBytes?.byteLength) return { ok: false, error: "not configured" };
  const key = String(settings?.voice_clone_key || "").trim();
  const form = new FormData();
  form.append("name", String(name || "cloned").slice(0, 60));
  form.append("language", String(language || "en").slice(0, 8));
  const ext = (mime || "").includes("ogg") ? "ogg" : (mime || "").includes("wav") ? "wav" : "mp3";
  form.append("file", new Blob([audioBytes], { type: mime || "audio/mpeg" }), `sample.${ext}`);
  const headers = {};
  if (key) headers.Authorization = "Bearer " + key;
  try {
    const res = await fetch(url + "/clone", { method: "POST", headers, body: form });
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: (data?.error || data?.message || `http ${res.status}`).slice(0, 300) };
    const id = String(data?.id || data?.clone_id || "").trim();
    if (!id) return { ok: false, error: "no clone id" };
    return { ok: true, cloneId: id };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  }
}

async function cacheKey(cloneId, text, opts) {
  const raw = JSON.stringify({ c: cloneId, t: text, s: opts.speed || 1 });
  const buf = new TextEncoder().encode(raw);
  const hash = await crypto.subtle.digest("SHA-256", buf);
  const hex = Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return "https://tts-cache.local/clone/" + hex;
}

export async function synthesizeSelfHosted(env, settings, text, cloneId, opts = {}) {
  const url = String(settings?.voice_clone_url || "").trim().replace(/\/+$/, "");
  if (!url || !cloneId) return { ok: false, error: "not configured" };
  const key = String(settings?.voice_clone_key || "").trim();
  const headers = { "Content-Type": "application/json" };
  if (key) headers.Authorization = "Bearer " + key;
  const body = String(text || "").slice(0, 5000).trim();
  if (!body) return { ok: false, error: "empty" };
  // Cache repeated requests.
  try {
    const ck = await cacheKey(cloneId, body, opts);
    const c = caches.default;
    const hit = await c.match(ck);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      if (bytes.byteLength >= 256) return { ok: true, bytes, mime: hit.headers.get("content-type") || "audio/wav", model: "self-hosted-clone-cache" };
    }
  } catch (e) {}
  try {
    const res = await fetch(url + "/speak", {
      method: "POST",
      headers,
      body: JSON.stringify({ clone_id: cloneId, text: body, speed: Number(opts.speed) || 1 }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => null);
      return { ok: false, error: (err?.error || err?.message || `http ${res.status}`).slice(0, 300) };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength < 256) return { ok: false, error: "no audio" };
    const mime = res.headers.get("content-type") || "audio/wav";
    try {
      const ck = await cacheKey(cloneId, body, opts);
      const resp = new Response(bytes, { headers: { "content-type": mime, "cache-control": "public, max-age=86400" } });
      await caches.default.put(ck, resp);
    } catch (e) {}
    return { ok: true, bytes, mime, model: "self-hosted-clone" };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  }
}