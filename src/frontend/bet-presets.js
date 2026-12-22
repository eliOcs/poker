import { html } from "lit";
import { snapToStep } from "../shared/snap-to-step.js";

/** @typedef {import("../shared/snap-to-step.js").StepRange} StepRange */

/**
 * @param {object} panel
 * @param {import("../backend/poker/game.js").Phase} panel.phase
 * @param {import("../backend/poker/types.js").Cents} panel.bigBlind
 * @param {import("../backend/poker/types.js").Cents} panel.currentBet
 * @param {import("../backend/poker/types.js").Cents} panel.myBet
 * @param {import("../backend/poker/types.js").Cents} panel.totalPot
 * @param {StepRange} range - The amounts the server accepts
 * @param {(value: import("../backend/poker/types.js").Cents) => void} onChange
 * @param {import("../backend/poker/types.js").Cents} [suggested] - The amount to mark the preset of
 */
export function renderBetPresets(panel, range, onChange, suggested) {
  // Raise amounts are street totals. Call first, then raise by a fraction
  // of all chips in play, including that call and folded players' bets.
  const { min, max } = range;
  const toCall = Math.max(0, panel.currentBet - panel.myBet);
  const potAfterCall = panel.totalPot + toCall;
  /** @param {number} fraction */
  const potRaise = (fraction) =>
    panel.currentBet + Math.round(potAfterCall * fraction);
  const presets =
    panel.phase === "preflop" && panel.currentBet <= panel.bigBlind
      ? [
          { label: "Min", raw: min },
          { label: "2.5 BB", raw: Math.round(2.5 * panel.bigBlind) },
          { label: "3 BB", raw: 3 * panel.bigBlind },
          { label: "Max", raw: max },
        ]
      : [
          { label: "Min", raw: min },
          { label: "1/3", raw: potRaise(1 / 3) },
          { label: "1/2", raw: potRaise(1 / 2) },
          { label: "Pot", raw: potRaise(1) },
          { label: "Max", raw: max },
        ];
  return html`
    <div class="bet-presets">
      ${presets.map(
        ({ label, raw }) => html`
          <button
            type="button"
            class="button button--muted button--full-width"
            ?disabled=${raw > max}
            ?data-suggested=${snapToStep(raw, range) === suggested}
            @click=${() => {
              onChange(snapToStep(raw, range));
            }}
          >
            <span class="pixel-label">${label}</span>
          </button>
        `,
      )}
    </div>
  `;
}
