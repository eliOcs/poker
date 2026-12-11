import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  HELP_ARTICLES,
  findHelpArticle,
} from "../../src/shared/help-articles.js";

describe("help articles", () => {
  it("finds an article by its page's path, and nothing for other paths", () => {
    const [article] = HELP_ARTICLES;

    assert.equal(findHelpArticle(`/help/${article?.slug}`), article);
    assert.equal(findHelpArticle("/help/missing"), undefined);
    assert.equal(findHelpArticle("/help"), undefined);
  });
});
