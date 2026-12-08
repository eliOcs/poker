/** @typedef {import('./index.js').Game} Game */

/** @param {Game} game */
export function openSettings(game) {
  game.dispatchEvent(new CustomEvent("open-settings", { bubbles: true }));
}

/** @param {Game} game */
export function openSignIn(game) {
  game.dispatchEvent(new CustomEvent("open-sign-in", { bubbles: true }));
}

/** @param {Game} game */
export function openSignUp(game) {
  game.dispatchEvent(new CustomEvent("open-sign-up", { bubbles: true }));
}

/** @param {Game} game */
export function openRanking(game) {
  if (!game.hasRecordedHands()) return;
  game.showRanking = true;
}

/** @param {Game} game */
export function closeRanking(game) {
  game.showRanking = false;
}

/** @param {Game} game */
export function openHandRankings(game) {
  game.showHandRankings = true;
}

/** @param {Game} game */
export function closeHandRankings(game) {
  game.showHandRankings = false;
}

/** @param {Game} game */
export function openTournamentLevels(game) {
  if (!game.game?.tournament) return;
  game.showTournamentLevels = true;
}

/** @param {Game} game */
export function closeTournamentLevels(game) {
  game.showTournamentLevels = false;
}
