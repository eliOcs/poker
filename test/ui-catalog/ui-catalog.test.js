import { test, expect } from "@playwright/test";
import { waitForAvatars } from "./visual-assets.js";
import { prepareMttTestCase, captureMttDetails } from "./catalog-mtt.js";
import { verifyGameScenario } from "./catalog-game.js";
import { LINK_PREVIEW_PAGES } from "./link-preview-pages.js";
import {
  HAND_ORDER,
  handClassCombinations,
} from "../../src/shared/hand-classes.js";

test.describe.configure({ mode: "parallel" });

const TEST_CASES = [
  // Avatar maker
  "avatar-maker",
  "avatar-maker-sparkle-eyes",
  "avatar-maker-eyebrows",
  "avatar-maker-nose",
  "avatar-maker-mouth",
  "avatar-maker-ears",
  "avatar-maker-hair",
  "avatar-maker-facial-hair",
  "avatar-maker-clothes",
  "avatar-maker-turn-toast",

  // Landing page
  "landing-page",
  "sitngo-creation-speed-tooltip",
  "tournaments-page",
  "tournaments-speed-tooltip",
  "player-profile-summary",

  // Lobby states
  "game-empty-table",
  "game-waiting-for-players",
  "game-ready-to-start",
  "game-countdown",
  "game-buy-in",

  // Preflop states
  "game-preflop-your-turn",
  "game-preflop-waiting",

  // Flop states
  "game-flop-check-or-bet",
  "game-flop-facing-bet",

  // Turn states
  "game-turn",

  // Currency display
  "game-amounts-bb",

  // Showdown states
  "game-showdown-you-win",
  "game-showdown-you-lose",

  // Special states
  "game-all-in-situation",
  "game-side-pot",
  "game-with-folded-players",
  "game-folded-card-choice",
  "game-folded-card-choice-showdown",
  "game-clock-called",
  "game-sitting-out",
  "game-disconnected-player",
  "game-bots-table",
  "game-bots-waiting",
  "game-bots-feedback-waiting",
  "game-bots-feedback-folded",
  "game-bots-waiting-for-turn",
  "game-chat",
  "game-chat-closed",
  "game-chat-talking",

  // Action panel states
  "action-all-in",
  "action-fold-or-all-in",
  "action-call-clock",
  "action-show-cards",
  "action-pre-fold-and-call",
  "action-tournament-winner",
  "action-tournament-busted",
  "action-spectating",
  "action-spectating-guest",
  "action-spectating-guest-late-register",

  // Table sizes
  "table-heads-up",
  "table-6max",
  "table-6max-waiting",
  "table-full-ring",
  "table-heads-up-showdown",
  "table-6max-showdown",
  "table-full-ring-showdown",

  // Error states (using toast)
  "game-error",

  // Modal states
  "game-rankings-modal",
  "game-rankings-modal-tooltip",
  "game-rankings-modal-tournament",
  "game-bots-rankings-modal",
  "game-hand-rankings-modal",
  "game-bots-hand-rankings-modal",
  "game-bots-opponent-range-modal",
  "game-tournament-levels-modal",
  "game-settings-modal",
  "game-sign-up-modal",

  // Email states
  "email-sign-in",
  "email-tournament-start",

  // Link previews
  ...Object.keys(LINK_PREVIEW_PAGES),

  // MTT lobby states
  "mtt-lobby-loading",
  "mtt-lobby-registration-can-register",
  "mtt-lobby-registration-duration-tooltip",
  "mtt-lobby-registration-registered",
  "mtt-lobby-registration-owner-can-start",
  "mtt-lobby-registration-action-pending",
  "mtt-lobby-running-can-late-register",
  "mtt-lobby-running-late-register-tooltip",
  "mtt-lobby-running-waiting-for-table",
  "mtt-lobby-running-registration-closed-guest",
  "mtt-lobby-running-on-break",
  "mtt-lobby-running-pending-break",
  "mtt-lobby-running-multiple-tables",
  "mtt-lobby-finished",
  "mtt-lobby-finished-as-winner",

  // Hand history states
  "history-empty",
  "history-preflop-fold",
  "history-showdown-win",
  "history-showdown-lose",
  "history-multiple-hands",
  "history-side-pots",
  "history-replay-start",
  "history-replay-mid-action",
  "history-replay-final",
];

function getComponentSelector(testCase) {
  // The toast is fixed over the page, outside the editor element.
  if (testCase === "avatar-maker-turn-toast") return "phg-app-shell";
  if (testCase.startsWith("avatar-maker")) return "phg-avatar-maker";
  if (testCase.startsWith("email-")) return ".email-preview";
  if (testCase.startsWith("link-preview-")) return ".link-preview";
  if (
    [
      "landing-page",
      "sitngo-creation-speed-tooltip",
      "tournaments-page",
      "tournaments-speed-tooltip",
    ].includes(testCase)
  ) {
    return "phg-app-shell";
  }
  if (testCase === "player-profile-summary") return "phg-app-shell";
  if (testCase.startsWith("history-")) return "phg-history";
  if (testCase.startsWith("mtt-lobby-")) return "phg-mtt-lobby";
  // game-*, table-* all use phg-game
  return "phg-game";
}

async function prepareHistoryTestCase(testCase, component) {
  const replayIndex = {
    "history-replay-start": 0,
    "history-replay-mid-action": 1,
  }[testCase];
  if (replayIndex !== undefined) {
    await component.evaluate(async (element, index) => {
      element.replayIndex = index;
      await element.updateComplete;
    }, replayIndex);
  }

  if (testCase === "history-side-pots") {
    await component
      .locator(".result-entry")
      .evaluate((entry) => entry.scrollIntoView({ block: "end" }));
  }
}

async function prepareAvatarMakerTestCase(testCase, component) {
  const avatarTab = {
    "avatar-maker-sparkle-eyes": "eyes",
    "avatar-maker-eyebrows": "eyebrows",
    "avatar-maker-nose": "nose",
    "avatar-maker-mouth": "mouth",
    "avatar-maker-ears": "ears",
    "avatar-maker-hair": "hair",
    "avatar-maker-facial-hair": "facialHair",
    "avatar-maker-clothes": "clothes",
  }[testCase];
  if (avatarTab) {
    await component.locator(`#avatar-tab-${avatarTab}`).click();
    await component.evaluate((element) => element.updateComplete);
  }
  if (testCase === "avatar-maker-sparkle-eyes") {
    await component.getByRole("button", { name: "Sparkle" }).click();
    await component.evaluate((element) => element.updateComplete);
  }
  if (testCase === "avatar-maker-facial-hair") {
    await component.getByRole("button", { name: "Beard", exact: true }).click();
    await component.evaluate((element) => element.updateComplete);
  }
  await verifyAvatarMakerScrollIsContained(testCase, component);
}

async function preparePlayerProfileTestCase(testCase, component) {
  if (testCase !== "player-profile-summary") return;
  await expect(
    component.locator("phg-player-profile phg-avatar canvas[data-rendered]"),
  ).toHaveCount(1);
}

const BOT_RANGE_WEIGHTS = {
  AA: 5.2,
  KK: 5.1,
  QQ: 4.8,
  JJ: 6.4,
  TT: 5.9,
  99: 4.6,
  88: 3.4,
  77: 3.8,
  22: 2.9,
  AKs: 2.6,
  AQs: 3.7,
  AJs: 3.2,
  ATs: 2.8,
  KQs: 3.9,
  KJs: 2.4,
  QJs: 4.1,
  QTs: 3.3,
  JTs: 3.6,
  T9s: 2.5,
  "98s": 2.1,
  "87s": 2.9,
  "76s": 2.2,
  AQo: 6.2,
  KQo: 5.4,
  AKo: 4.9,
  AJo: 2.2,
};

function buildBotRangeFixture() {
  const hands = Object.fromEntries(
    HAND_ORDER.map((hand) => [
      hand,
      {
        probability: BOT_RANGE_WEIGHTS[hand] ?? 0,
        combinations: handClassCombinations(hand),
        blockedCombinations: 0,
      },
    ]),
  );
  hands["87s"] = {
    probability: 2.9,
    combinations: 3,
    blockedCombinations: 1,
    combos: [
      { cards: ["8s", "7s"], probability: 1.46 },
      { cards: ["8h", "7h"], probability: 0.72 },
      { cards: ["8c", "7c"], probability: 0.72 },
    ],
  };
  return {
    seat: 2,
    playerName: "Chip",
    position: "CO",
    street: "flop",
    actions: [
      { street: "preflop", action: "raise", amount: 250 },
      { street: "flop", action: "bet", amount: 450 },
    ],
    hands,
  };
}

async function movePointerOffRangeGrid(page) {
  await page.mouse.move(0, 0);
}

async function prepareBotRangeModalTestCase(testCase, page, component) {
  if (testCase !== "game-bots-opponent-range-modal") return;
  await page.route("**/api/learn/bots/test123/seats/2/range", (route) =>
    route.fulfill({ json: buildBotRangeFixture() }),
  );
  await component
    .getByRole("button", { name: "Inspect Chip's expected range" })
    .click();
  await movePointerOffRangeGrid(page);
  const hand = component
    .locator(".learn-opponent-range")
    .getByRole("button", { name: /^87s:/ });
  await expect(hand).toBeVisible();
  await hand.focus();
  await expect(component.getByRole("tooltip")).toBeVisible();
}

async function prepareTalkingTestCase(testCase, component) {
  if (testCase !== "game-chat-talking") return;
  await component.evaluate(async (element) => {
    const alice = element.querySelector('phg-seat[data-seat="1"]');
    alice.showTalking(0, 3600);
    await new Promise((resolve) => setTimeout(resolve));
    await alice.updateComplete;
  });
}

async function prepareTestCaseClock(testCase, page) {
  if (testCase !== "player-profile-summary") return;
  // Keep relative dates stable as the real calendar advances.
  await page.clock.setFixedTime(new Date("2026-09-01T12:00:00Z"));
}

async function prepareShellPageTestCase(testCase, component) {
  const shellContentSelector = {
    "landing-page": "phg-home",
    "sitngo-creation-speed-tooltip": "phg-home",
    "player-profile-summary": "phg-player-profile",
    "tournaments-page": "phg-tournaments",
    "tournaments-speed-tooltip": "phg-tournaments",
  }[testCase];
  if (shellContentSelector) {
    await expect(component.locator("phg-navigation-drawer")).toHaveCount(1);
    await component
      .locator(shellContentSelector)
      .evaluate((element) => /** @type {any} */ (element).updateComplete);
  }
}

async function prepareLinkPreviewTestCase(testCase, component) {
  if (!testCase.startsWith("link-preview-")) return;
  await component.locator("img").evaluate((image) => image.decode());
}

async function prepareTestCase(testCase, page, component) {
  const componentState = {
    "game-rankings-modal": { showRanking: true },
    "game-rankings-modal-tooltip": { showRanking: true },
    "game-rankings-modal-tournament": { showRanking: true },
    "game-bots-rankings-modal": { showRanking: true },
    "game-hand-rankings-modal": { showHandRankings: true },
    "game-bots-hand-rankings-modal": { showHandRankings: true },
    "game-tournament-levels-modal": { showTournamentLevels: true },
  }[testCase];
  if (componentState) {
    await component.evaluate(async (element, state) => {
      Object.assign(element, state);
      await element.updateComplete;
    }, componentState);
  }

  const chatOpen = { "game-chat": true, "game-chat-closed": false }[testCase];
  if (chatOpen !== undefined) {
    await component.evaluate(async (element, open) => {
      element.tableChat.setOpen(open);
      await element.updateComplete;
    }, chatOpen);
  }

  if (testCase === "game-amounts-bb") {
    await component.evaluate(async (element) => {
      element.game.seats[1].lastAction = "bet";
      element.user = {
        settings: { volume: 0, vibration: false, amountDisplay: "bb" },
      };
      await element.updateComplete;
    });
  }

  await prepareBotRangeModalTestCase(testCase, page, component);
  await prepareTalkingTestCase(testCase, component);
  await prepareAvatarMakerTestCase(testCase, component);
  await preparePlayerProfileTestCase(testCase, component);

  await prepareHistoryTestCase(testCase, component);
  await prepareShellPageTestCase(testCase, component);
  await prepareLinkPreviewTestCase(testCase, component);

  if (testCase === "sitngo-creation-speed-tooltip") {
    await component.locator("phg-home").evaluate(async (element) => {
      element.selectedGameType = "sitngo";
      await element.updateComplete;
    });
  }

  await prepareMttTestCase(testCase, page, component);

  const tooltipLabel = {
    "game-rankings-modal-tooltip": "Net winnings details",
    "mtt-lobby-registration-duration-tooltip": "Estimated duration",
    "mtt-lobby-running-late-register-tooltip": "Late registration details",
    "sitngo-creation-speed-tooltip": "Tournament speed details",
    "tournaments-speed-tooltip": "Tournament speed details",
  }[testCase];
  if (!tooltipLabel) return;
  const trigger = component.getByRole("button", {
    name: tooltipLabel,
    exact: true,
  });
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeInViewport({ ratio: 1 });
  await component.evaluate((element, label) => {
    const trigger = element.querySelector(`[aria-label="${label}"]`);
    if (!(trigger instanceof HTMLElement)) {
      throw new Error(`${label} tooltip trigger was not rendered`);
    }
    trigger.focus({ preventScroll: true });
  }, tooltipLabel);
  const tooltipId = await trigger.getAttribute("aria-describedby");
  const tooltip = component.locator(`#${tooltipId}`);
  await expect(tooltip).toBeVisible();
  if (tooltipLabel === "Tournament speed details") {
    await tooltip.evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      ),
    );
    await tooltip.evaluate((element) =>
      element.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      }),
    );
    await expect(tooltip).toBeInViewport({ ratio: 1 });
  } else {
    await tooltip.scrollIntoViewIfNeeded();
    await expect(tooltip).toBeInViewport();
  }
  if (
    testCase === "mtt-lobby-running-late-register-tooltip" ||
    testCase === "mtt-lobby-registration-duration-tooltip"
  ) {
    await expect(tooltip).toBeInViewport({ ratio: 1 });
    await expect(component.locator(".main")).toHaveJSProperty("scrollLeft", 0);
  }
  await expect(trigger).toBeInViewport({ ratio: 1 });
}

async function verifyAvatarMakerScrollIsContained(testCase, component) {
  if (testCase !== "avatar-maker") return;

  const preview = component.locator(".avatar-maker__preview");
  const tabs = component.locator(".avatar-maker__tabs");
  const actions = component.locator(".avatar-maker__page-actions");
  const editor = component.locator(".avatar-maker__editor");
  const initialPositions = await Promise.all(
    [preview, actions].map((locator) =>
      locator.evaluate((element) => element.getBoundingClientRect().top),
    ),
  );
  const initialTabsTop = await tabs.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  const scrollTop = await editor.evaluate((element) => {
    element.scrollTop = 100;
    return element.scrollTop;
  });
  expect(scrollTop).toBeGreaterThan(0);
  expect(
    await Promise.all(
      [preview, actions].map((locator) =>
        locator.evaluate((element) => element.getBoundingClientRect().top),
      ),
    ),
  ).toEqual(initialPositions);
  expect(
    await tabs.evaluate((element) => element.getBoundingClientRect().top),
  ).toBeLessThan(initialTabsTop);
  const bottomGap = await editor.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    const content = element.querySelector(".avatar-maker__fine-tuning");
    if (!content) throw new Error("Avatar controls content was not rendered");
    return (
      element.getBoundingClientRect().bottom -
      content.getBoundingClientRect().bottom
    );
  });
  expect(bottomGap).toBeGreaterThan(0);
  await editor.evaluate((element) => {
    element.scrollTop = 0;
  });
}

for (const testCase of TEST_CASES) {
  test(testCase, async ({ page }) => {
    await prepareTestCaseClock(testCase, page);
    await page.goto(`/test.html?test=${testCase}`);

    const selector = getComponentSelector(testCase);
    const component = page.locator(selector);
    await component.waitFor();

    // Wait for Lit and any component-owned visual assets to fully render.
    await component.evaluate(async (el) => {
      if ("assetsReady" in el) await el.assetsReady;
      await el.updateComplete;
    });

    await page.evaluate(() => document.fonts.ready);
    await prepareTestCase(testCase, page, component);
    await verifyGameScenario(testCase, component);
    await waitForAvatars(page);

    // Capture content that extends below the viewport as well.
    await expect(page).toHaveScreenshot(`${testCase}.png`, {
      fullPage: true,
    });
    await captureMttDetails(testCase, page, component);
  });
}

const SCREENSHOTTED_BY_LEARN_SPEC = ["learn-preflop", "learn-chapter"];

test("screenshots every case the index page lists, and no other", async ({
  page,
}) => {
  await page.goto("/");
  const links = page.locator('#test-cases a[href^="/test.html?test="]');
  await links.first().waitFor();

  const listed = await links.evaluateAll((anchors) =>
    anchors.map((anchor) =>
      new URL(/** @type {HTMLAnchorElement} */ (anchor).href).searchParams.get(
        "test",
      ),
    ),
  );

  expect(listed.toSorted()).toEqual(
    [...TEST_CASES, ...SCREENSHOTTED_BY_LEARN_SPEC].toSorted(),
  );
});

// Static article pages
for (const [path, selector] of [
  ["about", "phg-about"],
  ["learn", "phg-learn-modes"],
  ["release-notes", "phg-release-notes"],
  ["help", "phg-help h1"],
  ["help/host-a-home-game", "phg-help h1"],
  ["help/how-to-play-texas-holdem", "phg-help h1"],
  ["help/poker-hand-rankings", "phg-help h1"],
  ["help/poker-betting-rules", "phg-help h1"],
  ["help/no-limit-holdem-betting", "phg-help h1"],
]) {
  test(path, async ({ page }) => {
    await page.goto(`/${path}`);

    await page.locator(selector).waitFor();
    await page.evaluate(() => document.fonts.ready);

    await expect(page).toHaveScreenshot(`${path.replace("/", "-")}.png`, {
      fullPage: true,
    });
  });
}
