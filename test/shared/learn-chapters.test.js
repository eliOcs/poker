import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LEARN_CHAPTERS,
  findLearnChapter,
} from "../../src/shared/learn-chapters.js";

describe("learn chapters", () => {
  it("finds a chapter by its page's path, and nothing for other paths", () => {
    const [chapter] = LEARN_CHAPTERS;

    assert.equal(findLearnChapter(`/learn/${chapter?.slug}`), chapter);
    assert.equal(findLearnChapter("/learn/preflop"), undefined);
  });
});
