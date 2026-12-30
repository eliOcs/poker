import { readFileSync } from "node:fs";
import { loadRnadModelFromBuffer } from "../src/backend/deepcfr/rnad-model.js";
import { mulberry32 } from "../src/backend/poker/rng.js";
import { COPIED_PLAY, copyAgreement } from "./blueprint-copies/agreement.js";

const DECISIONS = 1500;
/** Faithful copies agree on 99% and 96%; networks trained alike, on at most 96% and 86%. */
const COPIES = [
  {
    name: "preflop",
    file: "preflop-range-net.rnad",
    isCopied: COPIED_PLAY.preflop,
    required: 0.975,
  },
  {
    name: "flop and turn",
    file: "postflop-play-net.rnad",
    isCopied: COPIED_PLAY.twoLeft,
    required: 0.9,
  },
];

const [blueprintPath] = process.argv.slice(2);
if (!blueprintPath) {
  throw new Error("Usage: npm run check:blueprint-copies -- <model.rnad>");
}
const blueprint = loadRnadModelFromBuffer(readFileSync(blueprintPath));

for (const { name, file, isCopied, required } of COPIES) {
  const url = new URL(`../src/backend/deepcfr/${file}`, import.meta.url);
  const copy = loadRnadModelFromBuffer(readFileSync(url));
  const random = mulberry32(1);
  const agreement = copyAgreement(blueprint, copy, isCopied, DECISIONS, random);
  const percent = `${(100 * agreement).toFixed(1)}%`;
  console.log(`The search's ${name} copy agrees with this model on ${percent}`);
  if (agreement < required) {
    console.error(
      `${file} was copied from another model. Make a new copy and deploy it with this model: see bot-trainer/README.md`,
    );
    process.exitCode = 1;
  }
}
