import { ticks } from "../../shared/duration.js";

/**
 * @param {string} [value] how many times faster than real time clocks run
 * @returns {number}
 */
export function parseTimerSpeed(value = "1") {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`TIMER_SPEED must be a positive integer, got "${value}"`);
  }
  return Number(value);
}

export const TIMER_INTERVAL = Math.floor(
  1000 / parseTimerSpeed(process.env.TIMER_SPEED),
);

export const RUNOUT_DELAY_TICKS = ticks(2);

export const TURN_PAUSE_MS = Math.floor(TIMER_INTERVAL / 2);

export const MUCK_TIMEOUT_TICKS = ticks(5);

export const SHOW_CARDS_TICKS = ticks(5);

export const HAND_COUNTDOWN_TICKS = ticks(5);

export const BOT_TABLE_STACK_BIG_BLINDS = 100;

export const BOT_TABLE_TOP_UP_BELOW_BIG_BLINDS = 20;
