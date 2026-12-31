import fs from "node:fs";
import { ALL_CARD_IDS } from "./cards.js";
import {
  PF_CLASS,
  RANGE_NUM_CARDS,
  RANGE_PREFLOP_CLASSES,
} from "./river-range-features.js";
import { loadRnadModelFromBuffer } from "./rnad-model.js";
import { atF32, atU8 } from "./at.js";

/** @typedef {import("./cards.js").CardId} CardId */

/** A small copy of how the blueprint plays before the flop. */
export const RANGE_NET = loadRnadModelFromBuffer(
  fs.readFileSync(new URL("./preflop-range-net.rnad", import.meta.url)),
);

/** One hand of each class, and how many hands the class has. */
export const CLASS_HANDS = {
  count: RANGE_PREFLOP_CLASSES,
  c0: /** @type {CardId[]} */ ([]),
  c1: /** @type {CardId[]} */ ([]),
  combos: new Float32Array(RANGE_PREFLOP_CLASSES),
};
for (const [i, a] of ALL_CARD_IDS.entries()) {
  for (const b of ALL_CARD_IDS.slice(i + 1)) {
    const cls = atU8(PF_CLASS, a * RANGE_NUM_CARDS + b);
    CLASS_HANDS.c0[cls] = a;
    CLASS_HANDS.c1[cls] = b;
    CLASS_HANDS.combos[cls] = atF32(CLASS_HANDS.combos, cls) + 1;
  }
}
