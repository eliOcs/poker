import * as TableLog from "./poker/table-log.js";
import { sendWebSocketJson } from "./ws-json.js";

/**
 * Sends a connection what it has not yet been sent of its table's log: the
 * whole log first, then only the entries added since, as tables log far more
 * often than the log is worth resending.
 * @param {import('ws').WebSocket} ws
 * @param {import('./ws-json.js').ClientConn} conn
 * @param {import('./poker/game.js').Game} game
 */
export function deliverTableLog(ws, conn, game) {
  const lastId = game.tableLog.at(-1)?.id ?? 0;
  if (conn.tableLogCursor === undefined) {
    sendWebSocketJson(ws, conn, { type: "tableLog", entries: game.tableLog });
  } else if (lastId > conn.tableLogCursor) {
    sendWebSocketJson(ws, conn, {
      type: "tableLogEntries",
      entries: TableLog.entriesAfter(game.tableLog, conn.tableLogCursor),
    });
  }
  conn.tableLogCursor = lastId;
}
