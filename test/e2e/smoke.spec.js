import { test, expect } from "./utils/fixtures.js";
import {
  checkpointCoverage,
  startCoverage,
  stopCoverage,
} from "./utils/coverage.js";
import { createGame } from "./utils/game-helpers.js";
import { waitForLatestEmail } from "./utils/email.js";
import { takeRandomSocialAction } from "./utils/random-social-actions.js";
import { takeRandomCardAction } from "./utils/random-card-actions.js";

test.describe("Poker Game Smoke Test", () => {
  test("plays 3 hands with varied actions (check, call, raise, all-in)", async ({
    player1,
    player2,
    player3,
  }) => {
    // === CREATE AVATAR (Player 1) ===
    await checkpointCoverage(player1.page);
    await player1.page.goto("/");
    await player1.page.getByRole("button", { name: "Settings" }).click();
    await player1.page.getByRole("link", { name: "Change" }).click();
    await expect(player1.page).toHaveURL(/\/avatar$/);

    const avatarMaker = player1.page.locator("phg-avatar-maker");
    await expect(avatarMaker).toBeVisible();
    await avatarMaker.evaluate(
      (element) => /** @type {any} */ (element).assetsReady,
    );

    const lightSkin = avatarMaker.getByRole("button", { name: "Color 1" });
    await lightSkin.click();
    await expect(lightSkin).toHaveAttribute("aria-pressed", "true");

    await avatarMaker.getByRole("tab", { name: "Eyes" }).click();
    const beadyEyes = avatarMaker.getByRole("button", {
      name: "Beady",
      exact: true,
    });
    await beadyEyes.click();
    await expect(beadyEyes).toHaveAttribute("aria-pressed", "true");

    await avatarMaker.getByRole("tab", { name: "Nose" }).click();
    await avatarMaker.getByRole("button", { name: "Move down Nose" }).click();
    await expect(
      avatarMaker.getByRole("group", { name: "Position: 1" }),
    ).toBeVisible();

    await avatarMaker.getByRole("button", { name: "Done" }).click();
    await expect(player1.page).toHaveURL(/\/\?modal=settings$/);
    await expect(
      player1.page.getByRole("heading", { name: "Settings" }),
    ).toBeVisible();
    await player1.page.getByRole("button", { name: "Save" }).click();
    // Saving closes Settings through browser history before we navigate again.
    await expect(
      player1.page.getByRole("heading", { name: "Settings" }),
    ).toBeHidden();
    await expect(player1.page).toHaveURL(/\/$/);

    await player1.page.getByRole("button", { name: "Settings" }).click();
    await checkpointCoverage(player1.page);
    await player1.page.reload();
    await expect(
      player1.page.getByRole("heading", { name: "Settings" }),
    ).toBeVisible();
    await player1.page.getByRole("button", { name: "Save" }).click();
    await expect(player1.page).toHaveURL(/\/$/);

    // Create game via UI with $0.05/$0.10 stakes (index 2)
    await createGame(player1, { stakesIndex: 2 });
    expect(await player1.getStakes()).toBe("$0.05/$0.10");

    const gameUrl = await player1.copyGameLink();
    await player2.joinGameByUrl(gameUrl);
    await player3.joinGameByUrl(gameUrl);

    await player1.sitAnywhere();
    await player2.sitAnywhere();
    await player1.buyIn(20);
    await player2.buyIn(20);

    await player1.saveSettings({ name: "Player 1", volumeLabel: "25%" });
    await player2.setName("Player 2");
    const playerAvatar = player1.mySeat.locator("phg-avatar canvas");
    await expect(playerAvatar).toBeVisible();
    await expect(playerAvatar).toHaveAttribute("data-revision", /.+/);
    const firstRevision = String(
      await playerAvatar.getAttribute("data-revision"),
    );
    const player1AvatarSeenByPlayer2 = player2.game
      .locator("phg-seat", { hasText: "Player 1" })
      .locator("phg-avatar canvas");
    await expect(player1AvatarSeenByPlayer2).toHaveAttribute(
      "data-revision",
      firstRevision,
    );
    await player1.saveSettings({ randomizeAvatar: true });
    await expect(player1AvatarSeenByPlayer2).not.toHaveAttribute(
      "data-revision",
      firstRevision,
    );

    const player1Email = "player1@example.com";
    const player1StackBeforeSignIn = await player1.getStack();
    const [signInEmail] = await Promise.all([
      waitForLatestEmail(player1Email),
      player1.requestSignIn(player1Email),
    ]);
    await player1.completeSignInFromEmail(signInEmail.html);
    await expect(player1.mySeat).toBeVisible();
    expect(await player1.getStack()).toBe(player1StackBeforeSignIn);
    await player1.openDrawer();
    await expect(
      player1.game.getByRole("button", { name: "Sign in" }),
    ).toHaveCount(0);
    await player1.closeDrawer();

    await player1.startGame();

    // RNG_SEED=12345 makes everything deterministic.
    // Heads-up positions: P1=seat0, P2=seat1, button alternates each hand.
    // act() auto-waits for the action button via Playwright.

    const holeCards = (player) =>
      player.mySeat.locator(
        ".hole-cards phg-card:not(.hidden):not(.placeholder)",
      );
    const boardCards = player1.board.locator(
      ".community-cards phg-card:not(.placeholder)",
    );

    // === HAND 1: Check/Call (P1=SB, P2=BB) ===
    await expect(holeCards(player1)).toHaveCount(2);
    await expect(holeCards(player2)).toHaveCount(2);

    // Preflop: SB calls, BB checks
    // While waiting, P2 sends an emote (not their turn yet)
    const nextSocialAt = new Map();
    expect(
      await takeRandomSocialAction(player2, nextSocialAt, () => 0.2),
    ).toEqual({
      action: "emote",
      value: "😎",
    });
    const emoteBubble = player2.mySeat.locator(".emote-bubble");
    await expect(emoteBubble).toBeVisible();
    await expect(emoteBubble).toHaveText("😎");

    // The shared bot helper should not send again until its cooldown expires.
    expect(await takeRandomSocialAction(player2, nextSocialAt)).toBeNull();
    nextSocialAt.set(player2, 0);
    const chat = await takeRandomSocialAction(
      player2,
      nextSocialAt,
      () => 0.99,
    );
    expect(chat).toEqual({
      action: "chat",
      value: "I came for the cards, stayed for the company.",
    });
    const chatBubble = player2.mySeat.locator(".chat-bubble");
    await expect(chatBubble).toBeVisible();
    await expect(chatBubble).toHaveText(chat.value);
    await expect(player1.game.locator(".chat-bubble")).toHaveText(chat.value);

    // The talk reaches everyone's table chat, the spectator's too, who
    // reads it but cannot talk.
    for (const reader of [player1, player3]) {
      await reader.withTableChat(async (log) => {
        await expect(log).toContainText(/Player 2:\s+😎/);
        await expect(log).toContainText(`Player 2: ${chat.value}`);
      });
    }
    await player3.withTableChat((log) =>
      expect(log.getByRole("textbox", { name: "Message" })).toHaveCount(0),
    );

    // Player 2 holds the mic for a second: Player 1 hears the clip, and
    // every table chat notes who talked.
    await player1.page.evaluate(() => {
      const decode = AudioContext.prototype.decodeAudioData;
      Object.assign(window, { heard: [] });
      AudioContext.prototype.decodeAudioData = async function (clip) {
        const audio = await decode.call(this, clip);
        /** @type {any} */ (window).heard.push(audio.duration);
        return audio;
      };
    });
    await player2.withTableChat(async (chat) => {
      await chat.getByRole("button", { name: "Hold to talk" }).hover();
      await player2.page.mouse.down();
      await player2.page.waitForTimeout(1000);
      await player2.page.mouse.up();
    });
    await expect
      .poll(() =>
        player1.page.evaluate(() => /** @type {any} */ (window).heard),
      )
      .toEqual([expect.closeTo(1, 0)]);
    for (const reader of [player1, player3]) {
      await reader.withTableChat((log) =>
        expect(log).toContainText(/Player 2:\s+talks/),
      );
    }

    await player1.act("call");
    await player2.act("check");

    // Flop: BB acts first postflop
    await expect(boardCards).toHaveCount(3);
    await player2.act("check");
    await player1.act("check");

    // Turn
    await expect(boardCards).toHaveCount(4);
    await player2.act("check");
    await player1.act("check");

    // River
    await expect(boardCards).toHaveCount(5);
    await player2.act("check");
    await player1.act("check");

    // === SIT OUT / SIT IN (between hands) ===
    // Sitting out cancels the auto-start countdown (only 1 active player)
    await player1.sitOut();
    expect(await player1.isSittingOut()).toBeTruthy();
    await player1.sitIn();
    expect(await player1.isSittingOut()).toBeFalsy();
    await player1.startGame();

    // === HAND 2: Raises (P2=SB, P1=BB) ===
    await expect(holeCards(player1)).toHaveCount(2);
    await expect(holeCards(player2)).toHaveCount(2);

    // Preflop: SB raises using "3 BB" preset, BB calls
    await player2.actWithPreset("raise", "3 BB");
    await player1.act("call");

    // Flop: BB bets using "Pot" preset, SB raises by typing amount, BB calls
    await expect(boardCards).toHaveCount(3);
    await player1.actWithPreset("bet", "Pot");
    await player2.actWithAmount("raise", 1.2);
    await player1.act("call");

    // Turn: BB checks, SB checks
    await expect(boardCards).toHaveCount(4);
    await player1.act("check");
    await player2.act("check");

    // River: BB checks, SB checks
    await expect(boardCards).toHaveCount(5);
    await player1.act("check");
    await player2.act("check");

    // === HAND 3: All-in (P1=SB, P2=BB) ===
    await player1.waitForHandStart();
    await expect(holeCards(player1)).toHaveCount(2);
    await expect(holeCards(player2)).toHaveCount(2);

    // P3 joins mid-hand: buys in now, sits this hand out, is dealt the next
    await player3.sitAnywhere();
    await player3.buyIn(20);
    await expect(player3.mySeat.locator(".stack")).toHaveText("$2");
    await expect(player3.board.locator(".phase")).toHaveText(/preflop/i);
    await expect(holeCards(player3)).toHaveCount(0);
    await player3.setName("Player 3");

    // Preflop: SB goes all-in, BB calls. Earlier hand winners determine
    // whether calling uses BB's whole stack and is labeled All-In.
    await player1.act("allIn");
    await player2.actionPanel
      .getByRole("button", { name: /^(Call|All-In) \$/ })
      .click();

    // Wait for all-in runout to complete (5 board cards)
    await expect(boardCards).toHaveCount(5);

    // The showdown reaches the table chat: both hands, then the winner's.
    await player1.withTableChat(async (log) => {
      await expect(log).toContainText(/Player 1:\s+shows/);
      await expect(log).toContainText(/Player 2:\s+shows/);
      await expect(log).toContainText(/wins \$[\d.]+ with /);
    });

    // === DISCONNECT / CALL CLOCK / RECONNECT ===
    await expect(boardCards).toHaveCount(0);

    // === HAND 4: Disconnect + Call Clock (3 players, P2=SB, P1=BB, P3=UTG) ===
    await player3.waitForHandStart();
    await expect(holeCards(player3)).toHaveCount(2);

    // Preflop: P2 (SB) calls, then it's P3's turn
    await player2.act("call");

    // P3 disconnects during their turn
    await stopCoverage(player3.page);
    await player3.page.close();

    // P1 and P2 see P3 as disconnected
    const p3DisconnectedOnP1 = player1.game.locator(
      "phg-seat:nth-child(3).disconnected",
    );
    await expect(p3DisconnectedOnP1).toBeVisible();

    // Wait for "Call the clock" to become available
    // eslint-disable-next-line
    await player1.page.waitForTimeout(2_000);
    const callClockBtn = player1.actionPanel.getByRole("button", {
      name: "Call the clock",
    });
    await callClockBtn.click();

    // Wait for clock to expire and P3 to auto-fold
    // eslint-disable-next-line
    await player1.page.waitForTimeout(7_000);

    // P3 is auto-folded — P1 (BB) closes preflop, then check through remaining streets
    await player1.act("check");

    await expect(boardCards).toHaveCount(3);
    await player1.act("check");
    await player2.act("check");

    await expect(boardCards).toHaveCount(4);
    await player1.act("check");
    await player2.act("check");

    await expect(boardCards).toHaveCount(5);
    await player1.act("check");
    await player2.act("check");

    // === HAND 5: Sit In Mid-Hand (P1=SB, P2=BB — P3 sitting out) ===
    // Wait for hand 5 to auto-start before reconnecting P3.
    // This ensures sitOutDisconnectedPlayers() has already run,
    // preventing a race where P3 reconnects before being sat out.
    await player1.waitForHandStart();

    // P3 reconnects via the landing page and is redirected back to the active table
    const gameId = player1.page
      .url()
      .match(/\/(?:cash|sitngo)\/([a-z0-9]+)/)?.[1];
    const p3Page = await player3.context.newPage();
    await startCoverage(p3Page);
    player3.page = p3Page;
    await checkpointCoverage(player3.page);
    await player3.page.goto("/");
    await expect(player3.page).toHaveURL(new RegExp(`/cash/${gameId}$`));
    await player3.game.waitFor();
    await player3.board.waitFor();

    // P3 sees they are sitting out (sat out automatically when disconnected)
    expect(await player3.isSittingOut()).toBeTruthy();

    // The new page gets the table chat as it stood, with the fold the clock
    // made for P3 while away.
    await player3.withTableChat(async (log) => {
      await expect(log).toContainText(/Hand #4\b/);
      await expect(log).toContainText(/Player 3:\s+folds/);
    });

    // P3 sits in while the hand is in progress
    await player3.sitIn();
    expect(await player3.isSittingOut()).toBeFalsy();

    // Preflop: P1 (SB) calls, P2 (BB) checks
    await player1.act("call");
    await player2.act("check");

    // Flop/Turn/River: check through
    await expect(boardCards).toHaveCount(3);
    await player2.act("check");
    await player1.act("check");

    await expect(boardCards).toHaveCount(4);
    await player2.act("check");
    await player1.act("check");

    await expect(boardCards).toHaveCount(5);
    await player2.act("check");
    await player1.act("check");

    // === HAND 6: P3 dealt in (3 players) ===
    await expect(holeCards(player3)).toHaveCount(2);

    // === VERIFY HAND HISTORY (Player 1 - desktop) ===
    await player1.openHistory();
    await player1.waitForHistoryLoaded();
    expect(await player1.getHistoryHandCount()).toBeGreaterThanOrEqual(3);
    expect(await player1.getHistoryPlayerCount()).toBeGreaterThanOrEqual(2);

    // Desktop: sidebar is visible, nav bar is hidden
    const history1 = player1.history;
    const activeItem = () => history1.locator(".hand-item.active");
    await expect(activeItem()).toHaveCount(1);

    // Click hand #1 in sidebar
    await history1.locator(".hand-item", { hasText: "#1" }).click();
    await expect(activeItem().locator(".hand-number")).toHaveText("#1");

    // Navigate forward with arrow keys
    await player1.page.keyboard.press("ArrowRight");
    await expect(activeItem().locator(".hand-number")).toHaveText("#2");

    // === VERIFY HAND HISTORY (Player 2 - mobile viewport) ===
    // Use URL navigation since drawer History button may be outside mobile viewport
    await player2.goToHistory(gameId);
    // On mobile, sidebar is hidden — use nav-bar to verify history loaded
    const history2 = player2.history;
    const navNumber = history2.locator(".nav-number");
    const prevBtn = history2.locator('.nav-btn[title="Previous hand"]');
    const nextBtn = history2.locator('.nav-btn[title="Next hand"]');

    // Next button disabled at last hand
    await expect(nextBtn).toBeDisabled();

    // Navigate to previous hand
    await prevBtn.click();
    const navText = await navNumber.textContent();
    expect(navText).toMatch(/#\d+/);

    // Previous hand navigation works
    await nextBtn.click();
    await expect(nextBtn).toBeDisabled();

    // === VERIFY SIGNED-IN ACCOUNT LINK ===
    await player1.joinGame(gameId);
    await expect(player1.game.locator(".drawer-account")).toContainText(
      "Profile",
    );
    const accountPath = await player1.game
      .locator(".drawer-account")
      .getAttribute("href");
    const profilePagePromise = player1.context.waitForEvent("page");
    await player1.game.locator(".drawer-account").click();
    const profilePage = await profilePagePromise;
    await startCoverage(profilePage);
    await profilePage.waitForLoadState("domcontentloaded");
    expect(accountPath).toMatch(/^\/players\/[a-z0-9]+$/);
    await expect(profilePage).toHaveURL(new RegExp(`${accountPath}$`));
    await expect(profilePage.locator("phg-player-profile")).toBeVisible();

    await profilePage.getByRole("button", { name: "Settings" }).click();
    await expect(profilePage).toHaveURL(
      /\/players\/[a-z0-9]+\?modal=settings$/,
    );
    await checkpointCoverage(profilePage);
    await profilePage.reload();
    await expect(profilePage.locator("phg-player-profile")).toBeVisible();
    await expect(
      profilePage.locator("#profile-settings-name-input"),
    ).toHaveValue("Player 1");
    await expect(
      profilePage.locator(".volume-slider").first().locator("label.active"),
    ).toHaveText("25%");
    await stopCoverage(profilePage);
  });
});

for (const { name, roll, revealedIndexes, decisionSeat = 0 } of [
  { name: "muck", roll: 0, revealedIndexes: [] },
  { name: "show first card", roll: 0.3, revealedIndexes: [0] },
  { name: "show second card", roll: 0.6, revealedIndexes: [1] },
  { name: "show both cards", roll: 0.99, revealedIndexes: [0, 1] },
  {
    name: "muck as the uncontested winner",
    roll: 0,
    revealedIndexes: [],
    decisionSeat: 1,
  },
]) {
  test(`random bots can ${name} outside their betting turn`, async ({
    player1,
    player2,
  }) => {
    await createGame(player1);
    await player2.joinGameByUrl(await player1.copyGameLink());
    await player1.sitAnywhere();
    await player2.sitAnywhere();
    await player1.buyIn(100);
    await player2.buyIn(100);
    await player1.startGame();
    await player1.waitForTurn();

    // Ordinary betting buttons must never be selected by this helper.
    expect(await takeRandomCardAction(player1)).toBeNull();
    const players = [player1, player2];
    const decidingPlayer = players[decisionSeat];
    const observingPlayer = players[1 - decisionSeat];
    const cards = await decidingPlayer.mySeat
      .locator(".hole-cards phg-card")
      .evaluateAll((elements) => elements.map((element) => element.card));
    expect(cards).toHaveLength(2);

    // Sitting out, the observer starts no next hand that would clear the
    // cards shown at this one's end before they can be checked.
    await observingPlayer.openDrawer();
    await observingPlayer.game.getByRole("button", { name: "Sit Out" }).click();
    await observingPlayer.openDrawer();
    await expect(
      observingPlayer.game.getByRole("button", { name: "Sitting Out" }),
    ).toBeVisible();
    await observingPlayer.closeDrawer();

    await player1.act("fold");
    await expect(decidingPlayer.cardDecisionButtons).toHaveCount(4);
    expect(await decidingPlayer.isMyTurn()).toBe(false);
    expect(await takeRandomCardAction(decidingPlayer, () => roll)).toBe(
      revealedIndexes.length === 0 ? "muck" : "show",
    );
    await expect(decidingPlayer.cardDecisionButtons).toHaveCount(0);

    // Verify what the opponent sees, including which individual card was shown.
    const observedCards = observingPlayer.game.locator(
      `phg-seat[data-seat="${decisionSeat}"] .hole-cards phg-card`,
    );
    await expect
      .poll(() =>
        observedCards.evaluateAll((elements) =>
          elements
            .map((element) => element.card)
            .filter((card) => card !== "??"),
        ),
      )
      .toEqual(revealedIndexes.map((index) => cards[index]));
    await expect(observedCards).toHaveCount(
      revealedIndexes.length === 0 ? 0 : 2,
    );
    await expect(
      decidingPlayer.mySeat.locator(".hole-cards phg-card"),
    ).toHaveCount(2);
    expect(await takeRandomCardAction(decidingPlayer)).toBeNull();
  });
}
