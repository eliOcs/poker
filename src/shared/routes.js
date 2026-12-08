/**
 * Shared URL builders and matchers for live resources and history pages.
 */

/**
 * @typedef {"cash"|"sitngo"|"bots"} TableKind
 * @typedef {"cash"|"sitngo"|"bots"|"mtt"} LiveTableKind
 * @typedef {{ kind: "cash", tableId: string } | { kind: "sitngo", tableId: string } | { kind: "bots", tableId: string } | { kind: "mtt", tournamentId: string, tableId?: undefined } | { kind: "mtt_table", tournamentId: string, tableId: string }} ResourceRoute
 */

const ID_RE = "[a-z0-9]+";

/** @type {RegExp} */
export const LIVE_CASH_ROUTE = new RegExp(`^/cash/(${ID_RE})$`);
/** @type {RegExp} */
export const LIVE_SITNGO_ROUTE = new RegExp(`^/sitngo/(${ID_RE})$`);
/** @type {RegExp} */
export const LIVE_BOTS_ROUTE = new RegExp(`^/learn/bots/(${ID_RE})$`);
/** @type {RegExp} */
export const LIVE_MTT_ROUTE = new RegExp(`^/mtt/(${ID_RE})$`);
/** @type {RegExp} */
export const LIVE_MTT_TABLE_ROUTE = new RegExp(
  `^/mtt/(${ID_RE})/tables/(${ID_RE})$`,
);

/** @type {RegExp} */
export const HISTORY_ROUTE = new RegExp(`^/history/(${ID_RE})(?:/(\\d+))?$`);

/**
 * @overload
 * @param {TableKind} kind
 * @param {string} tableId
 * @returns {string}
 */
/**
 * @overload
 * @param {"mtt"} kind
 * @param {string} tableId
 * @param {string} tournamentId
 * @returns {string}
 */
/**
 * @param {LiveTableKind} kind
 * @param {string} tableId
 * @param {string} [tournamentId]
 * @returns {string}
 */
export function getTablePath(kind, tableId, tournamentId) {
  if (kind === "cash") return `/cash/${tableId}`;
  if (kind === "sitngo") return `/sitngo/${tableId}`;
  if (kind === "bots") return `/learn/bots/${tableId}`;
  const mttId = /** @type {string} */ (tournamentId);
  return `/mtt/${mttId}/tables/${tableId}`;
}

/**
 * @param {string} tournamentId
 * @returns {string}
 */
export function getMttPath(tournamentId) {
  return `/mtt/${tournamentId}`;
}

/**
 * @param {string} tableId
 * @param {number|undefined} [handNumber]
 * @returns {string}
 */
export function getHistoryPath(tableId, handNumber = undefined) {
  const base = `/history/${tableId}`;
  return handNumber === undefined ? base : `${base}/${handNumber}`;
}

/**
 * @param {string} path
 * @param {RegExp} route
 * @param {TableKind} kind
 * @returns {{ kind: TableKind, tableId: string }|undefined}
 */
function matchSingleTableRoute(path, route, kind) {
  const match = path.match(route);
  const tableId = match?.[1];
  if (!tableId) return;
  return { kind, tableId };
}

/**
 * @param {string} path
 * @returns {{ tableId: string, handNumber: number|undefined }|undefined}
 */
function matchGenericHistoryRoute(path) {
  const match = path.match(HISTORY_ROUTE);
  const tableId = match?.[1];
  if (!tableId) return;

  return {
    tableId,
    handNumber: match[2] ? parseInt(match[2], 10) : undefined,
  };
}

/**
 * @param {string} path
 * @param {RegExp} route
 * @returns {{ kind: "mtt_table", tournamentId: string, tableId: string }|undefined}
 */
function matchTournamentTableRoute(path, route) {
  const match = path.match(route);
  const tournamentId = match?.[1];
  const tableId = match?.[2];
  if (!tournamentId || !tableId) return;
  return { kind: "mtt_table", tournamentId, tableId };
}

/**
 * @param {string} path
 * @returns {{ kind: TableKind, tableId: string } | { kind: "mtt", tournamentId: string, tableId?: undefined } | { kind: "mtt_table", tournamentId: string, tableId: string } | undefined}
 */
export function matchLiveRoute(path) {
  const cashRoute = matchSingleTableRoute(path, LIVE_CASH_ROUTE, "cash");
  if (cashRoute) return cashRoute;

  const sitngoRoute = matchSingleTableRoute(path, LIVE_SITNGO_ROUTE, "sitngo");
  if (sitngoRoute) return sitngoRoute;

  const botsRoute = matchSingleTableRoute(path, LIVE_BOTS_ROUTE, "bots");
  if (botsRoute) return botsRoute;

  const mttTableRoute = matchTournamentTableRoute(path, LIVE_MTT_TABLE_ROUTE);
  if (mttTableRoute) return mttTableRoute;

  const mttMatch = path.match(LIVE_MTT_ROUTE);
  const tournamentId = mttMatch?.[1];
  if (tournamentId) {
    return { kind: "mtt", tournamentId };
  }

  return;
}

/**
 * @param {string} path
 * @returns {{ tableId: string, handNumber: number|undefined } | undefined}
 */
export function matchHistoryRoute(path) {
  return matchGenericHistoryRoute(path);
}
