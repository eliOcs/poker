import * as logger from "./logger.js";
import { getSessionPlayerLogContext } from "./logger.js";

export const MAX_WEBSOCKET_BUFFERED_BYTES = 256 * 1024;

/**
 * @typedef {{ user: import('./user.js').User, gameId?: string, tournamentId?: string, tableLogCursor?: number }} ClientConn
 * @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex
 * @typedef {{ type: "tournamentState", tournament: import('./mtt.js').ManagedTournamentView }} TournamentStateMessage
 * @typedef {{ type: "playerMoved", tournamentId: string, tableId: string, tableName: string }} PlayerMovedMessage
 * @typedef {{ type: "social", action: "chat", seat: SeatIndex, message: string } | { type: "social", action: "emote", seat: SeatIndex, emoji: string }} SocialMessage
 * @typedef {{ type: "history", event: "handRecorded", handNumber: number }} HistoryMessage
 * @typedef {{ type: "tableLog", entries: import('./poker/table-log.js').TableLogEntry[] } | { type: "tableLogEntries", entries: import('./poker/table-log.js').TableLogEntry[] }} TableLogMessage
 * @typedef {{ type: "pong", pingId?: string }} PongMessage
 * @typedef {{ type: "actionResult", actionId: string, accepted: true }} ActionResultMessage
 * @typedef {{ error: { message: string } } | { type: "actionResult", actionId: string, accepted: false, error: { message: string } }} ActionErrorMessage
 * @typedef {import('./poker/player-view.js').PlayerView | TournamentStateMessage | PlayerMovedMessage | SocialMessage | HistoryMessage | TableLogMessage | PongMessage | ActionResultMessage | ActionErrorMessage} ServerMessage
 */

/**
 * Builds the game and player context for a WebSocket connection's logs.
 * @param {ClientConn} conn
 */
export function getConnectionLogContext(conn) {
  return {
    game: {
      tableId: conn.gameId,
      ...(conn.tournamentId && { tournamentId: conn.tournamentId }),
    },
    ...getSessionPlayerLogContext(conn.user),
  };
}

/**
 * Sends JSON over a WebSocket unless the client has stopped draining data.
 * @param {import("ws").WebSocket} ws
 * @param {ClientConn} conn
 * @param {ServerMessage} data
 * @returns {{ sent: boolean, payloadBytes: number }}
 */
export function sendWebSocketJson(ws, conn, data) {
  return sendWebSocketFrame(ws, conn, JSON.stringify(data));
}

/**
 * Sends a text or binary frame unless the client has stopped draining data.
 * @param {import("ws").WebSocket} ws
 * @param {ClientConn} conn
 * @param {string | Uint8Array} payload - bytes go as a binary frame
 * @returns {{ sent: boolean, payloadBytes: number }}
 */
export function sendWebSocketFrame(ws, conn, payload) {
  const payloadBytes = Buffer.byteLength(payload);
  if (ws.bufferedAmount + payloadBytes > MAX_WEBSOCKET_BUFFERED_BYTES) {
    logger.warn("ws send buffer exceeded", {
      ...getConnectionLogContext(conn),
      websocket: {
        bufferedBytes: ws.bufferedAmount,
        payloadBytes,
        maxBufferedBytes: MAX_WEBSOCKET_BUFFERED_BYTES,
      },
    });
    ws.terminate();
    return { sent: false, payloadBytes };
  }

  ws.send(payload);
  return { sent: true, payloadBytes };
}
