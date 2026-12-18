import { test, expect } from "./utils/fixtures.js";

const BOT_TABLE_URL = /\/learn\/bots\/[a-z0-9]+$/;

/**
 * @param {import("@playwright/test").Page} page
 * @param {import("@playwright/test").Locator} trigger
 * @param {{ actionPattern: RegExp, expectCombos: boolean }} options
 */
async function inspectActiveBotRange(
  page,
  trigger,
  { actionPattern, expectCombos },
) {
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: /Expected range/ });
  await expect(dialog.locator(".learn-range > *")).toHaveCount(169);
  await expect(dialog.locator(".bot-range-actions")).toContainText(
    actionPattern,
  );
  const cell = dialog.locator(".learn-opponent-cell button").first();
  await cell.click();
  const tooltip = dialog.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(/% probability/);
  await expect(tooltip).toContainText(/available\s+combination/);
  if (expectCombos) {
    await expect(tooltip.locator(".bot-range-combos li").first()).toContainText(
      /%/,
    );
  } else {
    await expect(tooltip.locator(".bot-range-combos")).toHaveCount(0);
  }
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
}

/**
 * @param {import("@playwright/test").Page} page
 * @param {import("@playwright/test").Locator} game
 * @param {{ expectPotOdds: boolean }} options
 */
async function inspectHandRankings(page, game, { expectPotOdds }) {
  await game.locator("button.current-hand-rank").click();
  const dialog = page.getByRole("dialog", { name: "Hand Rankings" });
  const panel = dialog.locator("phg-hand-rankings-panel");
  await expect(panel.locator("ol li")).toHaveCount(10);
  await expect(panel.locator('ol li.current[aria-current="true"]')).toHaveCount(
    1,
  );
  await expect(panel.locator(".hand-probability")).toHaveCount(10);
  await expect(panel.locator(".hand-probability").first()).toContainText(/%/);
  if (expectPotOdds) {
    await expect(panel.locator(".pot-odds")).toContainText(
      /Call .+ BB to win .+ BB/,
    );
    await expect(panel.locator(".pot-odds-formula")).toContainText(
      /\d+% to break even/,
    );
  } else {
    await expect(panel.locator(".pot-odds")).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

test("plays hands against bots at a private table", async ({
  player1,
  player2,
}) => {
  const page = player1.page;
  // The Learn page lists the training modes; one of them deals a bot table.
  await page.goto("/learn");
  await page.getByRole("link", { name: "Take a seat" }).click();
  await expect(page).toHaveURL(BOT_TABLE_URL);
  await expect(player1.game.locator("phg-seat")).toHaveCount(6);
  await expect(player1.game.locator("phg-seat .bot-badge")).toHaveCount(5);
  await expect(page.locator("#info-bar .info-type")).toHaveText("Bots");
  await expect(
    player1.game.locator("phg-seat.current-player .stack"),
  ).toContainText("BB");

  // The stand-in engine checks or calls, so every hand reaches showdown.
  const checkOrCallOnTurn = player1.actionPanel
    .getByRole("button", { name: /^(Check|Call)\b/ })
    .and(player1.actionPanel.locator(":not(.button--pre-action)"));
  const callOnTurn = player1.actionPanel
    .getByRole("button", { name: /^Call\b/ })
    .and(player1.actionPanel.locator(":not(.button--pre-action)"));
  const checkOnTurn = player1.actionPanel
    .getByRole("button", { name: /^Check\b/ })
    .and(player1.actionPanel.locator(":not(.button--pre-action)"));
  const inspectBotRange = player1.game
    .locator('button[aria-label$="expected range"]')
    .first();
  const boardCards = player1.game.locator("phg-board phg-card");

  // Facing a bet preflop, hand rankings show both river probabilities and pot odds.
  await expect(async () => {
    const facingBetPreflop =
      (await callOnTurn.isVisible()) && (await boardCards.count()) === 0;
    if (facingBetPreflop) return;
    if (await checkOrCallOnTurn.isVisible()) await checkOrCallOnTurn.click();
    expect(facingBetPreflop).toBe(true);
  }).toPass({ timeout: 20_000, intervals: [100] });
  await inspectHandRankings(page, player1.game, { expectPotOdds: true });

  // Inspect an active bot's preflop expected range, never the learner's seat.
  await expect(async () => {
    const canAct = await checkOrCallOnTurn.isVisible();
    const preflopReady =
      canAct &&
      (await inspectBotRange.isVisible()) &&
      (await boardCards.count()) === 0;
    if (preflopReady) return;
    if (canAct) await checkOrCallOnTurn.click();
    expect(preflopReady).toBe(true);
  }).toPass({ timeout: 20_000, intervals: [100] });
  await expect(
    player1.game.locator(
      'phg-seat.current-player button[aria-label$="expected range"]',
    ),
  ).toHaveCount(0);
  await inspectActiveBotRange(page, inspectBotRange, {
    actionPattern: /^\s*Preflop: [^·]*(checked|called|bet|raised)[^·]*$/,
    expectCombos: false,
  });

  // Advance to the turn so every bot has acted on preflop and flop, then verify
  // multi-street actions, postflop suit combos, and rankings without pot odds.
  await expect(async () => {
    const canCheckPostflop =
      (await checkOnTurn.isVisible()) && (await boardCards.count()) >= 4;
    if (canCheckPostflop) return;
    if (await checkOrCallOnTurn.isVisible()) await checkOrCallOnTurn.click();
    expect(canCheckPostflop).toBe(true);
  }).toPass({ timeout: 15_000, intervals: [100] });
  await inspectActiveBotRange(page, inspectBotRange, {
    actionPattern: /Preflop: .* · Flop: .*(checked|called|bet|raised)/,
    expectCombos: true,
  });
  await inspectHandRankings(page, player1.game, { expectPotOdds: false });

  const feedback = player1.actionPanel.locator(".decision-feedback");
  let gradedWhileWaiting = false;
  await expect(async () => {
    if (await checkOrCallOnTurn.isVisible()) await checkOrCallOnTurn.click();
    gradedWhileWaiting ||= (await feedback.allTextContents()).some((text) =>
      text.includes("Optimal"),
    );
    expect(await player1.getServerHandNumber()).toBeGreaterThanOrEqual(3);
  }).toPass({ timeout: 30_000, intervals: [100] });
  expect(gradedWhileWaiting).toBe(true);

  // The table chat follows the play, with nobody to talk to.
  await player1.withTableChat(async (chat) => {
    await expect(chat).toContainText(/Hand #\d+/);
    await expect(chat).toContainText(/:\s+(checks|calls)/);
    await expect(chat).toContainText(/:\s+wins\s/);
    await expect(chat.getByRole("textbox", { name: "Message" })).toHaveCount(0);
  });

  // Someone else with the link gets a table of their own, not this one.
  const tableUrl = page.url();
  await player2.page.goto(tableUrl);
  await expect(player2.page).toHaveURL(BOT_TABLE_URL);
  expect(player2.page.url()).not.toBe(tableUrl);

  // With no clock there is no sitting out: leaving ends the table, and it is
  // the drawer's only table action.
  await player1.openDrawer();
  await expect(
    player1.game.getByRole("button", { name: "Sit Out" }),
  ).toHaveCount(0);
  for (const name of ["New table", "Learn"]) {
    await expect(player1.game.getByRole("link", { name })).toHaveCount(0);
  }

  // The table keeps a record: rankings in big blinds, with a BB/100 column,
  // and the hand history.
  await player1.game.getByRole("button", { name: "Rankings" }).click();
  const rankings = player1.game.locator("phg-ranking-panel");
  await expect(rankings.locator("thead")).toContainText("BB/100");
  await expect(rankings.locator("tbody tr")).toHaveCount(6);
  await expect(rankings.locator("tbody tr").first()).toContainText("BB");
  await page.keyboard.press("Escape");
  await player1.openHistory();
  await player1.waitForHistoryLoaded();
  expect(await player1.getHistoryHandCount()).toBeGreaterThanOrEqual(2);
  await page.goBack();
  await expect(page).toHaveURL(tableUrl);

  await player1.openDrawer();
  await player1.game.getByRole("button", { name: "Leave table" }).click();
  await expect(page).toHaveURL(/\/learn$/);

  // Its URL resumes the table from its recorded hands, and it deals on.
  // The hand in progress at leaving was never recorded, so it is dealt anew.
  await page.goto(tableUrl);
  await expect(player1.game.locator("phg-seat .bot-badge")).toHaveCount(5);
  await expect(page).toHaveURL(tableUrl);
  await expect
    .poll(() => player1.getServerHandNumber(), { timeout: 15_000 })
    .toBeGreaterThanOrEqual(3);
});

test("stays at the same bot table after a dropped and failed reconnect", async ({
  player1,
}) => {
  const page = player1.page;
  let connections = 0;
  let dropInitial = () => {};

  await page.routeWebSocket(BOT_TABLE_URL, (browserSocket) => {
    connections += 1;
    if (connections === 2) {
      void browserSocket.close({ code: 1006 });
      return;
    }
    const serverSocket = browserSocket.connectToServer();
    browserSocket.onMessage((message) => serverSocket.send(message));
    serverSocket.onMessage((message) => browserSocket.send(message));
    if (connections === 1) {
      dropInitial = () => {
        void browserSocket.close({ code: 1006 });
      };
    }
  });

  await page.goto("/learn");
  await page.getByRole("link", { name: "Take a seat" }).click();
  await expect(page).toHaveURL(BOT_TABLE_URL);
  await expect(player1.game.locator("phg-seat .bot-badge")).toHaveCount(5);
  const tableUrl = page.url();

  dropInitial();

  await expect
    .poll(() => connections, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(3);
  await expect(page).toHaveURL(tableUrl);
  await expect(player1.game.locator("phg-seat .bot-badge")).toHaveCount(5);
  await expect(page.locator("phg-play-bots")).toHaveCount(0);
});

/**
 * Presses the browser's Back button. Playwright's `goBack` waits for the
 * navigation, which never comes while the page holds the traversal.
 * @param {import("@playwright/test").Page} page
 */
function pressBack(page) {
  void page.goBack().catch(() => {});
}

test("asks before going back from a seat at the bot table", async ({
  player1,
}) => {
  const page = player1.page;
  await page.goto("/learn");
  await page.getByRole("link", { name: "Take a seat" }).click();
  await expect(page).toHaveURL(BOT_TABLE_URL);
  await expect(player1.game.locator("phg-seat .bot-badge")).toHaveCount(5);
  const tableUrl = page.url();
  const dialog = page.getByRole("dialog", { name: "Leave the table?" });

  pressBack(page);
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(tableUrl);
  await dialog.getByRole("button", { name: "Stay" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(tableUrl);

  pressBack(page);
  await dialog.getByRole("button", { name: "Leave" }).click();
  await expect(page).toHaveURL(/\/learn$/);
  await expect(dialog).toHaveCount(0);
});
