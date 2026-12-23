import { test, expect } from "@playwright/test";
import { findChapter } from "../../src/backend/learn-chapters.js";
import { getStepView } from "../../src/backend/learn-chapter-answers.js";
import { waitForAnimations, waitForAvatars } from "./visual-assets.js";
import { getCatalogAvatar } from "./avatar-fixtures.js";

test.describe.configure({ mode: "parallel" });

// The chapter's content is covered by test/backend/learn-chapter.test.js.
const chapter = findChapter("how-a-hand-works");
const handRankings = findChapter("hand-rankings");
const bettingBasics = findChapter("betting-basics");
const noLimitBetting = findChapter("no-limit-betting");
/** The catalog serves its own avatars, under its own revision. */
function catalogStep(index, from = chapter) {
  const step = structuredClone(getStepView(from, index));
  for (const seat of step.view.seats) {
    if (seat.player?.avatarRevision) {
      seat.player.avatarRevision = getCatalogAvatar(seat.player.id).revision;
    }
  }
  return step;
}
const step = (kind, phase) =>
  chapter.steps
    .map((_, index) => catalogStep(index))
    .find((view) => view.kind === kind && view.view.hand.phase === phase);

const focusing = (target) =>
  catalogStep(
    chapter.steps.findIndex((entry) => entry.entry.focus?.target === target),
  );

const states = [
  { name: "line", state: { step: step("say", "preflop") } },
  { name: "hole-cards", state: { step: focusing("ownCards") } },
  { name: "bets", state: { step: focusing("bets") } },
  { name: "board", state: { step: focusing("board") } },
  { name: "pot", state: { step: focusing("pot") } },
  { name: "action", state: { step: step("act", "river") } },
  {
    name: "correction",
    state: {
      step: step("act", "preflop"),
      correction: "Folding throws your cards away. Tap Check.",
    },
  },
  { name: "showdown", state: { step: step("say", "waiting") } },
  { name: "finished", state: { step: step("say", "waiting"), finished: true } },
  {
    name: "hand-rank",
    state: {
      step: catalogStep(
        handRankings.steps.findIndex(({ entry }) => entry.kind === "rankings"),
        handRankings,
      ),
    },
  },
  {
    name: "rankings-open",
    state: {
      step: catalogStep(
        handRankings.steps.findIndex(({ entry }) => entry.kind === "rankings"),
        handRankings,
      ),
      showRankings: true,
    },
  },
  {
    name: "best-hand",
    state: {
      step: catalogStep(
        handRankings.steps.findIndex(({ entry }) => entry.kind === "bestHand"),
        handRankings,
      ),
      picked: ["Ah", "4h", "Kh"],
    },
  },
  {
    name: "who-wins",
    state: {
      step: catalogStep(
        handRankings.steps.findIndex(({ entry }) => entry.kind === "winner"),
        handRankings,
      ),
    },
  },
  {
    name: "next-to-act",
    state: {
      step: catalogStep(
        bettingBasics.steps.findIndex(
          ({ entry }) => entry.kind === "nextToAct",
        ),
        bettingBasics,
      ),
    },
  },
  {
    name: "raise-to-size",
    state: {
      step: catalogStep(
        bettingBasics.steps.findIndex(
          ({ entry }) => entry.kind === "act" && entry.expect === "raise",
        ),
        bettingBasics,
      ),
    },
  },
  {
    name: "min-raise",
    state: {
      step: catalogStep(
        noLimitBetting.steps.findIndex(
          ({ entry }) => entry.kind === "minRaise",
        ),
        noLimitBetting,
      ),
    },
  },
  {
    name: "all-in",
    state: {
      step: catalogStep(
        noLimitBetting.steps.findIndex(
          ({ entry }) => entry.kind === "act" && entry.expect === "allIn",
        ),
        noLimitBetting,
      ),
    },
  },
  {
    name: "side-pot",
    state: {
      step: catalogStep(
        noLimitBetting.steps.findIndex(
          ({ entry, view }) =>
            entry.kind === "say" && view.hand.pots.length === 2,
        ),
        noLimitBetting,
      ),
    },
  },
  {
    name: "main-pot-won",
    state: {
      step: catalogStep(
        noLimitBetting.steps.findIndex(
          ({ entry }) => entry.kind === "say" && entry.pot === 0,
        ),
        noLimitBetting,
      ),
    },
  },
  {
    name: "side-pot-winner",
    state: {
      step: catalogStep(
        noLimitBetting.steps.findIndex(
          ({ entry }) => entry.kind === "winner" && entry.pot === 1,
        ),
        noLimitBetting,
      ),
    },
  },
  {
    name: "split-pot",
    state: {
      step: catalogStep(
        handRankings.steps.findIndex(({ view }) => view.winnerMessage?.isSplit),
        handRankings,
      ),
    },
  },
];

// Chromium keeps drawing cards a fraction of a pixel off if the table changes
// size while they are dealt. So the chapter opens on the step shown, instead
// of swapping steps, and only once the fonts are in.
for (const { name, state } of states) {
  test(`learn chapter ${name}`, async ({ page }) => {
    await page.route("**/api/learn/chapters/**", async (route) => {
      await page.evaluate(() =>
        Promise.all([...document.fonts].map((font) => font.load())),
      );
      await route.fulfill({ json: state.step });
    });
    await page.goto("/test.html?test=learn-chapter");
    const component = page.locator("phg-learn-chapter");
    await expect(component.locator(".learn-coach")).toBeVisible();
    await component.evaluate(async (element, state) => {
      Object.assign(element, state);
      await element.updateComplete;
    }, state);
    await page.evaluate(() => document.fonts.ready);
    await waitForAvatars(page);
    await waitForAnimations(page);
    await expect(page).toHaveScreenshot(`learn-chapter-${name}.png`);
  });
}
