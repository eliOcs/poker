import playerView from "./poker/player-view.js";
import * as Player from "./poker/player.js";
import { sendWebSocketFrame, sendWebSocketJson } from "./ws-json.js";
import { deliverTableLog } from "./table-log-delivery.js";

/**
 * @typedef {import('./user.js').User} UserType
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/game.js').BroadcastMessage} BroadcastMessage
 * @typedef {Exclude<BroadcastMessage, { type: "handEnded" }>} ClientBroadcast
 * @typedef {Extract<BroadcastMessage, { type: "gameState" }>} GameStateBroadcast
 * @typedef {Extract<BroadcastMessage, { type: "social" }>} SocialBroadcast
 * @typedef {Extract<BroadcastMessage, { type: "history" }>} HistoryBroadcast
 * @typedef {Extract<BroadcastMessage, { type: "voice" }>} VoiceBroadcast
 * @typedef {import('./ws-json.js').ClientConn} ClientConn
 * @typedef {{ recipients: number, maxPayloadBytes: number }} BroadcastStats
 * @typedef {import('./mtt-seating.js').PlayerMovedEvent} PlayerMovedEvent
 * @typedef {import('./ws-json.js').TournamentStateMessage} TournamentStateMessage
 * @typedef {{
 *   gameId: string,
 *   msgType: "gameState"|"history"|"social"|"voice",
 *   context?: Record<string, unknown>,
 *   buildFrame: (conn: ClientConn) => string | Uint8Array | undefined
 * }} BroadcastDispatch - buildFrame gives undefined for a client sent nothing
 */

/**
 * @param {Map<string, Game>} games
 * @param {Map<import('ws').WebSocket, ClientConn>} clientConnections
 * @param {{
 *   getTournamentView: (tournamentId: string, playerId: string) => import('./mtt.js').ManagedTournamentView,
 *   findTournamentView: (tournamentId: string, playerId: string) => import('./mtt.js').ManagedTournamentView | undefined,
 * }} tournaments - the first for tournaments being broadcast, which always exist
 */
export function createGameBroadcaster(
  games,
  clientConnections,
  { getTournamentView, findTournamentView },
) {
  /**
   * @param {string} gameId
   * @param {(ws: import('ws').WebSocket, conn: ClientConn) => void} callback
   */
  function forEachGameClient(gameId, callback) {
    for (const [ws, conn] of clientConnections) {
      if (conn.gameId === gameId && ws.readyState === 1) {
        callback(ws, conn);
      }
    }
  }

  /**
   * @param {string} tournamentId
   * @param {(ws: import('ws').WebSocket, conn: ClientConn) => void} callback
   */
  function forEachTournamentClient(tournamentId, callback) {
    for (const [ws, conn] of clientConnections) {
      if (conn.tournamentId === tournamentId && ws.readyState === 1) {
        callback(ws, conn);
      }
    }
  }

  /**
   * @param {string} gameId
   * @param {BroadcastDispatch["buildFrame"]} buildFrame
   * @returns {BroadcastStats}
   */
  function broadcastToGameClients(gameId, buildFrame) {
    const game = games.get(gameId);
    let recipients = 0;
    let maxPayloadBytes = 0;
    forEachGameClient(gameId, (ws, conn) => {
      const frame = buildFrame(conn);
      if (frame !== undefined) {
        const { sent, payloadBytes } = sendWebSocketFrame(ws, conn, frame);
        if (!sent) return;
        recipients += 1;
        maxPayloadBytes = Math.max(maxPayloadBytes, payloadBytes);
      }
      if (game) deliverTableLog(ws, conn, game);
    });
    return { recipients, maxPayloadBytes };
  }

  /**
   * @param {string} tournamentId
   * @param {UserType} user
   * @returns {TournamentStateMessage|undefined}
   */
  function buildTournamentStateMessage(tournamentId, user) {
    const tournament = findTournamentView(tournamentId, user.id);
    if (!tournament) return;
    return { type: "tournamentState", tournament };
  }

  /**
   * @param {GameStateBroadcast} message
   * @returns {BroadcastDispatch}
   */
  function broadcastGameState(message) {
    const game = games.get(message.gameId);
    if (!game) {
      throw new Error(
        `Cannot broadcast gameState: game ${message.gameId} not found`,
      );
    }

    return {
      gameId: message.gameId,
      msgType: "gameState",
      context: { handNumber: game.handNumber },
      buildFrame: (conn) => {
        const player = Player.fromUser(conn.user);
        return JSON.stringify(playerView(game, player));
      },
    };
  }

  /**
   * @param {SocialBroadcast} message
   * @returns {BroadcastDispatch}
   */
  function broadcastSocialAction(message) {
    const { gameId, ...socialAction } = message;
    const handNumber = games.get(gameId)?.handNumber;
    return {
      gameId,
      msgType: "social",
      context: {
        handNumber,
        action: socialAction.action,
        seat: socialAction.seat,
      },
      buildFrame: () => JSON.stringify(socialAction),
    };
  }

  /**
   * @param {HistoryBroadcast} message
   * @returns {BroadcastDispatch}
   */
  function broadcastHistoryUpdate(message) {
    const { gameId, ...historyEvent } = message;
    return {
      gameId,
      msgType: "history",
      context: {
        event: message.event,
        handNumber: message.handNumber,
      },
      buildFrame: () => JSON.stringify(historyEvent),
    };
  }

  /**
   * Everyone at the table but the speaker gets a binary frame: the speaker's
   * seat in its first byte, then the clip as it was recorded.
   * @param {VoiceBroadcast} message
   * @returns {BroadcastDispatch}
   */
  function broadcastVoiceClip(message) {
    const { gameId, seat, speakerId, clip } = message;
    const frame = Buffer.concat([Uint8Array.of(seat), clip]);
    return {
      gameId,
      msgType: "voice",
      buildFrame: (conn) => (conn.user.id === speakerId ? undefined : frame),
    };
  }

  /** @type {{
   *   gameState: (message: GameStateBroadcast) => BroadcastDispatch,
   *   social: (message: SocialBroadcast) => BroadcastDispatch,
   *   history: (message: HistoryBroadcast) => BroadcastDispatch,
   *   voice: (message: VoiceBroadcast) => BroadcastDispatch,
   * }} */
  const handlers = {
    gameState: broadcastGameState,
    social: broadcastSocialAction,
    history: broadcastHistoryUpdate,
    voice: broadcastVoiceClip,
  };

  /**
   * @param {ClientBroadcast} message
   * @returns {BroadcastStats}
   */
  function broadcastGameMessage(message) {
    // Each handler takes the message type it is keyed by.
    const handler =
      /** @type {(message: ClientBroadcast) => BroadcastDispatch} */ (
        handlers[message.type]
      );
    const dispatch = handler(message);
    return broadcastToGameClients(dispatch.gameId, dispatch.buildFrame);
  }

  /** @param {string} gameId */
  function broadcastGameStateMessage(gameId) {
    broadcastGameMessage({ type: "gameState", gameId });
  }

  return {
    broadcastGameMessage,
    broadcastGameStateMessage,
    /**
     * @param {string} tournamentId
     * @param {PlayerMovedEvent[]} [playerMoves]
     */
    broadcastTournamentStateMessage(tournamentId, playerMoves = []) {
      const playerMovesById = new Map(
        playerMoves.map((move) => [move.playerId, move]),
      );
      let recipients = 0;
      let maxPayloadBytes = 0;
      forEachTournamentClient(tournamentId, (ws, conn) => {
        const tournament = getTournamentView(tournamentId, conn.user.id);

        const playerMove = playerMovesById.get(conn.user.id);
        if (playerMove) {
          const moveResult = sendWebSocketJson(ws, conn, {
            type: "playerMoved",
            tournamentId: playerMove.tournamentId,
            tableId: playerMove.tableId,
            tableName: playerMove.tableName,
          });
          if (!moveResult.sent) return;
          maxPayloadBytes = Math.max(maxPayloadBytes, moveResult.payloadBytes);
        }
        const { sent, payloadBytes } = sendWebSocketJson(ws, conn, {
          type: "tournamentState",
          tournament,
        });
        if (!sent) return;
        recipients += 1;
        maxPayloadBytes = Math.max(maxPayloadBytes, payloadBytes);
      });
      return { recipients, maxPayloadBytes };
    },
    buildTournamentStateMessage,
  };
}
