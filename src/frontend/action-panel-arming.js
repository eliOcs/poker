const ARMING_TICKS = 0.4;

/**
 * @param {import("lit").ReactiveControllerHost & HTMLElement & {
 *   actionPending: boolean,
 *   tickMs: number,
 * }} host
 */
export function armChangedButtons(host) {
  /** @type {Map<string, DOMHighResTimeStamp>} */
  let armedAt = new Map();
  let hasRendered = false;
  let lastPointerDown = -Infinity;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let refreshTimer;

  function refresh() {
    const armingMs = ARMING_TICKS * host.tickMs;
    host.style.setProperty("--button-arming-duration", `${armingMs}ms`);
    const now = performance.now();
    /** @type {Map<string, DOMHighResTimeStamp>} */
    const next = new Map();
    for (const button of host.querySelectorAll("button[data-intent]")) {
      const intent = /** @type {HTMLButtonElement} */ (button).dataset.intent;
      if (!intent) throw new Error("A button's data-intent is empty");
      const at = armedAt.get(intent) ?? (hasRendered ? now + armingMs : now);
      next.set(intent, at);
      const arming = at > now;
      const held = arming || host.actionPending;
      /** @type {HTMLButtonElement} */ (button).disabled = held;
      button.classList.toggle("button--held", held);
      button.classList.toggle("button--arming", arming);
    }
    armedAt = next;
    hasRendered = true;
    scheduleRefresh(now);
  }

  /** @param {DOMHighResTimeStamp} now */
  function scheduleRefresh(now) {
    clearTimeout(refreshTimer);
    const pending = [...armedAt.values()].filter((at) => at > now);
    if (pending.length === 0) return;
    refreshTimer = setTimeout(refresh, Math.min(...pending) - now);
  }

  /** @param {PointerEvent} event */
  function recordPress(event) {
    lastPointerDown = event.timeStamp;
  }

  /** @param {MouseEvent} event */
  function dropUnarmedClick(event) {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button[data-intent]");
    if (!(button instanceof HTMLButtonElement)) return;
    const pressedAt = isKeyboardClick(event)
      ? event.timeStamp
      : lastPointerDown;
    const intentArmedAt = armedAt.get(button.dataset.intent ?? "") ?? Infinity;
    if (host.actionPending || pressedAt < intentArmedAt) {
      event.stopImmediatePropagation();
    }
  }

  host.addController({
    hostConnected() {
      host.addEventListener("pointerdown", recordPress, { capture: true });
      host.addEventListener("click", dropUnarmedClick, { capture: true });
    },
    hostUpdated: refresh,
    hostDisconnected() {
      clearTimeout(refreshTimer);
      host.removeEventListener("pointerdown", recordPress, { capture: true });
      host.removeEventListener("click", dropUnarmedClick, { capture: true });
    },
  });
}

/**
 * Keyboard activation and `element.click()` report no press, so the click
 * itself is the moment the player chose.
 * @param {MouseEvent} event
 */
function isKeyboardClick(event) {
  return event.detail === 0;
}
