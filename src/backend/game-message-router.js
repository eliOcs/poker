/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/game.js').MttGame} MttGame
 * @typedef {import('./poker/game.js').BroadcastHandler} BroadcastHandler
 * @typedef {import('./poker/game.js').BroadcastMessage} BroadcastMessage
 * @typedef {Exclude<BroadcastMessage, { type: "handEnded" }>} ClientMessage
 * @typedef {import('./id.js').Id} Id
 * @typedef {import('./poker/hand-history/index.js').OHHHand} OHHHand
 */

const NO_RECIPIENTS = { recipients: 0, maxPayloadBytes: 0 };

/**
 * @param {{
 *   broadcast: (message: ClientMessage) => ReturnType<BroadcastHandler>,
 *   recordHand: (game: Game, handNumber: number, hand: OHHHand) => Promise<void>,
 *   finishTournamentHand: (game: MttGame) => void,
 *   driveBots: (gameId: Id) => void,
 * }} handlers
 * @returns {BroadcastHandler}
 */
export function createGameMessageRouter({
  broadcast,
  recordHand,
  finishTournamentHand,
  driveBots,
}) {
  return (message) => {
    if (message.type === "handEnded") {
      const { game } = message;
      if (game.kind === "mtt") finishTournamentHand(game);
      void recordHand(game, message.handNumber, message.historyHand);
      return NO_RECIPIENTS;
    }
    // Before the broadcast, so the view already shows what the bots start.
    if (message.type === "gameState") driveBots(message.gameId);
    return broadcast(message);
  };
}
