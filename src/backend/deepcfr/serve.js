#!/usr/bin/env node
import { createInterface } from "node:readline";
import { decideRequest, loadPolicyModel } from "./model.js";

/**
 * @param {string[]} argv
 * @returns {string}
 */
function parseBlueprintArg(argv) {
  if (argv[0] !== "serve") {
    throw new Error(`Expected 'serve' subcommand, got ${String(argv[0])}`);
  }
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === "--blueprint") {
      const next = argv[i + 1];
      if (!next) throw new Error("Missing path after --blueprint");
      return next;
    }
  }
  throw new Error("Missing required --blueprint <path.dcp> argument");
}

/**
 * @param {unknown} raw
 * @returns {number | undefined}
 */
function extractRequestId(raw) {
  if (typeof raw !== "object" || !raw || Array.isArray(raw)) return undefined;
  const candidate = /** @type {Record<string, unknown>} */ (raw).id;
  return typeof candidate === "number" && Number.isSafeInteger(candidate)
    ? candidate
    : undefined;
}

const blueprintPath = parseBlueprintArg(process.argv.slice(2));
const model = loadPolicyModel(blueprintPath);
process.stderr.write(
  `deepcfr node server loaded ${blueprintPath} (iter=${model.iteration})\n`,
);
process.stdout.write(
  `${JSON.stringify({ ready: true, infosets: model.iteration })}\n`,
);

createInterface({ input: process.stdin }).on("line", (rawLine) => {
  const line = rawLine.trim();
  if (!line) return;
  /** @type {number | undefined} */
  let reqId;
  try {
    /** @type {unknown} */
    const parsed = JSON.parse(line);
    reqId = extractRequestId(parsed);
    const resp = decideRequest(model, parsed);
    process.stdout.write(`${JSON.stringify(resp)}\n`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stdout.write(`${JSON.stringify({ id: reqId, error: message })}\n`);
  }
});
