import * as Game from "./game.js";
import * as Seat from "./seat.js";
import * as Actions from "./actions.js";
import { findSeatIndex, seatIndex } from "./seat-index.js";
import { addSafeCents } from "./hand-history/contributions.js";
import { placeBusts } from "./place-busts.js";
import { readRecordedHands, readTournamentSummary } from "./hand-history/io.js";
import * as Tournament from "../../shared/tournament.js";
import { findBot, isBotTableHand } from "../bot-roster.js";

/**
 * @typedef {import('../id.js').Id} Id
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./game.js').Game} PokerGame
 * @typedef {import('./game.js').CashGame} CashGame
 * @typedef {import('./game.js').ActiveSitAndGoGame} ActiveSitAndGoGame
 * @typedef {import('./seat.js').Seat} PokerSeat
 * @typedef {import('./hand-history/parse.js').ParsedRecordedHand} ParsedRecordedHand
 * @typedef {import('./hand-history/parse.js').ParsedSitAndGoInfo} ParsedSitAndGoInfo
 */

/**
 * @typedef {object} OTSFinish
 * @property {string} player_name
 * @property {number} finish_position
 */

/**
 * @typedef {object} OTSSummary
 * @property {number} [buyin_amount]
 * @property {number} [initial_stack]
 * @property {string} [start_date_utc]
 * @property {OTSFinish[]} [tournament_finishes_and_winnings]
 */

/**
 * @typedef {object} RecoveredSeatState
 * @property {Id} playerId
 * @property {string} [name]
 * @property {Cents} stack
 * @property {Cents} totalBuyIn
 * @property {number} handsPlayed
 * @property {number} [bustedPosition] - Where a tournament player who lost their last chips finished
 */

/**
 * @typedef {object} RecoveryTracker
 * @property {Map<number, RecoveredSeatState>} seatsByIndex
 * @property {Map<Id, number>} seatByPlayerId
 * @property {Map<Id, Cents>} buyInByPlayer
 * @property {Map<Id, number>} bustedPositionByPlayer
 * @property {Map<Id, number>} handsPlayedByPlayer
 */

/**
 * @param {Map<Id, Cents>} map
 * @param {Id} key
 * @param {Cents} delta
 */
function addToMapValue(map, key, delta) {
  map.set(key, (map.get(key) ?? 0) + delta);
}

/**
 * @param {ParsedRecordedHand["players"]} players
 * @returns {Map<Id, Cents>}
 */
function createStartingStacks(players = []) {
  /** @type {Map<Id, Cents>} */
  const stacks = new Map();
  for (const player of players) {
    stacks.set(player.id, player.starting_stack);
  }
  return stacks;
}

/**
 * @param {ParsedRecordedHand["pots"]} pots
 * @returns {Map<Id, Cents>}
 */
function collectWinnings(pots = []) {
  /** @type {Map<Id, Cents>} */
  const winnings = new Map();
  for (const pot of pots) {
    for (const win of pot.player_wins) {
      addToMapValue(winnings, win.player_id, win.win_amount);
    }
  }
  return winnings;
}

/**
 * @param {ParsedRecordedHand} hand
 * @param {Id} playerId
 * @returns {Cents}
 */
function calculateHandNetCents(hand, playerId) {
  const contributed = hand.contributions.get(playerId) ?? 0;
  const won = collectWinnings(hand.pots).get(playerId) ?? 0;
  return won - contributed;
}

/**
 * @param {Map<Id, Cents>} startingStacks
 * @param {Map<Id, Cents>} contributions
 * @param {Map<Id, Cents>} winnings
 * @returns {Map<Id, Cents>}
 */
function buildEndingStacks(startingStacks, contributions, winnings) {
  /** @type {Map<Id, Cents>} */
  const endingStacks = new Map();
  for (const [playerId, startingStack] of startingStacks) {
    const endingStack =
      startingStack -
      (contributions.get(playerId) ?? 0) +
      (winnings.get(playerId) ?? 0);
    endingStacks.set(playerId, Math.max(0, endingStack));
  }
  return endingStacks;
}

/**
 * Calculates each player's ending stack for one hand.
 *
 * @param {ParsedRecordedHand} hand
 * @returns {Map<Id, Cents>} playerId -> ending stack in cents
 */
function calculateEndingStacksForHand(hand) {
  const startingStacks = createStartingStacks(hand.players);
  const winnings = collectWinnings(hand.pots);
  return buildEndingStacks(startingStacks, hand.contributions, winnings);
}

/**
 * @returns {RecoveryTracker}
 */
function createRecoveryTracker() {
  return {
    seatsByIndex: new Map(),
    seatByPlayerId: new Map(),
    buyInByPlayer: new Map(),
    bustedPositionByPlayer: new Map(),
    handsPlayedByPlayer: new Map(),
  };
}

/**
 * @param {RecoveryTracker} tracker
 * @param {ParsedRecordedHand["players"][number]} player
 * @returns {Cents}
 */
function countBuyIn(tracker, player) {
  const firstDealtIn =
    !player.is_sitting_out && !tracker.handsPlayedByPlayer.get(player.id);
  if (firstDealtIn || !tracker.buyInByPlayer.has(player.id)) {
    tracker.buyInByPlayer.set(player.id, player.starting_stack);
  }
  return /** @type {Cents} */ (tracker.buyInByPlayer.get(player.id));
}

/**
 * @param {RecoveryTracker} tracker
 * @param {ParsedRecordedHand["players"][number]} player
 * @returns {number} the hands the player has been dealt into so far
 */
function countHandPlayed(tracker, player) {
  const handsPlayed =
    (tracker.handsPlayedByPlayer.get(player.id) ?? 0) +
    (player.is_sitting_out ? 0 : 1);
  tracker.handsPlayedByPlayer.set(player.id, handsPlayed);
  return handsPlayed;
}

/**
 * @param {RecoveryTracker} tracker
 * @param {Id} playerId
 * @param {number} seatIndex
 */
function clearPreviousSeatIfMoved(tracker, playerId, seatIndex) {
  const previousSeat = tracker.seatByPlayerId.get(playerId);
  if (previousSeat !== undefined && previousSeat !== seatIndex) {
    tracker.seatsByIndex.delete(previousSeat);
  }
}

/**
 * @param {RecoveryTracker} tracker
 * @param {Id} playerId
 * @param {number} seatIndex
 */
function clearSeatIfReplaced(tracker, playerId, seatIndex) {
  const occupant = tracker.seatsByIndex.get(seatIndex);
  if (occupant && occupant.playerId !== playerId) {
    tracker.seatByPlayerId.delete(occupant.playerId);
  }
}

/**
 * @param {RecoveryTracker} tracker
 * @param {ParsedRecordedHand["players"][number]} player
 * @param {Map<Id, Cents>} endingStacks
 */
function upsertRecoveredSeat(tracker, player, endingStacks) {
  const playerId = player.id;

  clearPreviousSeatIfMoved(tracker, playerId, player.seat);
  clearSeatIfReplaced(tracker, playerId, player.seat);
  const totalBuyIn = countBuyIn(tracker, player);
  const bustedPosition = tracker.bustedPositionByPlayer.get(playerId);

  /** @type {RecoveredSeatState} */
  const recovered = {
    playerId,
    stack: /** @type {Cents} */ (endingStacks.get(playerId)),
    totalBuyIn,
    handsPlayed: countHandPlayed(tracker, player),
    ...(bustedPosition === undefined ? {} : { bustedPosition }),
  };
  const playerName = player.name ?? undefined;
  if (playerName !== undefined) {
    recovered.name = playerName;
  }
  tracker.seatsByIndex.set(player.seat, recovered);
  tracker.seatByPlayerId.set(playerId, player.seat);
}

/**
 * @param {RecoveryTracker} tracker
 * @param {ParsedRecordedHand} hand
 */
function placeBustedSeats(tracker, hand) {
  const startingStacks = new Map(
    hand.players.map((player) => [player.id, player.starting_stack]),
  );
  const contenders = [...tracker.seatsByIndex.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, seat]) => ({
      ...seat,
      startingStack: startingStacks.get(seat.playerId) ?? seat.stack,
      seat,
    }));
  for (const { contender, position } of placeBusts(contenders)) {
    contender.seat.bustedPosition = position;
    tracker.bustedPositionByPlayer.set(contender.playerId, position);
  }
}

/**
 * @param {ParsedRecordedHand[]} hands
 * @param {boolean} placesBusts
 * @returns {Map<number, RecoveredSeatState>}
 */
function buildRecoveredSeatStates(hands, placesBusts) {
  const tracker = createRecoveryTracker();

  for (const hand of hands) {
    const endingStacks = calculateEndingStacksForHand(hand);
    for (const player of hand.players) {
      upsertRecoveredSeat(tracker, player, endingStacks);
    }
    if (placesBusts) placeBustedSeats(tracker, hand);
  }

  return tracker.seatsByIndex;
}

/**
 * @param {number} seatCount
 * @param {import('./seat-index.js').SeatIndex} dealerSeat
 * @returns {import('./seat-index.js').SeatIndex}
 */
function getRecordedButton(seatCount, dealerSeat) {
  return seatIndex(dealerSeat % seatCount);
}

/**
 * @param {ParsedRecordedHand} hand
 * @returns {{ ante: Cents, small: Cents, big: Cents }}
 */
function getBlindsFromHand(hand) {
  return {
    ante: hand.ante_amount,
    small: hand.small_blind_amount,
    big: hand.big_blind_amount,
  };
}

/**
 * @param {{ ante: Cents, small: Cents, big: Cents }} blinds
 * @returns {number}
 */
function getTournamentLevelFromBlinds(blinds, blindLevels) {
  const level = blindLevels.find(
    (entry) =>
      entry.ante === blinds.ante &&
      entry.small === blinds.small &&
      entry.big === blinds.big,
  );
  if (!level) {
    throw new Error(
      `Sit & Go blind schedule does not contain ${blinds.small}/${blinds.big}`,
    );
  }
  return level.level;
}

/**
 * @param {ParsedSitAndGoInfo} tournamentInfo
 * @returns {number|undefined}
 */
function getLegacyTournamentDuration(tournamentInfo) {
  const { type: speed, round_time: roundTime } = tournamentInfo.speed;
  const currentRoundTime =
    Tournament.getTournamentSpeedPreset(speed).levelDurationMinutes;
  if (roundTime === currentRoundTime) return;
  if (speed === "turbo") return 60;
  if (speed === "semi-turbo") return 120;
  return 180;
}

/**
 * @param {PokerGame} game
 * @param {OTSSummary|void} summary
 * @returns {number|undefined}
 */
function getWinnerSeatIndex(game, summary) {
  const winnerName = summary?.tournament_finishes_and_winnings?.find(
    (finish) => finish.finish_position === 1,
  )?.player_name;

  if (winnerName) {
    const byId = findSeatIndex(
      game.seats,
      (seat) => !seat.empty && seat.player.id === winnerName,
    );
    if (byId !== undefined) return byId;
  }

  const playersWithChips = game.seats.reduce((indices, seat, index) => {
    if (!seat.empty && seat.stack > 0) {
      indices.push(index);
    }
    return indices;
  }, /** @type {number[]} */ ([]));

  return playersWithChips.length === 1
    ? /** @type {number} */ (playersWithChips[0])
    : undefined;
}

/**
 * @param {PokerGame} game
 * @param {Map<number, RecoveredSeatState>} recoveredSeats
 * @param {ParsedRecordedHand["players"]} lastHandPlayers
 * @param {boolean} isTournament
 */
function applyRecoveredSeats(
  game,
  recoveredSeats,
  lastHandPlayers,
  isTournament,
) {
  const isFullRoster = lastHandPlayers.some(
    (player) => player.is_sitting_out !== undefined,
  );
  const playersAtTable = new Set(lastHandPlayers.map(({ id }) => id));
  const playersInLastHand = new Set(
    lastHandPlayers
      .filter((player) => !player.is_sitting_out)
      .map((player) => player.id),
  );
  for (let i = 0; i < game.seats.length; i += 1) {
    const recoveredSeat = recoveredSeats.get(i);
    if (!recoveredSeat) continue;
    if (isFullRoster && !playersAtTable.has(recoveredSeat.playerId)) continue;

    const occupied = Seat.occupied(
      { id: recoveredSeat.playerId, name: recoveredSeat.name },
      recoveredSeat.stack,
    );
    occupied.totalBuyIn = isTournament ? 0 : recoveredSeat.totalBuyIn;
    occupied.handsPlayed = recoveredSeat.handsPlayed;
    occupied.disconnected = true;
    occupied.sittingOut =
      occupied.stack <= 0 || !playersInLastHand.has(recoveredSeat.playerId);
    if (isTournament && recoveredSeat.bustedPosition !== undefined) {
      occupied.bustedPosition = recoveredSeat.bustedPosition;
    }

    game.seats[i] = occupied;
  }
}

/**
 * @typedef {{ game: CashGame, isTournament: false, finalize: () => void }
 *   | { game: ActiveSitAndGoGame, isTournament: true, finalize: () => void }} RecoveredGameShell
 */

/**
 * @param {string} gameId
 * @param {ParsedRecordedHand} lastHand
 * @param {OTSSummary|void} summary
 * @returns {RecoveredGameShell}
 */
function createGameShell(gameId, lastHand, summary) {
  const tableSize = lastHand.table_size;
  const blinds = getBlindsFromHand(lastHand);
  const tournamentInfo = lastHand.tournament_info;
  const isTournament = Boolean(
    lastHand.tournament ?? tournamentInfo ?? summary,
  );

  if (isTournament) {
    if (tournamentInfo?.type !== "SnG") {
      throw new Error("expected Sit & Go tournament metadata");
    }
    const game = Game.createTournament({
      seats: tableSize,
      buyIn: tournamentInfo.buyin_amount,
      speed: tournamentInfo.speed.type,
      durationMinutes: getLegacyTournamentDuration(tournamentInfo),
    });
    game.id = gameId;
    game.handNumber = lastHand.handNumber;
    game.blinds = blinds;
    return {
      game,
      isTournament: true,
      finalize: () => {
        applyTournamentState(game, tournamentInfo, summary, blinds);
      },
    };
  }

  const game = Game.create({ seats: tableSize, blinds });
  game.id = gameId;
  game.handNumber = lastHand.handNumber;
  game.blinds = blinds;
  return {
    game,
    isTournament: false,
    finalize: () => {},
  };
}

/**
 * @param {ActiveSitAndGoGame} game
 * @param {ParsedSitAndGoInfo} tournamentInfo
 * @param {OTSSummary|void} summary
 * @param {{ ante: Cents, small: Cents, big: Cents }} blinds
 */
function applyTournamentState(game, tournamentInfo, summary, blinds) {
  game.tournament.startTime = tournamentInfo.start_date_utc;
  game.tournament.initialStack = tournamentInfo.initial_stack;
  game.tournament.level = getTournamentLevelFromBlinds(
    blinds,
    game.tournament.blindLevels,
  );
  game.tournament.levelTicks = 0;
  game.tournament.onBreak = false;
  game.tournament.pendingBreak = false;
  game.tournament.breakTicks = 0;
  const winner = getWinnerSeatIndex(game, summary);
  if (winner !== undefined) {
    game.tournament.winner = winner;
  } else {
    delete game.tournament.winner;
  }
}

/**
 * @param {string} gameId
 * @param {ParsedRecordedHand[]} hands
 * @param {ParsedRecordedHand} lastHand
 * @returns {PokerGame}
 */
function rebuildBotTable(gameId, hands, lastHand) {
  const blinds = getBlindsFromHand(lastHand);
  const game = Game.create({
    kind: "bots",
    seats: lastHand.table_size,
    blinds,
    tableName: lastHand.table_name,
  });
  game.id = gameId;
  game.handNumber = lastHand.handNumber;

  for (const { id, seat, name, starting_stack } of lastHand.players) {
    const bot = findBot(id);
    const played = hands.filter((hand) =>
      hand.players.some((player) => player.id === id),
    );
    const net = played.reduce(
      (total, hand) =>
        addSafeCents(
          total,
          calculateHandNetCents(hand, id),
          `session net for ${id}`,
        ),
      0,
    );
    const endingStack = starting_stack + calculateHandNetCents(lastHand, id);
    const totalBuyIn = addSafeCents(
      endingStack,
      -net,
      `total buy-in for ${id}`,
    );
    game.seats[seat] = {
      ...Seat.occupied(
        bot ? { ...bot.player } : { id, name: name ?? undefined },
        endingStack,
      ),
      totalBuyIn,
      handsPlayed: played.length,
      disconnected: !bot,
    };
  }

  Actions.topUpShortBotTableSeats(game);
  game.button = getRecordedButton(game.seats.length, lastHand.dealer_seat);
  Actions.start(game);
  return game;
}

/**
 * Rebuilds a game from parsed hand history.
 *
 * @param {string} gameId
 * @param {ParsedRecordedHand[]} hands
 * @param {OTSSummary} [summary]
 * @returns {PokerGame}
 */
export function rebuildGameFromHistory(gameId, hands, summary) {
  const lastHand = /** @type {ParsedRecordedHand} */ (hands[hands.length - 1]);
  if (isBotTableHand(lastHand)) return rebuildBotTable(gameId, hands, lastHand);
  const shell = createGameShell(gameId, lastHand, summary);
  const recoveredSeats = buildRecoveredSeatStates(
    hands,
    shell.isTournament && !summary,
  );
  applyRecoveredSeats(
    shell.game,
    recoveredSeats,
    lastHand.players,
    shell.isTournament,
  );
  shell.game.button = getRecordedButton(
    shell.game.seats.length,
    lastHand.dealer_seat,
  );
  shell.finalize();

  return shell.game;
}

/**
 * Loads and rebuilds a missing game from hand history files.
 *
 * @param {string} gameId
 * @returns {Promise<PokerGame|undefined>}
 */
export async function recoverGameFromHistory(gameId) {
  const hands = await readRecordedHands(gameId);
  if (hands.length === 0) return;

  const summary = await readTournamentSummary(gameId);
  return rebuildGameFromHistory(gameId, hands, summary);
}
