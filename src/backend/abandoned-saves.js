import { readdirSync, rmSync, statSync } from "node:fs";
import { getDataDir } from "./poker/hand-history/io.js";
import * as logger from "./logger.js";

/**
 * How long a save outlasts the last time anyone changed or opened what it
 * holds. What leaves memory is saved as it leaves, so its save dates from
 * when it was last open.
 */
export const ABANDONED_SAVE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Deletes the saves named by an id and the suffix whose id is not in memory
 * and that nobody changed or opened for 30 days. A sweep that fails is
 * logged, and the next one tries again.
 * @param {string} suffix
 * @param {(id: string) => boolean} isInMemory
 * @param {number} now
 */
export function deleteAbandonedSaves(suffix, isInMemory, now) {
  try {
    for (const fileName of readdirSync(getDataDir())) {
      if (!fileName.endsWith(suffix)) continue;
      if (isInMemory(fileName.slice(0, -suffix.length))) continue;
      const filePath = `${getDataDir()}/${fileName}`;
      if (now - statSync(filePath).mtimeMs < ABANDONED_SAVE_MS) continue;
      rmSync(filePath);
      logger.info("abandoned save deleted", { file: fileName });
    }
  } catch (err) {
    logger.error("abandoned saves not deleted", { err });
  }
}
