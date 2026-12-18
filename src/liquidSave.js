/* Liquid fill effect shared by every save button in the admin and customer
 * panels. A capture click/submit listener starts the animation; the toast
 * helper reports the outcome, and disabled → enabled marks the end of the
 * request. Buttons are never modified by the handlers that own them. */

const LIQUID_SELECTOR =
  'button[type="submit"], .save-bar .btn-primary, .save-bar .btn-danger, [data-liquid]';
const liquidSessions = new Set();
let formatDigits = (value) => String(value);
let installed = false;

function liquidCanUse(button) {
  if (!button || button.tagName !== "BUTTON") return false;
  if (button.id === "loginBtn") return false;
  if (button.classList.contains("btn-ghost")) return false;
  if (button.hasAttribute("data-no-liquid")) return false;
  return button.matches(LIQUID_SELECTOR);
}

function liquidLabel(percent) {
  return `${formatDigits(Math.round(percent))}٪`;
}

export function liquidNotifyToast(type) {
  if (!liquidSessions.size) return;
  const outcome = type === "error" ? "error" : "ok";
  for (const session of Array.from(liquidSessions)) {
    if (session.finished) continue;
    session.outcome = outcome;
    if (session.button.disabled) continue;
    setTimeout(() => {
      if (!session.finished && !session.button.disabled) liquidFinish(session, outcome);
    }, 90);
  }
}

const MIN_SAVING_MS = 550;

function liquidStart(button) {
  if (!liquidCanUse(button) || button.disabled) return;
  if (button.__liquid) {
    // A new click while the result badge is still showing starts a fresh run.
    if (!button.__liquid.finished) return;
    liquidReset(button.__liquid);
  }
  const rect = button.getBoundingClientRect();
  const width = Math.max(Math.round(rect.width || 120), 80);
  const height = Math.max(Math.round(rect.height || 40), 28);
  const session = {
    button,
    progress: 0.04,
    target: 0.9,
    outcome: "",
    finished: false,
    finishedAnnounced: false,
    disabledSeen: button.disabled,
    startedAt: Date.now(),
    raf: 0,
    abortTimer: 0,
    doneTimer: 0,
    pendingTimer: 0,
    observer: null,
  };
  button.__liquid = session;
  button.classList.add("lq-btn");
  button.classList.remove("is-done", "is-err");
  button.classList.add("is-saving");
  button.style.setProperty("--lq-w", `${width}px`);
  button.style.setProperty("--lq-h", `${height}px`);
  button.style.setProperty("--liquid-p", String(session.progress));
  button.setAttribute("data-liquid", liquidLabel(session.progress * 100));
  liquidSessions.add(session);

  const tick = () => {
    if (session.finished) return;
    if (button.disabled) session.disabledSeen = true;
    session.progress += (session.target - session.progress) * 0.07 + 0.006;
    if (session.progress > session.target) session.progress = session.target;
    session.target = Math.min(0.96, session.target + 0.0018);
    button.style.setProperty("--liquid-p", session.progress.toFixed(3));
    button.setAttribute("data-liquid", liquidLabel(session.progress * 100));
    session.raf = requestAnimationFrame(tick);
  };
  session.raf = requestAnimationFrame(tick);

  const check = () => {
    if (session.finished || session.finishedAnnounced) return;
    if (button.disabled) {
      session.disabledSeen = true;
      return;
    }
    if (session.disabledSeen) {
      // Give a toast that lands right after the handler a moment to arrive.
      clearTimeout(session.doneTimer);
      session.doneTimer = setTimeout(() => {
        if (!session.finished && !session.finishedAnnounced) liquidFinish(session, session.outcome || "ok");
      }, 90);
    }
  };
  if (typeof MutationObserver !== "undefined") {
    session.observer = new MutationObserver(check);
    session.observer.observe(button, { attributes: true, attributeFilter: ["disabled"] });
  }

  session.abortTimer = setTimeout(() => {
    if (session.finished) return;
    if (button.disabled) {
      session.disabledSeen = true;
      return;
    }
    if (session.outcome) liquidFinish(session, session.outcome);
    else liquidAbort(session);
  }, 500);
}

function liquidFinish(session, outcome) {
  if (session.finished || session.finishedAnnounced) return;
  // Keep the fill visible for a moment even when the server answers at once.
  const elapsed = Date.now() - session.startedAt;
  if (elapsed < MIN_SAVING_MS) {
    if (!session.pendingTimer) {
      session.pendingTimer = setTimeout(
        () => liquidFinish(session, session.outcome || outcome),
        MIN_SAVING_MS - elapsed
      );
    }
    return;
  }
  session.finishedAnnounced = true;
  session.finished = true;
  const { button } = session;
  cancelAnimationFrame(session.raf);
  clearTimeout(session.abortTimer);
  clearTimeout(session.doneTimer);
  clearTimeout(session.pendingTimer);
  if (session.observer) session.observer.disconnect();
  button.style.setProperty("--liquid-p", "1");
  button.classList.remove("is-saving");
  if (outcome === "error") {
    button.classList.add("is-err");
    button.setAttribute("data-liquid", "✕ خطا");
    session.doneTimer = setTimeout(() => liquidReset(session), 1500);
  } else {
    button.classList.add("is-done");
    button.setAttribute("data-liquid", "✓ انجام شد");
    session.doneTimer = setTimeout(() => liquidReset(session), 1150);
  }
}

function liquidAbort(session) {
  if (session.finished || session.finishedAnnounced) return;
  session.finished = true;
  session.finishedAnnounced = true;
  cancelAnimationFrame(session.raf);
  clearTimeout(session.abortTimer);
  clearTimeout(session.doneTimer);
  clearTimeout(session.pendingTimer);
  if (session.observer) session.observer.disconnect();
  liquidReset(session);
}

function liquidReset(session) {
  const { button } = session;
  if (button.__liquid === session) {
    liquidSessions.delete(session);
    delete button.__liquid;
    button.classList.remove("lq-btn", "is-saving", "is-done", "is-err");
    button.removeAttribute("data-liquid");
    button.style.removeProperty("--liquid-p");
    button.style.removeProperty("--lq-w");
    button.style.removeProperty("--lq-h");
  }
}

export function installLiquidSave({ formatNumber } = {}) {
  if (typeof formatNumber === "function") formatDigits = formatNumber;
  if (installed) return;
  installed = true;

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      const button = target && target.closest ? target.closest("button") : null;
      if (!button) return;
      if (button.type === "submit") return;
      liquidStart(button);
    },
    true
  );

  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (!form || form.tagName !== "FORM") return;
      const button = event.submitter || form.querySelector('button[type="submit"]');
      liquidStart(button);
    },
    true
  );
}
