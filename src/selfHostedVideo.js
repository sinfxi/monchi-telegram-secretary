// Optional video conversion to a square video note via a self-hosted service.
// Disabled when video_convert_url is empty.
// Contract expected from the service:
//   POST {url}/convert  (multipart: file)  -> video bytes (mp4, square, <=60s)
//     or JSON { url: "https://..." } pointing to the converted file.

export function selfHostedVideoAvailable(env, settings) {
  return Boolean(String(settings?.video_convert_url || "").trim());
}

export async function convertVideoSelfHosted(env, settings, videoBytes, mime) {
  const url = String(settings?.video_convert_url || "").trim().replace(/\/+$/, "");
  if (!url || !videoBytes?.byteLength) return { ok: false, error: "not configured" };
  const key = String(settings?.video_convert_key || "").trim();
  const form = new FormData();
  const ext = (mime || "").includes("webm") ? "webm" : "mp4";
  form.append("file", new Blob([videoBytes], { type: mime || "video/mp4" }), `input.${ext}`);
  const headers = {};
  if (key) headers.Authorization = "Bearer " + key;
  try {
    const res = await fetch(url + "/convert", { method: "POST", headers, body: form });
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      const data = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, error: (data?.error || data?.message || `http ${res.status}`).slice(0, 300) };
      const link = String(data?.url || data?.file_url || "").trim();
      if (!link) return { ok: false, error: "no url" };
      const r2 = await fetch(link);
      if (!r2.ok) return { ok: false, error: `download ${r2.status}` };
      const bytes = new Uint8Array(await r2.arrayBuffer());
      if (bytes.byteLength < 256) return { ok: false, error: "no audio" };
      return { ok: true, bytes, mime: "video/mp4" };
    }
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      return { ok: false, error: (err || `http ${res.status}`).slice(0, 300) };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength < 256) return { ok: false, error: "no video" };
    return { ok: true, bytes, mime: ct.split(";")[0].trim() || "video/mp4" };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  }
}