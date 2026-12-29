import { globSync, readFileSync } from "node:fs";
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

const USAGE = `Usage: npm run benchmark:pluribus -- --hands <dir> --blueprint <file>

  --hands      data/pluribus of https://github.com/uoftcprg/phh-dataset
  --blueprint  the .rnad or .dcp model to compare with Pluribus`;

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

async function main() {
  const { values } = parseArgs({
    options: { hands: { type: "string" }, blueprint: { type: "string" } },
  });
  const { hands: dir, blueprint } = values;
  if (!dir || !blueprint) throw new Error(USAGE);
  const hands = readHands(dir);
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

if (isMainThread) await main();
else parentPort?.postMessage(compareDecisions(workerData));
