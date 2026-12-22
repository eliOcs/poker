import { formatCard } from "./cards.js";
import { formatCurrency, formatSignedCurrency } from "./currency.js";
import { getTournamentSpeedPreset } from "./tournament.js";
import { getHistoryPath, matchHistoryRoute, matchLiveRoute } from "./routes.js";
import {
  HELP_ARTICLES,
  HELP_PATH,
  getHelpArticlePath,
} from "./help-articles.js";
import { LEARN_CHAPTERS, getLearnChapterPath } from "./learn-chapters.js";

/**
 * A page with `noindex` belongs to one game or player: search engines keep
 * it out of their results, while link previews still read it.
 * A page without its own image previews with the site's.
 * @typedef {{ path: string, alt: string }} PageImage
 * @typedef {{ title: string, description: string, noindex?: true, image?: PageImage }} PageMeta
 * @typedef {Pick<import('../backend/player-profile.js').PlayerProfile, "id"|"name"|"joinedAt"|"totalHands"|"totalNetWinnings"> & { recentGames: readonly unknown[] }} ProfileSummary
 */

const SITE_NAME = "Pluton Poker";

/** @type {PageMeta} */
const HOME = {
  title: `${SITE_NAME}: play Texas Hold'em with friends online`,
  description:
    "Free online poker for home games. Create a private Texas Hold'em table, share the link and play with friends in real time: cash games, Sit & Go and tournaments. Play money, no signup, no download.",
};

/** @type {Map<string, PageMeta>} */
const STATIC_PAGES = new Map([
  [
    HELP_PATH,
    {
      title: `Help | ${SITE_NAME}`,
      description:
        "How Pluton Poker works: hosting a home game, tournaments, hand histories and more.",
    },
  ],
  ...HELP_ARTICLES.map(
    (article) =>
      /** @type {[string, PageMeta]} */ ([
        getHelpArticlePath(article),
        {
          title: `${article.title} | ${SITE_NAME}`,
          description: article.description,
        },
      ]),
  ),
  [
    "/mtt",
    {
      title: `Poker tournaments with friends | ${SITE_NAME}`,
      description:
        "Run a multi-table Texas Hold'em tournament for your home game, with blind levels, late registration, rebuys and table balancing. Free, play money.",
    },
  ],
  [
    "/learn",
    {
      title: `Learn poker | ${SITE_NAME}`,
      description:
        "Improve your Texas Hold'em: practice preflop decisions with graded feedback, or play a table of bots.",
    },
  ],
  [
    "/learn/preflop",
    {
      title: `Preflop trainer | ${SITE_NAME}`,
      description:
        "Free preflop poker trainer: decide how to play six-handed 100 BB cash-game hands and get graded feedback with the reference ranges.",
    },
  ],
  ...LEARN_CHAPTERS.map(
    (chapter) =>
      /** @type {[string, PageMeta]} */ ([
        getLearnChapterPath(chapter),
        {
          title: `${chapter.title} | ${SITE_NAME}`,
          description: chapter.description,
        },
      ]),
  ),
  [
    "/learn/bots",
    {
      title: `Play poker against bots | ${SITE_NAME}`,
      description: "Play Texas Hold'em against bots, free and with no signup.",
    },
  ],
  [
    "/avatar",
    {
      title: `Avatar maker | ${SITE_NAME}`,
      description:
        "Design the pixel-art avatar you sit at the poker table with.",
    },
  ],
  [
    "/about",
    {
      title: `About | ${SITE_NAME}`,
      description:
        "Why Pluton Poker exists: a free, play-money place to bring the home poker game back, wherever your friends live.",
    },
  ],
  [
    "/release-notes",
    {
      title: `Release notes | ${SITE_NAME}`,
      description: "What's new in Pluton Poker.",
    },
  ],
]);

/** @type {Record<NonNullable<ReturnType<typeof matchLiveRoute>>["kind"], PageMeta>} */
const LIVE_PAGES = {
  cash: {
    title: `Cash game | ${SITE_NAME}`,
    description:
      "You're invited to a Texas Hold'em cash game. Take a seat: free, play money, no signup.",
  },
  sitngo: {
    title: `Sit & Go | ${SITE_NAME}`,
    description:
      "You're invited to a Texas Hold'em Sit & Go tournament. Take a seat: free, play money, no signup.",
  },
  bots: {
    title: `Playing against bots | ${SITE_NAME}`,
    description: "A Texas Hold'em table against bots.",
  },
  mtt: {
    title: `Poker tournament | ${SITE_NAME}`,
    description:
      "You're invited to a Texas Hold'em tournament. Register and play: free, play money.",
  },
  mtt_table: {
    title: `Poker tournament | ${SITE_NAME}`,
    description: "A table of a Texas Hold'em tournament on Pluton Poker.",
  },
};

/** @type {PageMeta} */
const HISTORY = {
  title: `Hand history | ${SITE_NAME}`,
  description: "Replay the hands played at a Pluton Poker table.",
};

/** @type {PageMeta} */
const PLAYER_PROFILE = {
  title: `Player profile | ${SITE_NAME}`,
  description: "A player's games and results on Pluton Poker.",
};

/**
 * The title and description a page shows in the browser, in search results
 * and in link previews.
 * @param {string} path
 * @returns {PageMeta}
 */
export function getPageMeta(path) {
  const liveRoute = matchLiveRoute(path);
  if (liveRoute) return { ...LIVE_PAGES[liveRoute.kind], noindex: true };
  if (matchHistoryRoute(path)) return { ...HISTORY, noindex: true };
  if (path.startsWith("/players/")) return { ...PLAYER_PROFILE, noindex: true };
  return STATIC_PAGES.get(path) ?? HOME;
}

/**
 * A profile's title and description name the player and sum up their results.
 * @param {ProfileSummary} profile
 * @returns {PageMeta}
 */
export function getPlayerProfileMeta(profile) {
  const since = `Playing since ${formatMonth(profile.joinedAt)}.`;
  return {
    noindex: true,
    image: {
      path: `/players/${profile.id}/preview.png`,
      alt: `${profile.name}'s avatar and poker results`,
    },
    title: `${profile.name}'s poker profile | ${SITE_NAME}`,
    description:
      profile.totalHands === 0
        ? `${profile.name} plays Texas Hold'em with friends on ${SITE_NAME}. ${since}`
        : `${profile.name} has played ${countOf(profile.totalHands, "hand")} in ${countOf(profile.recentGames.length, "game")} on ${SITE_NAME}, ${formatSignedCurrency(profile.totalNetWinnings)} in play money. ${since}`,
  };
}

/**
 * A hand's title and description name who won what, and with which cards,
 * so a shared hand reads like the story of the hand.
 * @param {import("./hand-preview.js").HandPreview} hand
 * @returns {PageMeta}
 */
export function getHandMeta(hand) {
  const winners = hand.winners;
  const names = new Intl.ListFormat("en-US").format(
    winners.map((winner) => winner.name),
  );
  const won = formatCurrency(
    winners.reduce((total, winner) => total + winner.won, 0),
  );
  const result = `${names} ${winners.length === 1 ? "wins" : "win"} ${won}`;
  const handRanks = new Set(winners.map((winner) => winner.handRank));
  const [handRank] = handRanks;
  const how =
    handRanks.size > 1
      ? ""
      : handRank === undefined
        ? " when everyone else folds"
        : ` with ${handRank}`;
  const board =
    hand.board.length === 0
      ? " before the flop."
      : `. Board: ${formatCards(hand.board)}.`;
  const shown =
    hand.shown.length === 0
      ? ""
      : ` Shown: ${hand.shown.map(({ name, cards }) => `${name} ${formatCards(cards)}`).join(", ")}.`;
  return {
    noindex: true,
    image: {
      path: `${getHistoryPath(hand.tableId, hand.handNumber)}/preview.png`,
      alt: `${result}: their cards and the board`,
    },
    title: `Hand #${hand.handNumber}: ${result} | ${SITE_NAME}`,
    description: `${result}${how}${board}${shown} Replay the hand on ${SITE_NAME}.`,
  };
}

/**
 * A tournament's title names it; its description tells how it is played
 * and how far it has got, from registration to its winner.
 * @param {import("./tournament-preview.js").TournamentPreview} tournament
 * @param {string} [tableName] - for a link to one of its tables
 * @returns {PageMeta}
 */
export function getTournamentMeta(tournament, tableName) {
  const host = tournament.ownerName ? `${tournament.ownerName}'s` : "A";
  const rebuys =
    tournament.maxRebuys === 0
      ? "no rebuys"
      : `up to ${countOf(tournament.maxRebuys, "rebuy")}`;
  const format = `${host} Texas Hold'em tournament: ${formatCurrency(tournament.buyIn)} buy-in, ${tournament.tableSize}-max, ${getTournamentSpeedPreset(tournament.speed).label}, ${rebuys}.`;
  const name = tableName ? `${tableName}, ${tournament.name}` : tournament.name;
  return {
    noindex: true,
    title: `${name} | ${SITE_NAME}`,
    description: `${format} ${describeTournamentProgress(tournament)}`,
  };
}

/** @param {import("./tournament-preview.js").TournamentPreview} tournament */
function describeTournamentProgress(tournament) {
  const prizePool = `${formatCurrency(tournament.prizePool)} prize pool`;
  if (tournament.status === "finished") {
    return `${tournament.winner} won the ${prizePool} against ${countOf(tournament.entrants - 1, "player")}.`;
  }
  if (tournament.status === "registration") {
    return `${countOf(tournament.entrants, "player")} registered so far. Register and play: free, play money.`;
  }
  const late = tournament.lateRegistration ? " Late registration is open." : "";
  return `Playing now: ${tournament.playersLeft} of ${countOf(tournament.entrants, "player")} left, ${prizePool}.${late}`;
}

/**
 * @typedef {import("../backend/table-summary.js").TableSummary} TableSummary
 * @typedef {Pick<import("../backend/table-summary.js").CashTableSummary, "kind" | "stakes"> | Pick<import("../backend/table-summary.js").SitAndGoSummary, "kind" | "buyIn">} TableStakes
 */

const TAKE_A_SEAT = "Take a seat: free, play money, no signup.";

/**
 * A table's title names what does not change while it plays: its stakes,
 * or its buy-in.
 * @param {TableStakes} table
 */
export function getTableTitle(table) {
  const game =
    table.kind === "cash"
      ? `${formatCurrency(table.stakes.small)}/${formatCurrency(table.stakes.big)} cash game`
      : `${formatCurrency(table.buyIn)} Sit & Go`;
  return `${game} | ${SITE_NAME}`;
}

/**
 * A table's description tells how it is played and who is in it.
 * @param {TableSummary} table
 * @returns {PageMeta}
 */
export function getTableMeta(table) {
  const format =
    table.kind === "cash"
      ? `A ${formatCurrency(table.stakes.small)}/${formatCurrency(table.stakes.big)} Texas Hold'em cash game, ${table.seats}-max.`
      : `A ${formatCurrency(table.buyIn)} Texas Hold'em Sit & Go for ${table.seats} players, ${getTournamentSpeedPreset(table.speed).label}.`;
  return {
    noindex: true,
    title: getTableTitle(table),
    description: `${format} ${describeTableSeats(table)}`,
  };
}

/** @param {TableSummary} table */
function describeTableSeats(table) {
  if (table.kind === "sitngo" && table.status !== "waiting") {
    return describeSitAndGoProgress(table);
  }
  const open = table.seats - table.players.length;
  if (table.players.length === 0) return `Every seat is open. ${TAKE_A_SEAT}`;
  const names = new Intl.ListFormat("en-US").format(table.players);
  const verb = table.players.length === 1 ? "is" : "are";
  const where = table.kind === "cash" ? "playing" : "in";
  if (open === 0) return `${names} ${verb} ${where}, every seat taken.`;
  return `${names} ${verb} ${where}, ${countOf(open, "seat")} open. ${TAKE_A_SEAT}`;
}

/** @param {import("../backend/table-summary.js").SitAndGoSummary} sitAndGo */
function describeSitAndGoProgress(sitAndGo) {
  const others = countOf(sitAndGo.players.length - 1, "player");
  return sitAndGo.status === "finished"
    ? `${sitAndGo.winner} won against ${others}.`
    : `Playing now: ${sitAndGo.playersLeft} of ${countOf(sitAndGo.players.length, "player")} left.`;
}

/**
 * @typedef {import("../backend/table-history-summary.js").TableHistory} TableHistory
 */

/**
 * A table's hand history is named after the game it was.
 * @param {TableHistory} history
 * @returns {PageMeta}
 */
export function getTableHistoryMeta(history) {
  const players = listPlayers(history.players);
  const date = new Date(history.startedAt).toLocaleDateString("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  });
  const hands = countOf(history.handCount, "hand");
  const [game, played] = describeHistoryGame(history, hands, players);
  return {
    noindex: true,
    title: `Hand history: ${game} | ${SITE_NAME}`,
    description: `${played}, from ${date}. Replay every hand on ${SITE_NAME}.`,
  };
}

/**
 * @param {TableHistory} history
 * @param {string} hands
 * @param {string} players
 * @returns {[game: string, played: string]}
 */
function describeHistoryGame(history, hands, players) {
  switch (history.kind) {
    case "cash": {
      const stakes = `${formatCurrency(history.stakes.small)}/${formatCurrency(history.stakes.big)}`;
      return [
        `${stakes} cash game`,
        `${hands} of a ${history.seats}-max ${stakes} Texas Hold'em cash game with ${players}`,
      ];
    }
    case "sitngo": {
      const buyIn = formatCurrency(history.buyIn);
      return [
        `${buyIn} Sit & Go`,
        `${hands} of a ${buyIn} Texas Hold'em Sit & Go for ${history.seats} players with ${players}`,
      ];
    }
    case "mtt":
      return [
        `${history.tableName}, ${history.tournamentName}`,
        `${hands} at ${history.tableName} of ${history.tournamentName}, a ${formatCurrency(history.buyIn)} Texas Hold'em tournament, with ${players}`,
      ];
    case "bots":
      return [
        "Texas Hold'em against bots",
        `${hands} ${history.learner ?? "a guest"} played against bots`,
      ];
  }
}

const LISTED_PLAYERS = 4;

/**
 * Names the first few players and counts the rest.
 * @param {string[]} names
 */
function listPlayers(names) {
  const rest = names.length - LISTED_PLAYERS;
  const listed =
    rest > 1 ? [...names.slice(0, LISTED_PLAYERS), `${rest} others`] : names;
  return new Intl.ListFormat("en-US").format(listed);
}

/** @param {import("./hand-preview.js").Card[]} cards */
function formatCards(cards) {
  return cards.map(formatCard).join(" ");
}

/**
 * @param {number} count
 * @param {string} noun
 */
function countOf(count, noun) {
  return `${new Intl.NumberFormat("en-US").format(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/** @param {string} isoDate */
function formatMonth(isoDate) {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(isoDate));
}
