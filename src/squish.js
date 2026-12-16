/**
 * Soft "clay" widgets shared by the public site and every panel.
 * Everything here is local UI only: no network requests and no data leaves
 * the browser. Components opt in through data attributes and .sq-* classes.
 */

const faDigits = (value) => Number(value || 0).toLocaleString("fa-IR");

function bounce(element) {
  if (!element) return;
  element.classList.remove("sq-pop");
  // Force a reflow so the pop animation restarts on rapid clicks.
  void element.offsetWidth;
  element.classList.add("sq-pop");
  clearTimeout(element.__sqPopTimer);
  element.__sqPopTimer = setTimeout(() => element.classList.remove("sq-pop"), 480);
}

function readStore(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage may be disabled */
  }
}

function syncToggle(button, on) {
  button.setAttribute("aria-pressed", String(on));
  if (button.hasAttribute("role") && button.getAttribute("role") === "switch") {
    button.setAttribute("aria-checked", String(on));
  }
  const card = button.closest("[data-sq-card]") || document;
  card.querySelectorAll("[data-sq-show-on]").forEach((node) => node.classList.toggle("is-hidden-sq", !on));
  card.querySelectorAll("[data-sq-show-off]").forEach((node) => node.classList.toggle("is-hidden-sq", on));
  const label = button.parentElement?.querySelector(".sq-toggle-label") || card.querySelector(".sq-toggle-label");
  if (label) label.textContent = on ? button.dataset.sqOnText || "روشن" : button.dataset.sqOffText || "خاموش";
  const store = button.dataset.sqStore;
  if (store) writeStore(store, on ? "1" : "0");
}

function syncSlider(input) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const value = Number(input.value || 0);
  const pct = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  input.style.setProperty("--sq-fill", `${pct * 100}%`);
  const card = input.closest("[data-sq-card]") || document;
  const out = card.querySelector("[data-sq-slider-out]");
  if (out) out.textContent = `${faDigits(value)}٪`;
  const zonesRaw = input.dataset.sqZones;
  if (zonesRaw) {
    let zones = [];
    try {
      zones = JSON.parse(zonesRaw);
    } catch {
      zones = [];
    }
    if (zones.length) {
      const index = Math.min(zones.length - 1, Math.floor(pct * zones.length));
      card.querySelectorAll("[data-sq-zone]").forEach((node, i) => node.classList.toggle("is-on", i === index));
      const zoneText = card.querySelector("[data-sq-zone-text]");
      if (zoneText) zoneText.textContent = zones[index];
    }
  }
}

function syncMulti(tray) {
  const card = tray.closest("[data-sq-card]") || tray.parentElement;
  const count = card.querySelector("[data-sq-count]");
  if (!count) return;
  const selected = [...tray.querySelectorAll(".sq-chip[aria-pressed='true']")].map(
    (chip) => chip.dataset.sqLabel || chip.textContent.trim()
  );
  count.textContent = selected.length
    ? `${faDigits(selected.length)} مورد انتخاب شد: ${selected.join("، ")}`
    : "هنوز چیزی انتخاب نشده.";
}

function syncRating(box, face, msg) {
  box.querySelectorAll("[data-sq-rate]").forEach((button) => {
    const on = button === face;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
  });
  const card = box.closest("[data-sq-card]") || box.parentElement;
  const message = card?.querySelector("[data-sq-msg]");
  if (message) {
    const label = face.dataset.sqLabel || face.textContent.trim();
    message.textContent = `${box.dataset.sqPrefix || "نظر شما ثبت شد:"} ${label}`;
    message.classList.add("is-on");
  }
  const store = box.dataset.sqStore;
  if (store) writeStore(store, face.dataset.sqRate || "1");
}

export function initSquish(root = document) {
  if (!root || root.__squishReady) return;
  root.__squishReady = true;

  /* ----- restore saved widget state ----- */
  root.querySelectorAll(".sq-rating[data-sq-store]").forEach((box) => {
    const saved = readStore(box.dataset.sqStore);
    if (!saved) return;
    const face = [...box.querySelectorAll("[data-sq-rate]")].find((button) => button.dataset.sqRate === saved);
    if (face) syncRating(box, face);
  });

  root.querySelectorAll(".sq-toggle[data-sq-store]").forEach((button) => {
    const saved = readStore(button.dataset.sqStore);
    const on = saved === null ? button.getAttribute("aria-pressed") === "true" : saved === "1";
    syncToggle(button, on);
  });

  root.querySelectorAll(".sq-toggle:not([data-sq-store])").forEach((button) => {
    syncToggle(button, button.getAttribute("aria-pressed") === "true" || button.getAttribute("aria-checked") === "true");
  });

  root.querySelectorAll("[data-sq-slider]").forEach((input) => {
    syncSlider(input);
    input.addEventListener("input", () => syncSlider(input));
  });

  root.querySelectorAll(".sq-tray").forEach((tray) => syncMulti(tray));

  /* ----- shared press feedback ----- */
  document.addEventListener("click", (event) => {
    const target = event.target.closest(
      ".sq-btn, .sq-face, .sq-chip, .sq-refresh, .sq-toggle, .sq-undo, .switch, .btn, .nav-item, .sb-btn, .sq-dock a"
    );
    if (target && !target.disabled) bounce(target);
  });

  /* ----- rating faces ----- */
  document.addEventListener("click", (event) => {
    const face = event.target.closest("[data-sq-rate]");
    if (!face) return;
    const box = face.closest(".sq-rating");
    if (box) syncRating(box, face);
  });

  /* ----- jelly toggle ----- */
  document.addEventListener("click", (event) => {
    const button = event.target.closest(".sq-toggle");
    if (!button) return;
    const on = button.getAttribute("aria-pressed") !== "true";
    syncToggle(button, on);
    button.dispatchEvent(new CustomEvent("squish:toggle", { bubbles: true, detail: { on } }));
  });

  /* ----- bubble multi-select ----- */
  document.addEventListener("click", (event) => {
    const chip = event.target.closest(".sq-chip");
    if (!chip) return;
    const tray = chip.closest(".sq-tray");
    if (!tray) return;
    const on = chip.getAttribute("aria-pressed") !== "true";
    chip.setAttribute("aria-pressed", String(on));
    syncMulti(tray);
  });

  /* ----- slingshot refresh ----- */
  document.addEventListener("click", (event) => {
    const button = event.target.closest(".sq-refresh");
    if (!button || button.classList.contains("is-busy")) return;
    button.classList.add("is-busy");
    button.setAttribute("aria-busy", "true");
    const card = button.closest("[data-sq-card]") || document;
    const status = card.querySelector("[data-sq-refresh-status]");
    if (status) status.textContent = button.dataset.sqBusyText || "در حال بروزرسانی…";
    const wait = Number(button.dataset.sqWait || 700);
    setTimeout(() => {
      button.classList.remove("is-busy");
      button.removeAttribute("aria-busy");
      if (status) status.textContent = button.dataset.sqDoneText || "همین حالا به‌روز شد";
      bounce(button);
      document.dispatchEvent(new CustomEvent("squish:refresh"));
    }, wait);
  });

  /* ----- delete with undo ----- */
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-sq-undo]");
    if (!button) return;
    const card = button.closest("[data-sq-card]") || document;
    const item = card.querySelector("[data-sq-undo-item]");
    if (!item) return;
    const gone = !item.classList.contains("is-gone");
    item.classList.toggle("is-gone", gone);
    button.classList.toggle("is-on", gone);
    const label = button.querySelector(".sq-undo-text") || button;
    label.textContent = gone ? button.dataset.labelDone || "حذف شد · برگردان" : button.dataset.labelIdle || "حذف پیام";
  });

  /* ----- squishy dock active link ----- */
  const dock = root.querySelector(".sq-dock");
  if (dock) {
    const items = [...dock.querySelectorAll('a[href^="#"]')]
      .map((link) => ({ link, target: document.querySelector(link.getAttribute("href")) }))
      .filter((item) => item.target);
    if (items.length) {
      const setActive = () => {
        const line = window.innerHeight * 0.4;
        let current = items[0];
        for (const item of items) {
          if (item.target.getBoundingClientRect().top <= line) current = item;
        }
        items.forEach((item) => item.link.classList.toggle("is-active", item === current));
      };
      window.addEventListener("scroll", setActive, { passive: true });
      window.addEventListener("resize", setActive);
      setActive();
    }
  }

  /* ----- glass workspace drop zone ----- */
  root.querySelectorAll("[data-sq-drop]").forEach((zone) => {
    const scope = zone.closest(".gw") || zone.closest("[data-sq-card]") || root;
    const list = scope.querySelector("[data-sq-drop-list]");
    const toast = scope.querySelector("[data-sq-toast]");
    let toastTimer = 0;
    const say = (text) => {
      if (!toast) return;
      toast.textContent = text;
      toast.classList.add("is-on");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove("is-on"), 2400);
    };
    const addFile = (name) => {
      if (!list) return;
      const row = document.createElement("div");
      row.className = "gw-row sq-pop";
      const dot = document.createElement("span");
      dot.className = "gw-file-dot";
      dot.dataset.tone = "mint";
      const title = document.createElement("strong");
      title.textContent = name;
      const meta = document.createElement("span");
      meta.className = "gw-meta";
      meta.textContent = "همین حالا اضافه شد";
      row.append(dot, title, meta);
      list.prepend(row);
      say(`فایل اضافه شد: ${name}`);
    };
    zone.addEventListener("dragover", (event) => {
      event.preventDefault();
      zone.classList.add("is-over");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("is-over"));
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      zone.classList.remove("is-over");
      const file = event.dataTransfer?.files?.[0];
      addFile(file ? file.name : "فایل نمونه");
    });
    const picker = zone.querySelector('input[type="file"]');
    if (picker) {
      picker.addEventListener("change", () => {
        const file = picker.files?.[0];
        if (file) addFile(file.name);
        picker.value = "";
      });
    }
  });
}
