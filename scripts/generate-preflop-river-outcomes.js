import { writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import {
  enumerateRiverOutcomes,
  formatExampleCard,
} from "../src/backend/poker/river-outcomes.js";
import { startingHands } from "../src/backend/poker/starting-hands.js";

const OUTPUT = new URL(
  "../src/backend/poker/preflop-river-outcomes.json",
  import.meta.url,
);

/** @typedef {import('../src/backend/poker/deck.js').Card} Card */

/**
 * @param {[Card, Card]} cards
 */
function storedOutcomes(cards) {
  const { hands } = enumerateRiverOutcomes(cards, []);
  return Object.fromEntries(
    Object.entries(hands).map(([name, outcome]) => [
      name,
      {
        runouts: outcome.runouts,
        example: outcome.example.map(formatExampleCard).join(" "),
      },
    ]),
  );
}

if (isMainThread) {
  const hands = startingHands();
  const workerCount = Math.min(availableParallelism(), hands.length);
  /** @type {Record<string, unknown>} */
  const table = {};
  await Promise.all(
    Array.from({ length: workerCount }, (_, workerIndex) => {
      const assigned = hands.filter(
        (_, index) => index % workerCount === workerIndex,
      );
      const worker = new Worker(new URL(import.meta.url), {
        workerData: assigned,
      });
      worker.on("message", ({ hand, outcomes }) => {
        table[hand] = outcomes;
        console.log(`${Object.keys(table).length}/${hands.length} ${hand}`);
      });
      return new Promise((resolve, reject) => {
        worker.on("exit", (code) =>
          code === 0
            ? resolve(undefined)
            : reject(new Error(`Worker ${workerIndex} exited with ${code}`)),
        );
        worker.on("error", reject);
      });
    }),
  );
  const ordered = Object.fromEntries(
    hands.map(({ hand }) => {
      if (!(hand in table)) throw new Error(`No outcomes for ${hand}`);
      return [hand, table[hand]];
    }),
  );
  await writeFile(OUTPUT, `${JSON.stringify(ordered, null, 2)}\n`);
} else {
  for (const { hand, cards } of workerData) {
    parentPort?.postMessage({ hand, outcomes: storedOutcomes(cards) });
  }
}
