import { getTableTitle, getTournamentMeta } from "../shared/page-meta.js";
import { summarizeTournament } from "../shared/tournament-preview.js";

/**
 * Names the table in the browser tab, as its link preview does: a cash
 * table's stakes, a Sit & Go's buy-in, or a tournament table's name.
 * A table against bots keeps its page's title.
 * @param {{
 *   game?: import("../backend/poker/player-view.js").PlayerView,
 *   gameKind: string,
 *   gameId?: string,
 *   mttTournament?: import("../backend/mtt.js").ManagedTournamentView,
 * }} table
 */
export function titleTabAfterTable({ game, gameKind, gameId, mttTournament }) {
  if (gameKind === "mtt") {
    if (!mttTournament) return;
    const tableName = mttTournament.tables.find(
      (table) => table.tableId === gameId,
    )?.tableName;
    document.title = getTournamentMeta(
      summarizeTournament(mttTournament),
      tableName,
    ).title;
    return;
  }
  if (!game) return;
  if (gameKind === "cash") {
    document.title = getTableTitle({ kind: "cash", stakes: game.blinds });
  } else if (gameKind === "sitngo") {
    // A Sit & Go's view always has its tournament.
    const { buyIn } = /** @type {NonNullable<typeof game.tournament>} */ (
      game.tournament
    );
    document.title = getTableTitle({ kind: "sitngo", buyIn });
  }
}
