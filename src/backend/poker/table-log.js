import { TABLE_LOG_LIMIT } from "../../shared/table-log.js";

/**
 * @typedef {import('./seat-index.js').SeatIndex} SeatIndex
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {{ seat: SeatIndex, name: string | undefined }} Speaker
 * @typedef {(Speaker & { kind: "chat", message: string }) | (Speaker & { kind: "emote", emoji: string })} TalkEvent
 * @typedef {(Speaker & { kind: "action", action: "fold" | "check" }) | (Speaker & { kind: "action", action: "call" | "bet" | "raise", amount: Cents, allIn: boolean })} ActionEvent - amount is the bet the player stands at on the street
 * @typedef {{ kind: "hand", handNumber: number }} HandEvent
 * @typedef {{ kind: "board", street: "flop" | "turn" | "river", cards: import('./deck.js').Card[] }} BoardEvent - cards are the whole board so far
 * @typedef {Speaker & { kind: "win", amount: Cents, hand: string | undefined }} WinEvent - hand is the winning hand, unless the others folded
 * @typedef {TalkEvent | ActionEvent | HandEvent | BoardEvent | WinEvent} TableLogEvent
 * @typedef {TableLogEvent & { id: number }} TableLogEntry
 */

/**
 * Adds an event to the log. Ids count up for as long as the table lives, so
 * a connection knows what it has been sent by the last id.
 * @param {TableLogEntry[]} log
 * @param {TableLogEvent} event
 */
export function append(log, event) {
  log.push({ ...event, id: (log.at(-1)?.id ?? 0) + 1 });
  if (log.length > TABLE_LOG_LIMIT) {
    log.splice(0, log.length - TABLE_LOG_LIMIT);
  }
}

/**
 * @param {TableLogEntry[]} log
 * @param {number} id
 * @returns {TableLogEntry[]}
 */
export function entriesAfter(log, id) {
  return log.filter((entry) => entry.id > id);
}
