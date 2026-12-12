/**
 * Static regression guard: every DOM id referenced from src/admin.js must exist
 * in admin.html. Catches the class of bug where an element is removed from the
 * markup but the JS still calls .getAttribute() on it (e.g. #startAllToggle).
 */
import fs from "node:fs";

const html = fs.readFileSync("admin.html", "utf8");
const js = fs.readFileSync("src/admin.js", "utf8");

const htmlIds = new Set();
for (const m of html.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)) htmlIds.add(m[1]);
// ids created dynamically inside template literals in admin.js also count as defined
for (const m of js.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)) htmlIds.add(m[1]);

const referenced = new Set();
// $("#id") / $('#id')
for (const m of js.matchAll(/\$\(\s*["']#([A-Za-z_][\w-]*)["']\s*\)/g)) referenced.add(m[1]);
// getElementById("id") / getElementById('id')
for (const m of js.matchAll(/getElementById\(\s*["']([^"']+)["']\s*\)/g)) referenced.add(m[1]);
// querySelector("#id") / querySelector('#id')
for (const m of js.matchAll(/querySelector\(\s*["']#([A-Za-z_][\w-]*)["']\s*\)/g)) referenced.add(m[1]);
// querySelectorAll("#id")
for (const m of js.matchAll(/querySelectorAll\(\s*["']#([A-Za-z_][\w-]*)["']\s*\)/g)) referenced.add(m[1]);

// Every switch in the panel must toggle when the owner clicks it. A switch
// that is only loaded and saved stays frozen and the setting can never change.
const switchIds = [...html.matchAll(/id\s*=\s*["']([^"']+)["'][^>]*role=["']switch["']/g)].map((m) => m[1]);
const loopMatch = js.match(/for \(const id of \[([^\]]+)\]\)/);
const looped = new Set(
  (loopMatch?.[1] || "").split(",").map((item) => item.trim().replace(/["']/g, "")).filter(Boolean)
);
const deadSwitches = switchIds.filter((id) => {
  if (looped.has(id)) return false;
  if (new RegExp(`\\$\\("#${id}"\\)\\??\\.addEventListener`).test(js)) return false;
  return true;
});
if (deadSwitches.length) {
  console.error("admin-ui-refs: switches without a click handler:");
  for (const id of deadSwitches) console.error("  - #" + id);
  process.exit(1);
}

const missing = [...referenced].filter((id) => !htmlIds.has(id)).sort();

if (missing.length) {
  console.error("admin-ui-refs: referenced ids missing from admin.html:");
  for (const id of missing) console.error("  - #" + id);
  process.exit(1);
}
console.log(`admin-ui-refs: OK (${referenced.size} referenced ids, all present in admin.html)`);
