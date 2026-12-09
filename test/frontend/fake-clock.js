export function createFakeClock() {
  let now = 0;
  let nextId = 1;
  /** @type {Map<number, { callback: () => void, runAt: number }>} */
  const timers = new Map();
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;

  globalThis.setTimeout = (callback, delay = 0) => {
    const id = nextId;
    nextId += 1;
    timers.set(id, { callback, runAt: now + delay });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };

  return {
    advance(ms) {
      const target = now + ms;
      while (true) {
        let nextIdToRun;
        let nextTimer;
        for (const [id, timer] of timers) {
          if (
            timer.runAt <= target &&
            (!nextTimer || timer.runAt < nextTimer.runAt)
          ) {
            nextIdToRun = id;
            nextTimer = timer;
          }
        }
        if (nextIdToRun === undefined || !nextTimer) break;
        timers.delete(nextIdToRun);
        now = nextTimer.runAt;
        nextTimer.callback();
      }
      now = target;
    },
    restore() {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    },
  };
}
