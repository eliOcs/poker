import { fixture, expect, html, oneEvent } from "@open-wc/testing";
import "../../src/frontend/mtt-lobby.js";
import { createTournamentView } from "./mtt-lobby-test-helpers.js";

/** @param {object} view @param {object} [user] */
function renderLobby(view, user = { email: "owner@example.com" }) {
  return fixture(html`
    <phg-mtt-lobby
      tournament-id="mtt123"
      .tournament=${view}
      .user=${user}
    ></phg-mtt-lobby>
  `);
}

/** @param {Element} root @param {string} label */
const findButton = (root, label) =>
  [...root.querySelectorAll("button")].find(
    (button) =>
      button.textContent.replace(/\s+/g, " ").trim() === label ||
      button.getAttribute("aria-label") === label,
  );

/** @param {Element} element */
const text = (element) => element.textContent.replace(/\s+/g, " ");

describe("phg-mtt-lobby states", () => {
  for (const [state, changes, shown] of [
    ["on a break", { onBreak: true, timeToNextLevel: 90 }, "Break 1:30"],
    ["with a break pending", { pendingBreak: true }, "Level 2 • Break pending"],
  ]) {
    it(`shows the clock ${state}`, async () => {
      const element = await renderLobby({
        ...createTournamentView(),
        ...changes,
      });

      expect(text(element)).to.include(shown);
    });
  }

  it("starts the tournament for its owner", async () => {
    const view = createTournamentView();
    view.status = "registration";
    view.tables = [];
    view.currentPlayer = { isOwner: true, status: "registered" };
    view.actions = { ...view.actions, canStart: true };
    const element = await renderLobby(view);

    const action = oneEvent(element, "mtt-action");
    findButton(element, "Start Tournament").click();

    expect((await action).detail).to.deep.equal({ action: "start" });
  });

  for (const label of ["Show History", "Show My Last Table"]) {
    it(`opens a closed table's history from ${label}`, async () => {
      const view = createTournamentView();
      view.tables = [{ ...view.tables[0], closed: true }];
      const element = await renderLobby(view);

      const navigation = oneEvent(element, "navigate");
      findButton(element, label).click();

      expect((await navigation).detail).to.deep.equal({
        path: "/history/table1",
      });
    });
  }

  it("drops a register link for a player who already registered", async () => {
    const view = createTournamentView();
    view.status = "registration";
    view.tables = [];
    view.currentPlayer = { isOwner: false, status: "registered" };
    history.replaceState({}, "", "/mtt/mtt123?action=register");
    const actions = [];
    const element = document.createElement("phg-mtt-lobby");
    element.addEventListener("mtt-action", (event) => actions.push(event));
    Object.assign(element, {
      tournamentId: "mtt123",
      tournament: view,
      user: { email: "player@example.com" },
    });

    try {
      await fixture(element);

      expect(window.location.search).to.equal("");
      expect(actions).to.deep.equal([]);
    } finally {
      history.replaceState({}, "", "/");
    }
  });

  describe("drawer", () => {
    for (const [label, event] of [
      ["Settings", "open-settings"],
      ["Sign in", "open-sign-in"],
      ["Sign up", "open-sign-up"],
    ]) {
      it(`requests ${event}`, async () => {
        const element = await renderLobby(createTournamentView(), {
          id: "guest",
        });
        const requested = oneEvent(element, event);

        findButton(
          element.querySelector("phg-navigation-drawer"),
          label,
        ).click();

        await requested;
      });
    }

    it("opens when the window widens and closes when it narrows", async () => {
      const media = Object.assign(new EventTarget(), { matches: false });
      const originalMatchMedia = window.matchMedia;
      window.matchMedia = () => media;
      try {
        const element = await renderLobby(createTournamentView());
        const drawer = element.querySelector("phg-navigation-drawer");

        for (const matches of [true, false]) {
          media.dispatchEvent(Object.assign(new Event("change"), { matches }));
          await element.updateComplete;
          await drawer.updateComplete;

          expect(drawer.hasAttribute("open")).to.equal(matches);
        }
      } finally {
        window.matchMedia = originalMatchMedia;
      }
    });

    it("opens and closes from its toggle", async () => {
      const element = await renderLobby(createTournamentView());
      const drawer = element.querySelector("phg-navigation-drawer");
      const toggle = findButton(drawer, "Menu");
      let wasOpen = drawer.hasAttribute("open");

      for (let click = 0; click < 2; click++) {
        toggle.click();
        await element.updateComplete;
        await drawer.updateComplete;

        expect(drawer.hasAttribute("open")).to.equal(!wasOpen);
        wasOpen = !wasOpen;
      }
    });
  });
});
