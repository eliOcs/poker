import { createInterface } from "node:readline";
import { loadBlueprints } from "./blueprints.js";
import { decideRequest } from "./model.js";

/**
 * @typedef {import("./model.js").DecisionResponse} DecisionResponse
 * @typedef {{ id: number | undefined, error: string }} ErrorResponse
 */

/**
 * @param {string[]} argv
 * @returns {string}
 */
function parseBlueprintArg(argv) {
  if (argv[0] !== "serve") {
    throw new Error(`Expected 'serve' subcommand, got ${String(argv[0])}`);
  }
  const flag = argv.indexOf("--blueprint");
  if (flag < 0) {
    throw new Error("Missing required --blueprint <path> argument");
  }
  const blueprintPath = argv[flag + 1];
  if (!blueprintPath) throw new Error("Missing path after --blueprint");
  return blueprintPath;
}

/**
 * @param {unknown} raw
 * @returns {number | undefined}
 */
function extractRequestId(raw) {
  if (typeof raw !== "object" || !raw || Array.isArray(raw)) return undefined;
  const candidate = /** @type {Record<string, unknown>} */ (raw).id;
  return Number.isSafeInteger(candidate)
    ? /** @type {number} */ (candidate)
    : undefined;
}

/**
 * @param {import("./model.js").BlueprintFor} blueprintFor
 * @param {string} line
 * @returns {DecisionResponse | ErrorResponse}
 */
function answerRequest(blueprintFor, line) {
  /** @type {number | undefined} */
  let id;
  try {
    /** @type {unknown} */
    const parsed = JSON.parse(line);
    id = extractRequestId(parsed);
    return decideRequest(blueprintFor, parsed);
  } catch (err) {
    return { id, error: /** @type {Error} */ (err).message };
  }
}

/**
 * @param {string[]} argv
 * @param {{ input: NodeJS.ReadableStream, output: NodeJS.WritableStream, log: NodeJS.WritableStream }} streams
 */
export function serveDecisions(argv, { input, output, log }) {
  const blueprintPath = parseBlueprintArg(argv);
  const blueprintFor = loadBlueprints(blueprintPath);
  const { iteration } = blueprintFor({ players: 6, isTournament: false });
  log.write(
    `deepcfr node server loaded ${blueprintPath} (iter=${iteration})\n`,
  );
  output.write(`${JSON.stringify({ ready: true, infosets: iteration })}\n`);
  createInterface({ input }).on("line", (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    output.write(`${JSON.stringify(answerRequest(blueprintFor, line))}\n`);
  });
}
