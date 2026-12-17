import * as Betting from "./betting.js";
import * as Seat from "./seat.js";
import * as ActionClock from "./action-clock.js";
import { canDealHand } from "./actions.js";
import { canSetPreAction } from "./pre-action.js";
import { findPlayerSeatIndex, hasTableTalk } from "./game.js";
import * as TournamentTick from "./tournament-tick.js";
import { isOnBreak } from "./tournament-clock.js";
import HandRankings from "./hand-rankings.js";
import { riverOdds } from "./river-odds.js";
import { potOdds } from "./pot-odds.js";
import * as HandHistory from "./hand-history/index.js";
import { tablePots } from "./pots.js";
import * as Ranking from "./ranking.js";
import { HIDDEN } from "./deck.js";
import { TIMER_INTERVAL } from "./game-constants.js";
import { BUY_IN_BIG_BLINDS } from "./stakes.js";
import { seatIndex as toSeatIndex } from "./seat-index.js";
import { ticksToSeconds } from "../../shared/duration.js";

/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./game.js').Blinds} Blinds
 * @typedef {import('./game.js').Board} Board
 * @typedef {import('./deck.js').Card} Card
 * @typedef {import('./seat.js').Seat} SeatType
 * @typedef {import('./seat.js').Player} Player
 * @typedef {import('./seat-index.js').SeatIndex} SeatIndex
 */

/**
 * Hidden card is the string "??"
 * @typedef {typeof HIDDEN} HiddenCard
 */

/**
 * @typedef {object} ActionSit
 * @property {'sit'} action
 * @property {number} seat
 */

/**
 * @typedef {object} ActionBuyIn
 * @property {'buyIn'} action
 * @property {number} min
 * @property {number} max
 * @property {Cents} bigBlind
 */

/**
 * @typedef {object} ActionCheck
 * @property {'check'} action
 */

/**
 * @typedef {object} ActionCall
 * @property {'call'} action
 * @property {Cents} amount
 * @property {boolean} allIn
 */

/**
 * @typedef {object} ActionBet
 * @property {'bet'} action
 * @property {Cents} min
 * @property {Cents} max
 * @property {Cents} step - Amounts between min and max are multiples of it
 */

/**
 * @typedef {object} ActionRaise
 * @property {'raise'} action
 * @property {Cents} min
 * @property {Cents} max
 * @property {Cents} step - Amounts between min and max are multiples of it
 */

/**
 * @typedef {object} ActionAllIn
 * @property {'allIn'} action
 * @property {Cents} amount
 */

/**
 * @typedef {object} ActionFold
 * @property {'fold'} action
 */

/**
 * @typedef {object} ActionMuck
 * @property {'muck'} action
 */

/**
 * @typedef {object} ActionShowCard1
 * @property {'showCard1'} action
 * @property {[Card]} cards
 */

/**
 * @typedef {object} ActionShowCard2
 * @property {'showCard2'} action
 * @property {[Card]} cards
 */

/**
 * @typedef {object} ActionShowBothCards
 * @property {'showBothCards'} action
 * @property {[Card, Card]} cards
 */

/**
 * @typedef {object} ActionStart
 * @property {'start'} action
 */

/**
 * @typedef {object} ActionPreAction
 * @property {'preAction'} action
 * @property {Cents} callAmount - What calling would cost now; zero when checking is free
 */

/**
 * @typedef {object} ActionSitOut
 * @property {'sitOut'} action
 */

/**
 * @typedef {object} ActionSitIn
 * @property {'sitIn'} action
 * @property {Cents} cost - Big blind cost to sit back in (0 if no missed blinds)
 */

/**
 * @typedef {object} ActionCallClock
 * @property {'callClock'} action
 */

/**
 * @typedef {object} ActionRebuy
 * @property {'rebuy'} action
 */

/**
 * @typedef {object} ActionLeave
 * @property {'leave'} action
 */

/**
 * @typedef {object} ActionEmote
 * @property {'emote'} action
 */

/**
 * @typedef {object} ActionShare
 * @property {'share'} action
 */

/**
 * @typedef {object} ActionChat
 * @property {'chat'} action
 */

/**
 * @typedef {ActionSit|ActionBuyIn|ActionCheck|ActionCall|ActionBet|ActionRaise|ActionAllIn|ActionFold|ActionMuck|ActionShowCard1|ActionShowCard2|ActionShowBothCards|ActionStart|ActionPreAction|ActionSitOut|ActionSitIn|ActionCallClock|ActionRebuy|ActionLeave|ActionEmote|ActionShare|ActionChat} PlayerAction
 */

/**
 * @typedef {object} ViewSeatEmpty
 * @property {true} empty
 * @property {PlayerAction[]} actions
 */

/**
 * @typedef {object} ViewSeatOccupiedBase
 * @property {false} empty
 * @property {Player} player
 * @property {Cents} stack
 * @property {Cents} bet
 * @property {boolean} folded
 * @property {boolean} allIn
 * @property {boolean} sittingOut
 * @property {boolean} disconnected
 * @property {(Card|HiddenCard)[]} cards
 * @property {PlayerAction[]} actions
 * @property {boolean} isActing
 * @property {import('./seat.js').LastAction} [lastAction]
 * @property {Cents} [handResult]
 * @property {string} [handRank]
 * @property {import('./hand-rankings.js').HandName} [handName] - Hand category of handRank
 * @property {Card[]} [winningCards] - The 5 cards forming the winning hand (only for winners)
 * @property {number} [bustedPosition] - Tournament finishing position
 */

/**
 * What only the viewer sees about their own seat.
 * @typedef {object} OwnSeatDetails
 * @property {true} isCurrentPlayer
 * @property {import('./pre-action.js').PreAction} [preAction] - Pre-selected action
 * @property {boolean} [pendingSitOut] - Whether player has pending sit-out
 * @property {CardChoiceView} [cardChoice] - The player's show-or-muck choice
 * @property {import('../decision-feedback.js').DecisionFeedback} [decisionFeedback] - How the learner's last action compares with the bot engine's strategy
 * @property {import('./river-odds.js').RiverOdds} [riverOdds] - The learner's chance of each final hand at the river (bot tables only)
 * @property {import('./pot-odds.js').PotOdds} [potOdds] - The price of the learner's call while they face a bet (bot tables only)
 */

/**
 * @typedef {ViewSeatOccupiedBase & (OwnSeatDetails | { isCurrentPlayer: false, canInspectRange?: true })} ViewSeatOccupied
 * @typedef {ViewSeatOccupiedBase & OwnSeatDetails} OwnViewSeat
 */

/**
 * @typedef {object} CardChoiceView
 * @property {[boolean, boolean]} show - Which hole cards are, or will be, shown
 * @property {boolean} open - Whether the choice can still change
 */

/**
 * @typedef {ViewSeatEmpty|ViewSeatOccupied} ViewSeat
 */

/**
 * @typedef {object} ViewHand
 * @property {import('./game.js').Phase} phase
 * @property {Cents[]} pots - The main pot, then any side pots
 * @property {Cents} totalPot - Collected chips plus all current-round bets
 * @property {Cents} currentBet
 * @property {SeatIndex} [actingSeat] - Absent while nobody is to act
 * @property {Ticks} actingTicks - Ticks the current player has been acting
 * @property {Seconds} [clockRemaining] - Seconds remaining on clock
 * @property {boolean} collectingBets - Whether bets are being collected (animation cue)
 */

/**
 * @typedef {import('./game.js').WinnerMessage} WinnerMessage
 * @typedef {import('../../shared/duration.js').Ticks} Ticks
 * @typedef {import('../../shared/duration.js').Seconds} Seconds
 * @typedef {import('../../shared/duration.js').Minutes} Minutes
 */

/**
 * @typedef {object} TournamentView
 * @property {number} level - Current blind level (1-12)
 * @property {Seconds} timeToNextLevel - Seconds until next level or break ends
 * @property {boolean} onBreak - Whether currently on break
 * @property {boolean} pendingBreak - Whether break will start after current hand
 * @property {SeatIndex} [winner] - Seat of the tournament winner
 * @property {Cents} buyIn - Buy-in amount in cents
 * @property {import('../../shared/tournament.js').BlindLevel[]} blindLevels - Blind schedule
 * @property {Ticks} levelDurationTicks - Playing level duration
 * @property {number[]} breakAfterLevels - Levels followed by a break
 * @property {Ticks} breakDurationTicks - Break duration
 * @property {Minutes} durationMinutes - Requested approximate duration
 * @property {import('../../shared/tournament.js').TournamentSpeed} speed
 * @property {number} [lastRebuyLevel] - Last level that accepts rebuys, for MTTs with rebuys
 */

/**
 * @typedef {object} PlayerView
 * @property {boolean} running
 * @property {number} button
 * @property {Blinds} blinds
 * @property {Board} board
 * @property {ViewHand} hand
 * @property {ViewSeat[]} seats
 * @property {Seconds} [countdown]
 * @property {WinnerMessage} [winnerMessage]
 * @property {number} handNumber
 * @property {Ranking.PlayerRanking[]} rankings
 * @property {TournamentView} [tournament] - Tournament state
 * @property {number} tickMs - Wall-clock length of a tick, shorter under TIMER_SPEED
 */

/**
 * Determines if all cards should be shown for a seat
 * @param {SeatType} seat - The seat to check
 * @param {number} seatIndex - Index of this seat
 * @param {SeatIndex | undefined} playerSeatIndex - The viewing player's seat, if seated
 * @param {Game} game - Game state
 * @returns {boolean}
 */
function shouldRevealAllCards(seat, seatIndex, playerSeatIndex, game) {
  if (seat.empty || seat.cards.length === 0) {
    return false;
  }

  // Always show own cards
  if (seatIndex === playerSeatIndex) {
    return true;
  }

  return isTabled(seat, game.hand.phase);
}

/**
 * Whether players other than the owner see every hole card of the seat.
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {import('./game.js').Phase} phase
 * @returns {boolean}
 */
function isTabled(seat, phase) {
  const atShowdown = seat.betting !== "folded" && phase === "showdown";
  const { disclosure } = seat;
  switch (disclosure.kind) {
    case "mucked":
      return false;
    case "revealed":
      return true;
    case "shown":
      return Seat.isShowingCards(seat) && Seat.showsBothCards(disclosure.show);
    case "hidden":
    case "choosing":
    case "held":
    case "deciding":
      return atShowdown;
  }
}

/**
 * Determines which cards to send to the client for a seat
 * @param {import('./seat.js').OccupiedSeat} seat - The occupied seat
 * @param {boolean} revealAllCards - Whether all cards should be revealed
 * @param {boolean} isOwnSeat - Whether this is the viewing player's seat
 * @returns {(Card|HiddenCard)[]}
 */
function getCardsForView(seat, revealAllCards, isOwnSeat) {
  if (revealAllCards || isOwnSeat) {
    return seat.cards;
  }
  return getOpponentCards(seat);
}

/**
 * The cards of a seat that is not fully tabled, as other players see them.
 * @param {import('./seat.js').OccupiedSeat} seat
 * @returns {(Card|HiddenCard)[]}
 */
function getOpponentCards(seat) {
  const { disclosure } = seat;
  /** @type {HiddenCard[]} */
  const backs = seat.cards.map(() => HIDDEN);
  switch (disclosure.kind) {
    case "mucked":
      return [];
    case "shown": {
      if (disclosure.remainingTicks === 0) return [];
      const { show } = disclosure;
      return seat.cards.map((card, index) => (show[index] ? card : HIDDEN));
    }
    // Keep folded opponents' card backs while their decision is pending.
    case "choosing":
    case "deciding":
      return backs;
    case "hidden":
    case "held":
    case "revealed":
      return seat.betting === "folded" ? [] : backs;
  }
}

/**
 * Gets available show-card actions after folding or when hand ended
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {Game} game
 * @returns {PlayerAction[]}
 */
function getShowCardsActions(seat, game) {
  if (!canShowCards(seat, game.hand.phase)) {
    return [];
  }

  // canShowCards admits only a seat holding its two hole cards
  const [first, second] = /** @type {[Card, Card]} */ (seat.cards);
  /** @type {PlayerAction[]} */
  const actions = [
    { action: "muck" },
    { action: "showCard1", cards: [first] },
    { action: "showCard2", cards: [second] },
    { action: "showBothCards", cards: [first, second] },
  ];
  return actions;
}

/**
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {import('./game.js').Phase} phase
 * @returns {boolean}
 */
function canShowCards(seat, phase) {
  return (
    seat.cards.length === 2 &&
    Seat.whyCannotShowOrMuck(seat, phase) === undefined
  );
}

/**
 * Gets waiting phase actions for a sitting out player
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {Game} game
 * @param {boolean} isTournament
 * @param {PlayerAction[]} showActions
 * @returns {PlayerAction[]}
 */
function getSittingOutActions(seat, game, isTournament, showActions) {
  if (needsCashBuyIn(seat, game)) {
    return [getBuyInAction(game), ...showActions];
  }
  /** @type {PlayerAction[]} */
  const actions = [];
  // Always allow sitting in - if player can't afford the big blind, they go all-in
  const cost = Seat.owesMissedBigBlind(seat)
    ? Math.min(game.blinds.big, seat.stack)
    : 0;
  actions.push({ action: "sitIn", cost });
  if (game.kind !== "bots" && (!isTournament || game.handNumber === 0)) {
    actions.push({ action: "leave" });
  }
  return actions.concat(getShareActions(game), showActions);
}

/**
 * @param {Game} game
 * @param {boolean} isTournament
 * @param {PlayerAction[]} showActions
 * @returns {PlayerAction[]}
 */
function getEmptyStackWaitingActions(game, isTournament, showActions) {
  if (isTournament) {
    return showActions;
  }

  return [getBuyInAction(game), ...showActions];
}

/**
 * A cash player without chips who is out of the hand: just seated, or busted
 * in an earlier hand.
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {Game} game
 * @returns {boolean}
 */
function needsCashBuyIn(seat, game) {
  return (
    game.tournament === undefined && Seat.isSittingOut(seat) && seat.stack === 0
  );
}

/**
 * @param {Game} game
 * @returns {PlayerAction}
 */
function getBuyInAction(game) {
  return { action: "buyIn", ...BUY_IN_BIG_BLINDS, bigBlind: game.blinds.big };
}

/**
 * The countdown shows only before a table's first hand. Later, the pause
 * between hands is not counted down: the finished hand stays on the table,
 * then the table clears for the next deal.
 * @param {Game} game
 * @returns {Seconds|undefined}
 */
function getVisibleCountdown(game) {
  return game.handNumber === 0 ? toSeconds(game.countdown) : undefined;
}

/**
 * @param {Ticks|undefined} duration
 * @returns {Seconds|undefined}
 */
function toSeconds(duration) {
  return duration === undefined ? undefined : ticksToSeconds(duration);
}

/**
 * @param {Game} game
 * @returns {boolean}
 */
function canStartWaitingHand(game) {
  return (
    game.tournament?.kind !== "mtt" &&
    game.countdown === undefined &&
    canDealHand(game) &&
    !(game.tournament && isOnBreak(game.tournament))
  );
}

/**
 * Inviting others makes sense only before the first hand, and never at a
 * private bot table.
 * @param {Game} game
 * @returns {PlayerAction[]}
 */
function getShareActions(game) {
  return game.handNumber === 0 && game.kind !== "bots"
    ? [{ action: "share" }]
    : [];
}

/**
 * Gets waiting phase actions for a seated player
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {Game} game
 * @returns {PlayerAction[]}
 */
function getWaitingPhaseActions(seat, game) {
  const isTournament = game.tournament !== undefined;
  const showActions = getShowCardsActions(seat, game);

  if (Seat.isSittingOut(seat)) {
    return getSittingOutActions(seat, game, isTournament, showActions);
  }

  if (seat.stack === 0) {
    return getEmptyStackWaitingActions(game, isTournament, showActions);
  }

  /** @type {PlayerAction[]} */
  const actions = [];
  if (canStartWaitingHand(game)) {
    actions.push({ action: "start" });
  }
  return actions.concat(getShareActions(game), showActions);
}

/**
 * Checks if any opponent can respond to a bet/raise
 * Returns true if at least one non-folded opponent has chips remaining
 * @param {Game} game
 * @param {number} seatIndex - The current player's seat
 * @returns {boolean}
 */
function canAnyOpponentRespond(game, seatIndex) {
  return game.seats.some(
    (seat, index) =>
      index !== seatIndex &&
      !seat.empty &&
      seat.betting !== "folded" &&
      seat.stack > 0 &&
      seat.betting !== "all-in",
  );
}

/**
 * Adds check/call/fold actions based on bet state
 * @param {PlayerAction[]} actions
 * @param {Cents} toCall
 * @param {Cents} playerStack
 */
function addBasicActions(actions, toCall, playerStack) {
  if (toCall === 0) {
    actions.push({ action: "check" });
  } else if (toCall > 0) {
    if (playerStack > 0) {
      actions.push({
        action: "call",
        amount: Math.min(toCall, playerStack),
        allIn: playerStack <= toCall,
      });
    }
    actions.push({ action: "fold" });
  }
}

/**
 * Adds bet/raise/all-in actions if opponents can respond
 * @param {PlayerAction[]} actions
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {Game} game
 * @param {Cents} toCall
 * @param {boolean} opponentsCanRespond
 */
function addAggressiveActions(
  actions,
  seat,
  game,
  toCall,
  opponentsCanRespond,
) {
  const { currentBet } = game.hand;
  const { bet: playerBet, stack: playerStack } = seat;

  // Only allow bet if opponents can respond
  if (currentBet === 0 && playerStack > 0 && opponentsCanRespond) {
    const minBet = Betting.getMinBet(game);
    actions.push({
      action: "bet",
      min: Math.min(minBet, playerStack),
      max: playerStack,
      step: Betting.getBetStep(game),
    });
  }

  // Only allow raise if opponents can respond
  if (currentBet > 0 && playerStack > toCall && opponentsCanRespond) {
    addRaiseAction(actions, seat, game);
  }

  // Only allow all-in if it would be meaningful (opponents can respond OR it's a call)
  if (playerStack > 0) {
    const wouldBeRaise = playerBet + playerStack > currentBet;
    if (!wouldBeRaise || opponentsCanRespond) {
      actions.push({ action: "allIn", amount: playerStack });
    }
  }
}

/**
 * Gets betting actions when it's the player's turn
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {Game} game
 * @param {number} seatIndex - The current player's seat index
 * @returns {PlayerAction[]}
 */
function getBettingActions(seat, game, seatIndex) {
  /** @type {PlayerAction[]} */
  const actions = [];
  const toCall = game.hand.currentBet - seat.bet;
  const opponentsCanRespond = canAnyOpponentRespond(game, seatIndex);

  addBasicActions(actions, toCall, seat.stack);
  addAggressiveActions(actions, seat, game, toCall, opponentsCanRespond);

  return actions;
}

/**
 * Adds raise action if valid
 * @param {PlayerAction[]} actions
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {Game} game
 */
function addRaiseAction(actions, seat, game) {
  const minRaise = Betting.getMinRaise(game);
  const maxRaise = seat.bet + seat.stack;
  if (maxRaise >= minRaise) {
    actions.push({
      action: "raise",
      min: Math.min(minRaise, maxRaise),
      max: maxRaise,
      step: Betting.getBetStep(game),
    });
  }
}

/**
 * Gets the rebuy decision if any matching entry is unresolved.
 * @param {Game} game
 * @param {number} [seatIndex] - Omit to check all seats
 * @returns {Game['pendingRebuyDecision']}
 */
function getUnresolvedRebuyDecision(game, seatIndex) {
  const decision = game.pendingRebuyDecision;
  return decision?.entries.some(
    (entry) =>
      entry.resolution === undefined &&
      (seatIndex === undefined || entry.seatIndex === seatIndex),
  )
    ? decision
    : undefined;
}

/**
 * Checks if call clock action is available
 * @param {Game} game
 * @param {SeatIndex | undefined} playerSeatIndex
 * @returns {boolean}
 */
function canCallClock(game, playerSeatIndex) {
  const rebuyDecision = getUnresolvedRebuyDecision(game);
  if (rebuyDecision) {
    const ownDecision = rebuyDecision.entries.find(
      (entry) => entry.seatIndex === playerSeatIndex,
    );
    return (
      (ownDecision === undefined || ownDecision.resolution !== undefined) &&
      ActionClock.canStart(rebuyDecision.clock)
    );
  }

  const actingSeat = Betting.actingSeatIndex(game);
  if (playerSeatIndex === undefined || actingSeat === undefined) return false;
  const playerSeat = game.seats[playerSeatIndex];
  return (
    playerSeat !== undefined &&
    Seat.isActive(playerSeat) &&
    actingSeat !== playerSeatIndex &&
    ActionClock.canStart(game.actionClock)
  );
}

/**
 * Whether registration is open for new players to sit down
 * @param {Game} game
 * @returns {boolean}
 */
function isRegistrationOpen(game) {
  if (isTournamentSeatLocked(game)) return false;
  if (game.tournament && game.tournament.level > 1) return false;
  return true;
}

/**
 * @param {Game} game
 * @returns {boolean}
 */
function isTournamentSeatLocked(game) {
  return (
    game.tournament?.kind === "mtt" ||
    (game.tournament?.kind === "sitngo" && game.tournament.winner !== undefined)
  );
}

/**
 * Gets available actions for a seat
 * @param {Game} game
 * @param {SeatIndex} seatIndex
 * @param {SeatIndex | undefined} playerSeatIndex
 * @returns {PlayerAction[]}
 */
function getEmptySeatActions(game, seatIndex, playerSeatIndex) {
  if (playerSeatIndex === undefined && isRegistrationOpen(game)) {
    return [{ action: "sit", seat: seatIndex }];
  }
  return [];
}

/**
 * @param {Game} game
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {SeatIndex} seatIndex
 * @param {PlayerAction[]} actions
 * @returns {PlayerAction[]}
 */
function getNotActingActions(game, seat, seatIndex, actions) {
  if (canSetPreAction(game, seat, seatIndex)) {
    actions.push({
      action: "preAction",
      callAmount: Betting.getCallAmount(game, seat),
    });
  }
  if (needsCashBuyIn(seat, game)) {
    return actions.concat(
      getBuyInAction(game),
      getShowCardsActions(seat, game),
    );
  }
  if (Seat.isSittingOut(seat)) {
    const cost = Seat.owesMissedBigBlind(seat)
      ? Math.min(game.blinds.big, seat.stack)
      : 0;
    actions.push({ action: "sitIn", cost });
  }
  return actions.concat(getShowCardsActions(seat, game));
}

/**
 * @param {Game} game
 * @param {import('../mtt-rebuys.js').RebuyDecisionEntry} entry
 * @param {SeatIndex | undefined} playerSeatIndex
 * @returns {PlayerAction[]}
 */
function getPendingRebuyEntryActions(game, entry, playerSeatIndex) {
  if (entry.resolution === undefined) {
    return [{ action: "rebuy" }, { action: "leave" }];
  }

  return canCallClock(game, playerSeatIndex)
    ? [{ action: "callClock" }, { action: "emote" }, { action: "chat" }]
    : [{ action: "emote" }, { action: "chat" }];
}

/**
 * @param {Game} game
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {SeatIndex} seatIndex
 * @param {SeatIndex | undefined} playerSeatIndex
 * @returns {PlayerAction[]}
 */
function getOccupiedSeatActions(game, seat, seatIndex, playerSeatIndex) {
  // Not the player's seat - no actions
  if (seatIndex !== playerSeatIndex) {
    return [];
  }

  const pendingRebuyEntry = game.pendingRebuyDecision?.entries.find(
    (entry) => entry.seatIndex === seatIndex,
  );
  if (pendingRebuyEntry) {
    return getPendingRebuyEntryActions(
      game,
      pendingRebuyEntry,
      playerSeatIndex,
    );
  }

  /** @type {PlayerAction[]} */
  const actions = [];

  if (canCallClock(game, playerSeatIndex)) {
    actions.push({ action: "callClock" });
  }

  if (hasTableTalk(game)) {
    actions.push({ action: "emote" });
    actions.push({ action: "chat" });
  }

  if (game.hand.phase === "waiting") {
    return actions.concat(getWaitingPhaseActions(seat, game));
  }

  if (!Betting.hasOpenTurn(game, seatIndex)) {
    return getNotActingActions(game, seat, seatIndex, actions);
  }

  return actions.concat(getBettingActions(seat, game, seatIndex));
}

/**
 * The owner's show-or-muck choice, while it is open and after it settles,
 * so they can still see which cards the table saw.
 * @param {import('./seat.js').OccupiedSeat} seat
 * @returns {CardChoiceView|undefined}
 */
function getCardChoice({ disclosure }) {
  const open = Seat.canToggleShownCards(disclosure);
  switch (disclosure.kind) {
    case "choosing":
    case "mucked":
      return { show: [false, false], open };
    case "held":
    case "shown":
      return { show: disclosure.show, open };
    case "hidden":
    case "revealed":
    case "deciding":
      return undefined;
  }
}

/**
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {Game} game
 * @returns {import('./river-odds.js').RiverOdds|undefined}
 */
function learnerRiverOdds(seat, game) {
  const [first, second] = seat.cards;
  if (game.kind !== "bots" || seat.betting === "folded" || !first || !second)
    return;
  return riverOdds([first, second], game.board.cards);
}

/**
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {PlayerAction[]} actions
 * @param {Game} game
 * @returns {import('./pot-odds.js').PotOdds|undefined}
 */
function learnerPotOdds(seat, actions, game) {
  const call = actions.find(
    /** @returns {action is ActionCall} */ (action) => action.action === "call",
  );
  if (game.kind !== "bots" || !call) return;
  return potOdds(game.seats, seat, call.amount);
}

/** @param {Game} game @param {SeatIndex} index @param {SeatIndex | undefined} viewerSeat */
export function canInspectBotRange(game, index, viewerSeat) {
  const seat = game.seats[index];
  return (
    game.kind === "bots" &&
    game.board.cards.length < 5 &&
    viewerSeat !== undefined &&
    index !== viewerSeat &&
    seat !== undefined &&
    !seat.empty &&
    Boolean(seat.player.bot) &&
    seat.betting !== "folded" &&
    seat.cards.length === 2 &&
    HandHistory.hasVoluntaryAction(game.id, seat.player.id)
  );
}

/**
 * Creates a view for an occupied seat
 * @param {import('./seat.js').OccupiedSeat} seat
 * @param {SeatIndex} index
 * @param {SeatIndex | undefined} playerSeatIndex
 * @param {Game} game
 * @returns {ViewSeatOccupied}
 */
function createOccupiedSeatView(seat, index, playerSeatIndex, game) {
  const revealAllCards = shouldRevealAllCards(
    seat,
    index,
    playerSeatIndex,
    game,
  );
  const isOwnSeat = index === playerSeatIndex;
  const isRebuyDecisionPending = !!getUnresolvedRebuyDecision(game, index);

  // Calculate hand rank only for visible cards of non-folded players
  const hand =
    revealAllCards && seat.betting !== "folded"
      ? HandRankings.evaluateVisible(seat.cards, game.board.cards)
      : undefined;

  /** @type {ViewSeatOccupiedBase} */
  const view = {
    empty: false,
    player: seat.player,
    stack: seat.stack,
    bet: seat.bet,
    folded: seat.betting === "folded",
    allIn: seat.betting === "all-in",
    sittingOut: Seat.isSittingOut(seat),
    disconnected: seat.disconnected,
    cards: getCardsForView(seat, revealAllCards, isOwnSeat),
    actions: getOccupiedSeatActions(game, seat, index, playerSeatIndex),
    isActing: index === Betting.actingSeatIndex(game) || isRebuyDecisionPending,
    // A player facing a raise is deciding again, so their earlier action in
    // the round no longer describes them.
    lastAction:
      index === Betting.actingSeatIndex(game) ? undefined : seat.lastAction,
    handResult: seat.handResult,
    handRank: hand && HandRankings.formatHand(hand),
    handName: hand?.name,
    winningCards: seat.winningCards,
    bustedPosition: seat.bustedPosition,
  };
  if (!isOwnSeat) {
    return canInspectBotRange(game, index, playerSeatIndex)
      ? { ...view, isCurrentPlayer: false, canInspectRange: true }
      : { ...view, isCurrentPlayer: false };
  }
  return {
    ...view,
    isCurrentPlayer: true,
    preAction: seat.preAction,
    pendingSitOut: seat.presence.kind === "sitting-out-after-hand",
    cardChoice: getCardChoice(seat),
    decisionFeedback: seat.decisionFeedback,
    riverOdds: learnerRiverOdds(seat, game),
    potOdds: learnerPotOdds(seat, view.actions, game),
  };
}

/**
 * @param {Game} game
 * @returns {TournamentView|undefined}
 */
function createTournamentView(game) {
  const tournament = game.tournament;
  if (!tournament) return;

  return {
    level: tournament.level,
    timeToNextLevel: /** @type {Seconds} */ (
      TournamentTick.getTimeToNextLevel(game)
    ),
    onBreak: tournament.breakPhase.kind === "on",
    pendingBreak: tournament.breakPhase.kind === "pending",
    winner: tournament.winner,
    buyIn: tournament.buyIn,
    blindLevels: tournament.blindLevels.map((level) => ({ ...level })),
    levelDurationTicks: tournament.levelDurationTicks,
    breakAfterLevels: [...tournament.breakAfterLevels],
    breakDurationTicks: tournament.breakDurationTicks,
    durationMinutes: tournament.durationMinutes,
    speed: tournament.speed,
    ...(tournament.kind === "mtt" && tournament.lastRebuyLevel !== undefined
      ? { lastRebuyLevel: tournament.lastRebuyLevel }
      : {}),
  };
}

/**
 * Seats keep what they put in until the next deal, but the pots went to the
 * winners when the hand ended.
 * @param {Game} game
 */
function handPots(game) {
  if (game.hand.phase === "waiting") return [];
  return tablePots(game.seats, game.collectingBets === "sweeping");
}

/**
 * Creates a player-specific view of the game state
 * - Hides opponent cards (unless showdown)
 * - Generates available actions
 * - Removes deck
 *
 * @param {Game} game - Full game state
 * @param {Player} player - The viewing player
 * @returns {PlayerView} - Filtered game state for this player
 */
export default function playerView(game, player) {
  const playerSeatIndex = findPlayerSeatIndex(game, player);
  const decisionClock = getUnresolvedRebuyDecision(game)?.clock;
  const actionClock = decisionClock ?? game.actionClock;

  const tournament = createTournamentView(game);
  const totalPot =
    game.hand.collectedPot +
    game.seats.reduce((sum, seat) => sum + (seat.empty ? 0 : seat.bet), 0);

  return {
    running: game.running,
    button: game.button,
    blinds: game.blinds,
    handNumber: game.handNumber,
    board: game.board,
    hand: {
      phase: game.hand.phase,
      pots: handPots(game),
      totalPot,
      currentBet: game.hand.currentBet,
      actingSeat: Betting.actingSeatIndex(game),
      actingTicks: actionClock.waitTicks,
      clockRemaining: toSeconds(ActionClock.getRemaining(actionClock)),
      collectingBets: game.collectingBets === "sweeping",
    },
    countdown: getVisibleCountdown(game),
    winnerMessage: game.winnerMessage,
    rankings: Ranking.computeRankings(game),
    tournament,
    tickMs: TIMER_INTERVAL,
    seats: game.seats.map((seat, position) => {
      const index = toSeatIndex(position);
      if (seat.empty) {
        return {
          empty: true,
          actions: getEmptySeatActions(game, index, playerSeatIndex),
        };
      }
      return createOccupiedSeatView(seat, index, playerSeatIndex, game);
    }),
  };
}
