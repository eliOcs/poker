import { readFileSync } from "node:fs";
import { loadRnadModelFromBuffer } from "../src/backend/deepcfr/rnad-model.js";
import { mulberry32 } from "../src/backend/poker/rng.js";
import { preflopAgreement } from "./preflop-copy/agreement.js";

const DECISIONS = 1500;
/** A faithful copy agrees on about 99%; networks trained alike, on 96% at most. */
const REQUIRED_AGREEMENT = 0.975;

const [blueprintPath] = process.argv.slice(2);
if (!blueprintPath) {
  throw new Error("Usage: npm run check:preflop-copy -- <model.rnad>");
}
const [blueprint, copy] = [
  blueprintPath,
  new URL("../src/backend/deepcfr/preflop-range-net.rnad", import.meta.url),
].map((file) => loadRnadModelFromBuffer(readFileSync(file)));
if (!blueprint || !copy) throw new Error("no model to compare");

const agreement = preflopAgreement(blueprint, copy, DECISIONS, mulberry32(1));
const percent = `${(100 * agreement).toFixed(1)}%`;
console.log(`The search's preflop copy agrees with this model on ${percent}`);
if (agreement < REQUIRED_AGREEMENT) {
  console.error(
    "It was copied from another model. Make a new copy and deploy it with this model: see bot-trainer/README.md",
  );
  process.exitCode = 1;
}
