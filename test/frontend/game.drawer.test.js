import { fixture, expect, html, oneEvent } from "@open-wc/testing";
import {
  createMockGameState,
  createMockGameAtFlop,
  createMockTournamentGameState,
  mockOccupiedSeat,
  mockSittingOutSeat,
  mockEmptySeat,
} from "./setup.js";

/**
 * @param {Element} root
 * @param {string} label
 */
const findDrawerButton = (root, label) =>
  [...root.querySelectorAll("phg-navigation-drawer button")].find(
    (button) =>
      button.textContent.trim() === label ||
      button.getAttribute("aria-label") === label,
  );

/** @param {object} ownSeat */
const tableWith = (ownSeat) =>
  createMockGameState({
    handNumber: 3,
    seats: [
      ownSeat,
      ...[1, 2, 3, 4, 5].map((seat) => ({
        ...mockEmptySeat,
        actions: [{ action: "sit", seat }],
      })),
    ],
  });

describe("phg-game drawer", () => {
  let element;
  let sent;

  beforeEach(async () => {
    element = await fixture(html`<phg-game game-id="t1"></phg-game>`);
    sent = [];
    element.addEventListener("game-action", (event) => sent.push(event.detail));
  });

  /** @param {Partial<import("../../src/frontend/index.js").Game>} props */
  async function show(props) {
    Object.assign(element, props);
    await element.updateComplete;
  }

  const dialog = (label) =>
    element.querySelector(`phg-modal dialog[aria-label="${label}"]`);

  it("opens the table ranking once a hand was played, and closes it", async () => {
    await show({ game: tableWith(mockOccupiedSeat) });

    findDrawerButton(element, "Rankings").click();
    await element.updateComplete;
    expect(dialog("Table Ranking").open).to.equal(true);

    dialog("Table Ranking").querySelector('[aria-label="Close"]').click();
    await element.updateComplete;

    expect(dialog("Table Ranking")).to.equal(null);
  });

  it("cancels a pending sit-out from the drawer", async () => {
    const game = createMockGameAtFlop();
    game.seats[0] = { ...game.seats[0], pendingSitOut: true };
    await show({ game });

    findDrawerButton(element, "Sitting Out").click();

    expect(sent).to.deep.equal([{ action: "cancelSitOut" }]);
  });

  it("leaves a cash table while sitting out", async () => {
    await show({ game: tableWith(mockSittingOutSeat) });

    findDrawerButton(element, "Leave").click();

    expect(sent).to.deep.equal([{ action: "leave" }]);
  });

  for (const [label, seat] of [
    ["Sit Out", mockOccupiedSeat],
    ["Sitting Out", { ...mockOccupiedSeat, pendingSitOut: true }],
    ["Leave", mockSittingOutSeat],
  ]) {
    it(`holds "${label}" until the server answers the previous action`, async () => {
      const toasts = [];
      element.addEventListener("toast", (event) => toasts.push(event.detail));
      await show({ game: tableWith(seat), actionPending: true });

      findDrawerButton(element, label).click();
      expect([...sent, ...toasts]).to.deep.equal([]);

      await show({ actionPending: false });
      findDrawerButton(element, label).click();
      expect(sent).to.have.length(1);
    });
  }

  for (const [kind, game] of [
    ["cash", tableWith(mockOccupiedSeat)],
    ["mtt", createMockTournamentGameState()],
  ]) {
    it(`opens and closes the ${kind} table's menu from its toggle`, async () => {
      await show({ gameKind: kind, tournamentId: "mtt123", game });
      const toggle = findDrawerButton(element, "Menu");
      const drawer = element.querySelector("phg-navigation-drawer");
      let wasOpen = drawer.hasAttribute("open");

      for (let click = 0; click < 2; click++) {
        toggle.click();
        await element.updateComplete;
        await drawer.updateComplete;

        expect(drawer.hasAttribute("open")).to.equal(!wasOpen);
        expect(toggle.getAttribute("aria-expanded")).to.equal(String(!wasOpen));
        wasOpen = !wasOpen;
      }
    });
  }

  describe("at a bot table", () => {
    const originalFetch = window.fetch;
    let requests;

    beforeEach(() => {
      requests = [];
      window.fetch = async (url, options) => {
        requests.push([url, options.method]);
        return new Response(null, { status: 204 });
      };
    });

    afterEach(() => {
      window.fetch = originalFetch;
    });

    it("ends the table and returns to Learn", async () => {
      await show({ gameKind: "bots", game: tableWith(mockOccupiedSeat) });
      expect(findDrawerButton(element, "Copy Link")).to.equal(undefined);

      const navigation = oneEvent(element, "navigate");
      findDrawerButton(element, "Leave table").click();

      expect((await navigation).detail).to.deep.equal({
        path: "/learn",
        replace: true,
      });
      expect(requests).to.deep.equal([["/api/learn/bots", "DELETE"]]);
    });

    it("stays at the table and reports when the table could not be ended", async () => {
      window.fetch = async () => new Response(null, { status: 500 });
      await show({ gameKind: "bots", game: tableWith(mockOccupiedSeat) });
      let navigated = false;
      element.addEventListener("navigate", () => {
        navigated = true;
      });
      const rejected = oneEvent(window, "unhandledrejection");

      findDrawerButton(element, "Leave table").click();

      expect((await rejected).reason.message).to.equal(
        "leaving the bot table failed: 500",
      );
      expect(navigated).to.equal(false);
    });
  });

  describe("at a tournament table", () => {
    beforeEach(async () => {
      await show({
        gameKind: "mtt",
        tournamentId: "mtt123",
        game: createMockTournamentGameState(),
      });
    });

    it("returns to the tournament lobby", async () => {
      const navigation = oneEvent(element, "navigate");
      findDrawerButton(element, "Lobby").click();

      expect((await navigation).detail).to.deep.equal({
        path: "/mtt/mtt123",
        allowMttLobby: true,
      });
    });

    for (const [label, event] of [
      ["Settings", "open-settings"],
      ["Sign in", "open-sign-in"],
      ["Sign up", "open-sign-up"],
    ]) {
      it(`requests ${event} from the drawer`, async () => {
        const requested = oneEvent(element, event);

        findDrawerButton(element, label).click();

        await requested;
      });
    }
  });
});
