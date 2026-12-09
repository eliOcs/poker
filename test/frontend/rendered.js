/**
 * Resolves once the element renders a state, without timers the fake clock
 * would hold back.
 * @param {Element} el
 * @param {() => unknown} predicate
 */
export function rendered(el, predicate) {
  return new Promise((resolve) => {
    const observer = new MutationObserver(check);
    function check() {
      if (!predicate()) return;
      observer.disconnect();
      resolve(undefined);
    }
    observer.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    check();
  });
}
