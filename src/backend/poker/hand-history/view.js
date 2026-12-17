import {
  buildContributionsByPlayer,
  calculateNetResult,
} from "./contributions.js";
import { toCents } from "./to-cents.js";
import HandRankings from "../hand-rankings.js";
import { toSeatNumber } from "../seat-index.js";
import { HIDDEN } from "../deck.js";

/**
 * @typedef {import('../types.js').Cents} Cents
 * @typedef {import('../deck.js').Card} Card
 * @typedef {import('./index.js').OHHHand} OHHHand
 * @typedef {"Post SB" | "Post BB" | "Post Ante" | "Check" | "Call" | "Bet" | "Raise" | "Fold" | "Shows Cards" | "Mucks Cards"} HistoryLastAction
 */

/**
 * @typedef {object} HandAction
 * @property {number} action_number
 * @property {string} player_id
 * @property {string} action
 * @property {Cents} [amount]
 * @property {boolean} [is_allin]
 * @property {DealtCards} [cards]
 */

/** @typedef {(Card | typeof HIDDEN)[]} DealtCards */

/**
 * @typedef {object} HandRound
 * @property {number} id
 * @property {import('./replay.js').ReplayStreet} street
 * @property {Card[]} [cards]
 * @property {HandAction[]} actions
 */

/**
 * @typedef {object} HandPlayer
 * @property {string} id
 * @property {import('../seat-index.js').SeatIndex} seat
 * @property {string|null} name
 * @property {Cents} starting_stack
 * @property {boolean} [is_sitting_out]
 */

/**
 * @typedef {object} HandPot
 * @property {number} number
 * @property {Cents} amount
 * @property {string|null} winning_hand
 * @property {Card[]|undefined} [winning_cards]
 * @property {Array<{ player_id: string, win_amount: Cents, contributed_rake: number }>} player_wins
 */

/**
 * Hand data filtered for a player's view (output of filterHandForPlayer)
 * @typedef {object} FilteredHand
 * @property {string} spec_version
 * @property {string} site_name
 * @property {string} game_number
 * @property {string} start_date_utc
 * @property {string} game_type
 * @property {{ bet_type: string }} bet_limit
 * @property {number} table_size
 * @property {import('../seat-index.js').SeatIndex} dealer_seat
 * @property {Cents} small_blind_amount
 * @property {Cents} big_blind_amount
 * @property {Cents} ante_amount
 * @property {HandPlayer[]} players
 * @property {HandRound[]} rounds
 * @property {HandPot[]} pots
 */

/**
 * Hand summary for the hand list
 * @typedef {object} HandSummary
 * @property {string} game_number
 * @property {number} hand_number
 * @property {DealtCards} hole_cards
 * @property {Cents} pot
 * @property {boolean} is_winner
 * @property {boolean} was_dealt - Whether the player was dealt cards in this hand
 * @property {Cents} net_result - Net gain/loss (positive = won, negative = lost)
 * @property {DealtCards} winner_hole_cards - Winner's hole cards, hidden unless shown
 */

/**
 * @typedef {object} HistoryEmptySeat
 * @property {true} empty
 */

/**
 * @typedef {object} HistoryOccupiedSeatBase
 * @property {false} empty
 * @property {{ id: string, name: string }} player
 * @property {Cents} stack
 * @property {Cents} [bet]
 * @property {DealtCards} cards
 * @property {HistoryLastAction} [lastAction]
 * @property {Cents} [handResult]
 * @property {boolean} [isWinner] - True if the player won a pot from others
 * @property {string} [handRank]
 * @property {Card[]} [winningCards]
 * @property {boolean} isCurrentPlayer
 * @property {boolean} folded
 * @property {boolean} allIn
 * @property {boolean} disconnected
 * @property {boolean} isActing
 */

/**
 * How the hand ended for a seat. Players sitting out have no outcome, nor
 * do seats in replay snapshots taken before the hand ends.
 * @typedef {{ sittingOut: false, netResult: Cents, endingStack: Cents } | { sittingOut: boolean, netResult?: undefined, endingStack?: undefined }} HistorySeatOutcome
 * `netResult` is winnings minus contributions; `endingStack` the stack after the hand.
 */

/**
 * @typedef {HistoryOccupiedSeatBase & HistorySeatOutcome} HistoryOccupiedSeat
 * @typedef {HistoryEmptySeat | HistoryOccupiedSeat} HistoryViewSeat
 */

/**
 * A split pot read from a file may not name its winning hand.
 * @typedef {import('../game.js').PotWon | (Omit<import('../game.js').PotSplit, "handRank"> & { handRank?: string })} HistoryWinnerMessage
 */

/**
 * @typedef {object} HistoryView
 * @property {HistoryViewSeat[]} seats
 * @property {{ cards: Card[], phase: import('./replay.js').ReplayStreet }} board
 * @property {Cents[]} pots - The main pot, then any side pots, as the table shows them
 * @property {HistoryWinnerMessage} [winnerMessage]
 * @property {Card[]} [winningCards]
 * @property {import('../seat-index.js').SeatIndex} button
 */

/**
 * Converts an action's amount from dollars to cents if present
 * @param {import('./index.js').OHHAction} action
 * @returns {HandAction}
 */
function convertActionAmount(action) {
  if (action.amount !== undefined) {
    return { ...action, amount: toCents(action.amount) };
  }
  return action;
}

/**
 * Collects shown cards per player from showdown actions
 * @param {OHHHand} hand
 * @returns {Map<string, Set<string>>}
 */
function collectShownCardsByPlayer(hand) {
  /** @type {Map<string, Set<string>>} */
  const shownCardsByPlayer = new Map();
  for (const round of hand.rounds) {
    for (const action of round.actions) {
      if (action.action !== "Shows Cards" || !action.cards?.length) continue;
      if (!shownCardsByPlayer.has(action.player_id)) {
        shownCardsByPlayer.set(action.player_id, new Set());
      }
      const shownSet = /** @type {Set<string>} */ (
        shownCardsByPlayer.get(action.player_id)
      );
      for (const card of action.cards) {
        shownSet.add(card);
      }
    }
  }
  return shownCardsByPlayer;
}

/**
 * Filters a hand for a specific player's view
 * - Hides opponent hole cards unless shown at showdown
 * - Converts all amounts from dollars (OHH format) to Cents (app format)
 * @param {OHHHand} hand
 * @param {string} playerId
 * @returns {FilteredHand}
 */
export function filterHandForPlayer(hand, playerId) {
  const shownCardsByPlayer = collectShownCardsByPlayer(hand);

  // Clone and filter rounds, converting amounts to cents
  const filteredRounds = hand.rounds.map((round) => ({
    ...round,
    actions: round.actions.map((action) => {
      // Filter "Dealt Cards" actions
      if (action.action === "Dealt Cards") {
        const isOwnCards = action.player_id === playerId;
        const shownCards = shownCardsByPlayer.get(action.player_id);

        if (isOwnCards) {
          return convertActionAmount(action);
        }

        if (shownCards) {
          /** @type {DealtCards} */
          const visibleCards = /** @type {Card[]} */ (action.cards).map(
            (card) => (shownCards.has(card) ? card : HIDDEN),
          );
          return { ...convertActionAmount(action), cards: visibleCards };
        }

        // Hide cards
        /** @type {DealtCards} */
        const hiddenCards = [HIDDEN, HIDDEN];
        return { ...convertActionAmount(action), cards: hiddenCards };
      }
      return convertActionAmount(action);
    }),
  }));

  // Convert pot amounts to cents
  const convertedPots = hand.pots.map((pot) => ({
    ...pot,
    amount: toCents(pot.amount),
    player_wins: pot.player_wins.map((win) => ({
      ...win,
      win_amount: toCents(win.win_amount),
    })),
  }));

  // Convert player starting stacks to cents
  const convertedPlayers = hand.players.map((player) => ({
    ...player,
    starting_stack: toCents(player.starting_stack),
  }));

  /** @type {FilteredHand} */
  const filtered = {
    ...hand,
    small_blind_amount: toCents(hand.small_blind_amount),
    big_blind_amount: toCents(hand.big_blind_amount),
    ante_amount: toCents(hand.ante_amount),
    players: convertedPlayers,
    rounds: filteredRounds,
    pots: convertedPots,
  };
  return filtered;
}

/**
 * Finds a player's hole cards from dealt cards actions
 * @param {OHHHand} hand
 * @param {string} playerId
 * @returns {DealtCards}
 */
function findPlayerHoleCards(hand, playerId) {
  for (const round of hand.rounds) {
    const dealtAction = round.actions.find(
      (a) => a.action === "Dealt Cards" && a.player_id === playerId,
    );
    if (dealtAction?.cards) {
      return dealtAction.cards;
    }
  }
  return ["??", "??"];
}

/**
 * Finds player cards from a specific action type in hand rounds
 * @param {OHHHand} hand
 * @param {string} playerId
 * @param {string} actionType
 * @returns {Card[]|undefined}
 */
function findPlayerCards(hand, playerId, actionType) {
  for (const round of hand.rounds) {
    for (const action of round.actions) {
      if (
        action.action === actionType &&
        action.player_id === playerId &&
        action.cards
      ) {
        return action.cards;
      }
    }
  }
  return;
}

/**
 * Gets the winner's hole cards, masking any cards not shown at showdown
 * @param {OHHHand} hand
 * @param {string} winnerId
 * @returns {DealtCards}
 */
function getWinnerHoleCards(hand, winnerId) {
  const dealtCards = findPlayerCards(hand, winnerId, "Dealt Cards");
  if (!dealtCards) return [];

  const shownCardsByPlayer = collectShownCardsByPlayer(hand);
  const shownCards = shownCardsByPlayer.get(winnerId);
  if (!shownCards) return dealtCards.map(() => HIDDEN);

  return dealtCards.map((card) => (shownCards.has(card) ? card : HIDDEN));
}

/**
 * The pots players won from each other. The engine names the winning hand
 * of every pot it contests, so a later pot without one is a bet nobody
 * called, which only went back to its bettor.
 * @template {{ winning_hand: string|null }} P
 * @param {P[]} pots
 * @returns {P[]}
 */
function contestedPots(pots) {
  return pots.filter(
    // eslint-disable-next-line no-restricted-syntax -- the OHH specification allows null in winning_hand
    (pot, index) => index === 0 || pot.winning_hand !== null,
  );
}

/**
 * Gets winner info from the pots: the main pot's winner, which every
 * recorded hand has, and whether the player won any pot
 * @param {OHHHand} hand
 * @param {string} playerId
 * @returns {{ winnerId: string, totalPot: Cents, isWinner: boolean }}
 */
function getWinnerInfoFromPots(hand, playerId) {
  const pots = contestedPots(hand.pots);
  const totalPot = pots.reduce((sum, pot) => sum + toCents(pot.amount), 0);
  const winnerId = /** @type {HandPot['player_wins'][number]} */ (
    /** @type {HandPot} */ (pots[0]).player_wins[0]
  ).player_id;
  const isWinner = pots.some((pot) =>
    pot.player_wins.some((win) => win.player_id === playerId),
  );
  return { winnerId, totalPot, isWinner };
}

/**
 * Gets a summary of a hand for the hand list
 * Converts pot amount from dollars (OHH format) to Cents (app format)
 * @param {OHHHand} hand - Raw OHH hand data (amounts in dollars)
 * @param {string} playerId - The requesting player's ID
 * @returns {HandSummary}
 */
export function getHandSummary(hand, playerId) {
  const handNumber = parseInt(
    /** @type {string} */ (hand.game_number.split("-").pop()),
    10,
  );
  const holeCards = findPlayerHoleCards(hand, playerId);
  const { winnerId, totalPot, isWinner } = getWinnerInfoFromPots(
    hand,
    playerId,
  );
  const wasDealt = holeCards[0] !== "??" && holeCards[1] !== "??";
  const netResult = wasDealt ? calculateNetResult(hand, playerId) : 0;
  const winnerHoleCards = getWinnerHoleCards(hand, winnerId);

  return {
    game_number: hand.game_number,
    hand_number: handNumber,
    hole_cards: holeCards,
    pot: totalPot,
    is_winner: isWinner,
    was_dealt: wasDealt,
    net_result: netResult,
    winner_hole_cards: winnerHoleCards,
  };
}

/**
 * Builds a map of player IDs to their hole cards from dealt cards actions
 * @param {FilteredHand} hand
 * @returns {Map<string, DealtCards>}
 */
function buildPlayerCardsMap(hand) {
  /** @type {Map<string, DealtCards>} */
  const playerCards = new Map();
  for (const round of hand.rounds) {
    for (const action of round.actions) {
      if (action.action === "Dealt Cards" && action.cards) {
        playerCards.set(action.player_id, action.cards);
      }
    }
  }
  return playerCards;
}

/**
 * What each player took from the pots
 * @param {HandPot[]} pots - Amounts in Cents
 * @returns {Map<string, Cents>}
 */
function sumWins(pots) {
  /** @type {Map<string, Cents>} */
  const winAmounts = new Map();
  for (const pot of pots) {
    for (const win of pot.player_wins) {
      const current = winAmounts.get(win.player_id) ?? 0;
      winAmounts.set(win.player_id, current + win.win_amount);
    }
  }
  return winAmounts;
}

/**
 * Builds a map of player IDs to their total contributions (bets put into the pot)
 * @param {FilteredHand} hand - Hand data with amounts in Cents
 * @returns {Map<string, Cents>}
 */
function buildContributionsMap(hand) {
  return buildContributionsByPlayer(hand.rounds, (amount) => amount);
}

/**
 * @param {Card | typeof HIDDEN} card
 * @returns {card is Card}
 */
function isKnownCard(card) {
  return card !== HIDDEN;
}

/**
 * @param {string} winnerId
 * @param {Map<string, DealtCards>} playerCards
 * @param {Card[]} boardCards
 * @param {Card[]|undefined} sharedWinningCards
 * @returns {Card[]|undefined}
 */
function getSplitWinnerCards(
  winnerId,
  playerCards,
  boardCards,
  sharedWinningCards,
) {
  const holeCards = (playerCards.get(winnerId) ?? []).filter(isKnownCard);
  if (holeCards.length !== 2 || boardCards.length < 3) {
    return sharedWinningCards;
  }
  const best = HandRankings.bestCombination([...holeCards, ...boardCards]);
  return best.cards;
}

/**
 * Builds winner-specific winning cards so split-pot winners can each
 * highlight their own contributing hole cards.
 * @param {HandPot|undefined} mainPot
 * @param {Map<string, DealtCards>} playerCards
 * @param {Card[]} boardCards
 * @returns {Map<string, Card[]>}
 */
function buildWinnerWinningCardsMap(mainPot, playerCards, boardCards) {
  /** @type {Map<string, Card[]>} */
  const winnerCards = new Map();
  const wins = mainPot?.player_wins ?? [];
  if (wins.length === 0) return winnerCards;

  const sharedWinningCards = mainPot?.winning_cards;
  if (wins.length === 1) {
    if (sharedWinningCards) {
      winnerCards.set(
        /** @type {HandPot['player_wins'][number]} */ (wins[0]).player_id,
        sharedWinningCards,
      );
    }
    return winnerCards;
  }

  for (const win of wins) {
    const cards = getSplitWinnerCards(
      win.player_id,
      playerCards,
      boardCards,
      sharedWinningCards,
    );
    if (cards) {
      winnerCards.set(win.player_id, cards);
    }
  }

  return winnerCards;
}

/**
 * @typedef {object} SeatResults
 * @property {Map<string, Cents>} received - All a player took from the pots,
 *   a bet nobody called included
 * @property {Map<string, Cents>} won - What a player won from others
 * @property {Map<string, string>} handRanks - The hand each winner won with
 */

/**
 * The hand each winner won with: that of the first pot they won.
 * @param {HandPot[]} pots - The contested pots, the main pot first
 * @param {string|undefined} mainHandRank - The main pot's, which a winner
 *   nobody called may have shown
 * @returns {Map<string, string>}
 */
function buildWinnerHandRanks(pots, mainHandRank) {
  /** @type {Map<string, string>} */
  const ranks = new Map();
  for (const [index, pot] of pots.entries()) {
    const rank = index === 0 ? mainHandRank : pot.winning_hand;
    if (!rank) continue;
    for (const win of pot.player_wins) {
      if (!ranks.has(win.player_id)) ranks.set(win.player_id, rank);
    }
  }
  return ranks;
}

/**
 * Builds an occupied seat view
 * Expects player data with starting_stack already converted to cents
 * @param {HandPlayer} player
 * @param {Map<string, DealtCards>} playerCards
 * @param {SeatResults} results
 * @param {Map<string, Cents>} contributions
 * @param {Map<string, Card[]>} winnerWinningCards
 * @param {string} playerId
 * @returns {HistoryOccupiedSeat}
 */
function buildOccupiedSeat(
  player,
  playerCards,
  results,
  contributions,
  winnerWinningCards,
  playerId,
) {
  const isCurrentPlayer = player.id === playerId;
  const won = results.won.get(player.id);
  const isWinner = won !== undefined;
  const winAmount = results.received.get(player.id) ?? 0;
  const contributed = contributions.get(player.id) ?? 0;
  const startingStack = player.starting_stack;
  const netResult = winAmount - contributed;
  const endingStack = startingStack + netResult;
  const playerName = playerDisplayName(player);
  const displayName = playerName;

  /** @type {HistorySeatOutcome} */
  const outcome = player.is_sitting_out
    ? { sittingOut: true }
    : { sittingOut: false, netResult, endingStack };
  /** @type {HistoryOccupiedSeat} */
  const seat = {
    empty: false,
    player: { id: player.id, name: displayName },
    stack: startingStack,
    cards: playerCards.get(player.id) ?? [],
    ...outcome,
    isWinner,
    winningCards: isWinner ? winnerWinningCards.get(player.id) : undefined,
    isCurrentPlayer,
    folded: false,
    allIn: false,
    disconnected: false,
    isActing: false,
  };
  if (won) {
    seat.handResult = won;
  }
  const handRank = results.handRanks.get(player.id);
  if (handRank) {
    seat.handRank = handRank;
  }
  return seat;
}

/**
 * Extracts board cards and last street from hand rounds
 * @param {FilteredHand} hand
 * @returns {{ boardCards: Card[], lastStreet: import('./replay.js').ReplayStreet }}
 */
function extractBoardInfo(hand) {
  /** @type {Card[]} */
  const boardCards = [];
  /** @type {import('./replay.js').ReplayStreet} */
  let lastStreet = "Preflop";
  for (const round of hand.rounds) {
    if (round.cards) boardCards.push(...round.cards);
    lastStreet = round.street;
  }
  return { boardCards, lastStreet };
}

/**
 * @param {Pick<HandPlayer, "seat" | "name">} player
 * @returns {string}
 */
export function playerDisplayName(player) {
  return player.name ?? `Seat ${toSeatNumber(player.seat)}`;
}

/**
 * @param {Array<Pick<HandPlayer, "id" | "seat" | "name">>} players
 * @param {string} winnerId
 * @returns {string}
 */
function getWinnerDisplayName(players, winnerId) {
  return playerDisplayName(
    /** @type {Pick<HandPlayer, "id" | "seat" | "name">} */ (
      players.find((p) => p.id === winnerId)
    ),
  );
}

/**
 * @param {HandPot|undefined} mainPot
 * @param {Map<string, DealtCards>} playerCards
 * @param {Card[]} boardCards
 * @returns {string|undefined}
 */
function shownUncontestedHand(mainPot, playerCards, boardCards) {
  const [onlyWin, ...otherWins] = mainPot?.player_wins ?? [];
  if (!onlyWin || otherWins.length > 0) return;
  const holeCards = (playerCards.get(onlyWin.player_id) ?? []).filter(
    isKnownCard,
  );
  const hand = HandRankings.evaluateVisible(holeCards, boardCards);
  return hand && HandRankings.formatHand(hand);
}

/**
 * Builds winner message from main pot
 * @param {HandPot|undefined} mainPot - Pot data with amounts in Cents
 * @param {HandPlayer[]} players - Player data with amounts in Cents
 * @param {string|undefined} handRank
 * @returns {HistoryWinnerMessage|undefined}
 */
function buildViewWinnerMessage(mainPot, players, handRank) {
  if (!mainPot?.player_wins.length) return;

  const isSplit = mainPot.player_wins.length > 1;

  if (isSplit) {
    return {
      ...(handRank ? { handRank } : {}),
      amount: mainPot.amount,
      isSplit: true,
    };
  }

  const firstWin = /** @type {HandPot['player_wins'][number]} */ (
    mainPot.player_wins[0]
  );
  const playerName = getWinnerDisplayName(players, firstWin.player_id);
  return {
    playerName,
    ...(handRank ? { handRank } : {}),
    amount: firstWin.win_amount,
    isSplit: false,
  };
}

/**
 * Converts filtered hand data to game view format for rendering
 * @param {FilteredHand} hand - Hand data with amounts in Cents (from filterHandForPlayer)
 * @param {string} playerId - The requesting player's ID
 * @returns {HistoryView}
 */
export function getHandView(hand, playerId) {
  const playerCards = buildPlayerCardsMap(hand);
  const contributions = buildContributionsMap(hand);
  const mainPot = hand.pots[0];
  const { boardCards, lastStreet } = extractBoardInfo(hand);
  const winningHand =
    mainPot?.winning_hand ??
    shownUncontestedHand(mainPot, playerCards, boardCards);
  const winningCards = mainPot?.winning_cards;
  const winnerWinningCards = buildWinnerWinningCardsMap(
    mainPot,
    playerCards,
    boardCards,
  );
  const contested = contestedPots(hand.pots);
  /** @type {SeatResults} */
  const results = {
    received: sumWins(hand.pots),
    won: sumWins(contested),
    handRanks: buildWinnerHandRanks(contested, winningHand),
  };

  /** @type {HistoryViewSeat[]} */
  const seats = [];
  for (let i = 0; i < hand.table_size; i++) {
    const player = hand.players.find((p) => p.seat === i);
    if (!player) {
      seats.push({ empty: true });
    } else {
      seats.push(
        buildOccupiedSeat(
          player,
          playerCards,
          results,
          contributions,
          winnerWinningCards,
          playerId,
        ),
      );
    }
  }

  const winnerMessage = buildViewWinnerMessage(
    mainPot,
    hand.players,
    winningHand,
  );

  return {
    seats,
    board: { cards: boardCards, phase: lastStreet },
    // The pots have gone to the winners by the end of the hand.
    pots: [],
    ...(winnerMessage ? { winnerMessage } : {}),
    ...(winningCards ? { winningCards } : {}),
    button: hand.dealer_seat,
  };
}
