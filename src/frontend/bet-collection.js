import "./chips.js";

/**
 * @typedef {object} ChipSource
 * @property {import('../backend/poker/types.js').Cents} amount
 * @property {number} left
 * @property {number} top
 * @property {number} targetLeft
 * @property {number} targetTop
 */

/**
 * Snapshots the positions of bet indicators and the pot target,
 * relative to a container element. Must be called before Lit re-renders.
 * @param {ParentNode} root
 * @param {{ index: number, bet: import('../backend/poker/types.js').Cents }[]} bets
 * @returns {ChipSource[]|undefined}
 */
export function snapshotBetPositions(root, bets) {
  const container = root.querySelector("#container");
  const potEl = root.querySelector("phg-board .pot");
  if (!container || !potEl) return;

  const cRect = container.getBoundingClientRect();
  const scale = cRect.width / container.clientWidth;
  const tRect = potEl.getBoundingClientRect();
  const cx = (tRect.left - cRect.left + tRect.width / 2) / scale;
  const cy = (tRect.top - cRect.top + tRect.height / 2) / scale;

  const sources = bets.flatMap(({ index, bet }) => {
    const betEl = root.querySelector(
      `phg-seat[data-seat="${index}"] .bet-indicator`,
    );
    if (!betEl) return [];
    const r = betEl.getBoundingClientRect();
    return [
      {
        amount: bet,
        left: (r.left - cRect.left) / scale,
        top: (r.top - cRect.top) / scale,
        targetLeft: cx,
        targetTop: cy,
      },
    ];
  });

  return sources.length > 0 ? sources : undefined;
}

/**
 * Creates temporary chip clones and animates them sliding to the pot.
 * @param {HTMLElement} container
 * @param {ChipSource[]} sources
 */
export function animateBetCollection(container, sources) {
  for (const src of sources) {
    const chip = /** @type {HTMLElement & { amount: number }} */ (
      document.createElement("phg-chips")
    );
    chip.amount = src.amount;
    chip.classList.add("collecting-chip");
    chip.style.left = `${src.left}px`;
    chip.style.top = `${src.top}px`;
    container.appendChild(chip);

    const dx = src.targetLeft - src.left;
    const dy = src.targetTop - src.top;

    chip.animate(
      [
        { transform: "translate(0, 0)" },
        { transform: `translate(${dx}px, ${dy}px)` },
      ],
      { duration: 400, easing: "ease-in", fill: "forwards" },
    ).onfinish = () => {
      chip.remove();
    };
  }
}
