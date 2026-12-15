import { html } from "lit";
import { renderModal } from "./modal.js";

import { findOwnSeat } from "./seat-utils.js";
import * as GameModals from "./game-modal-actions.js";

/** @typedef {import("./index.js").Game} Game */

const EMOJIS = [
  "🤣",
  "😍",
  "😘",
  "😏",
  "🤑",
  "😎",
  "🫠",
  "🤨",
  "🙄",
  "🤯",
  "🥶",
  "🥱",
  "🥺",
  "😭",
  "😡",
  "💩",
];

/** @param {Game} game */
export function renderRankingModal(game) {
  if (!game.showRanking) return "";
  return renderModal(
    "Table Ranking",
    () => {
      GameModals.closeRanking(game);
    },
    html`<phg-ranking-panel
      .rankings=${game.game?.rankings ?? []}
      .tournament=${game.game?.tournament}
      .displayBigBlind=${game.displayBigBlind}
    ></phg-ranking-panel>`,
  );
}

/** @param {Game} game */
export function renderHandRankingsModal(game) {
  if (!game.showHandRankings) return "";
  const own = game.game && findOwnSeat(game.game.seats)?.seat;
  const ownSeat = own && !own.folded ? own : undefined;
  return renderModal(
    "Hand Rankings",
    () => {
      GameModals.closeHandRankings(game);
    },
    html`<phg-hand-rankings-panel
      .handName=${ownSeat?.handName}
      .odds=${ownSeat?.riverOdds}
      .potOdds=${ownSeat?.potOdds}
      .displayBigBlind=${game.displayBigBlind}
    ></phg-hand-rankings-panel>`,
  );
}

/** @param {Game} game */
export function renderTournamentLevelsModal(game) {
  if (!game.showTournamentLevels) return "";
  return renderModal(
    "Tournament Levels",
    () => {
      GameModals.closeTournamentLevels(game);
    },
    html`<phg-tournament-levels-panel
      .tournament=${game.game?.tournament}
      .lastRebuyLevel=${game.game?.tournament?.lastRebuyLevel}
    ></phg-tournament-levels-panel>`,
  );
}

/** @param {Game} game */
export function renderEmoteModal(game) {
  if (!game.showEmotePicker) return "";
  return renderModal(
    "Emote",
    () => {
      game.closeEmotePicker();
    },
    html`<div class="emote-grid">
      ${EMOJIS.map(
        (emoji) =>
          html`<button
            type="button"
            @click=${() => {
              game.sendEmote(emoji);
            }}
          >
            ${emoji}
          </button>`,
      )}
    </div>`,
  );
}
