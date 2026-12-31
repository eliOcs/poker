import { globSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import {
  decideRequest,
  loadPolicyModel,
} from "../src/backend/deepcfr/model.js";
import { reconstructStateFromRequest } from "../src/backend/deepcfr/request.js";
import { formatSummaries, spotOf, summarize } from "./pluribus/agreement.js";
import { decisionsOf } from "./pluribus/decisions.js";
import {
  formatTimings,
  pickHands,
  summarizeTimings,
  timeHands,
} from "./pluribus/timing.js";

const USAGE = `Usage: npm run benchmark:pluribus -- --hands <dir> --blueprint <file>

  --hands      data/pluribus of https://github.com/uoftcprg/phh-dataset
  --blueprint  the .rnad or .dcp model to compare with Pluribus
  --time       instead of comparing, time a tenth of the hands on one thread
               and write every decision to this .jsonl file`;

const TIMED_HANDS_STEP = 10;
const WARM_UP_HANDS = 50;

/**
 * @typedef {import("./pluribus/decisions.js").Decision} Decision
 * @typedef {import("./pluribus/agreement.js").Comparison} Comparison
 */

/** @param {string} dir */
function readHands(dir) {
  const files = globSync("**/*.phh", { cwd: dir }).sort();
  if (files.length === 0) throw new Error(`no .phh hands in ${dir}`);
  return files.map((file) =>
    decisionsOf(readFileSync(path.join(dir, file), "utf8"), "Pluribus"),
  );
}

/** @param {string} blueprint @param {Decision[]} decisions @returns {Promise<Comparison[]>} */
function compareInWorker(blueprint, decisions) {
  const { promise, resolve, reject } = Promise.withResolvers();
  new Worker(new URL(import.meta.url), { workerData: { blueprint, decisions } })
    .on("message", resolve)
    .on("error", reject);
  return promise;
}

/** Keeps hands whole, so that the engine can reuse its solves of earlier streets.
 * @param {string} blueprint @param {Decision[][]} hands
 */
async function compareHands(blueprint, hands) {
  const workers = Math.max(1, availableParallelism() - 1);
  const parts = Array.from({ length: workers }, (_, worker) =>
    hands.filter((_, hand) => hand % workers === worker).flat(),
  );
  const compared = await Promise.all(
    parts.map((decisions) => compareInWorker(blueprint, decisions)),
  );
  return compared.flat();
}

/** @param {{ blueprint: string, decisions: Decision[] }} job @returns {Comparison[]} */
function compareDecisions({ blueprint, decisions }) {
  const model = loadPolicyModel(blueprint);
  return decisions.map(({ request, action }) => ({
    spot: spotOf(reconstructStateFromRequest(request).state, request.seat),
    theirs: action.type,
    ours: decideRequest(model, request).strategy,
  }));
}

/** @param {string} blueprint @param {Decision[][]} hands @param {string} file */
function timeDecisions(blueprint, hands, file) {
  const now = () => performance.now();
  const { warmUp, measured } = pickHands(
    hands,
    TIMED_HANDS_STEP,
    WARM_UP_HANDS,
  );
  const start = now();
  const model = loadPolicyModel(blueprint);
  const loaded = now();
  /** @param {import("./pluribus/decisions.js").DecisionRequest} request */
  const decide = (request) => decideRequest(model, request);
  for (const { request } of warmUp.flat()) decide(request);
  const warm = now();
  const timings = timeHands(measured, decide, now);
  writeFileSync(file, timings.map((t) => `${JSON.stringify(t)}\n`).join(""));
  console.log(formatTimings(summarizeTimings(timings)));
  console.log(
    `\n${measured.length} hands; model loaded in ${(loaded - start).toFixed(0)} ms, warm-up ${((warm - loaded) / 1000).toFixed(1)} s, peak memory ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB`,
  );
  if (timings.some(({ source }) => source === "failed")) process.exitCode = 1;
}

/** @param {string} blueprint @param {Decision[][]} hands */
async function compareWithPluribus(blueprint, hands) {
  for (const isPreflop of [true, false]) {
    const decisions = hands.map((hand) =>
      hand.filter(({ request }) => (request.board.length === 0) === isPreflop),
    );
    const comparisons = await compareHands(
      blueprint,
      decisions.filter((hand) => hand.length > 0),
    );
    console.log(`${formatSummaries(summarize(comparisons))}\n`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      hands: { type: "string" },
      blueprint: { type: "string" },
      time: { type: "string" },
    },
  });
  const { hands: dir, blueprint, time } = values;
  if (!dir || !blueprint) throw new Error(USAGE);
  const hands = readHands(dir);
  if (time) timeDecisions(blueprint, hands, time);
  else await compareWithPluribus(blueprint, hands);
}

if (isMainThread) await main();
else parentPort?.postMessage(compareDecisions(workerData));
