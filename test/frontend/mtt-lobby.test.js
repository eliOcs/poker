import { aTimeout, fixture, expect, html, oneEvent } from "@open-wc/testing";
import "../../src/frontend/mtt-lobby.js";
import {
  createTournamentView,
  finishTournament,
} from "./mtt-lobby-test-helpers.js";

describe("phg-mtt-lobby", () => {
  const originalLocation = window.location.href;

  afterEach(() => {
    history.replaceState({}, "", originalLocation);
  });

  it("renders tournament details and current table assignment", async () => {
    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${createTournamentView()}
      ></phg-mtt-lobby>
    `);

    expect(element.querySelector("phg-edit-label").value).to.equal(
      "Friday Deepstack",
    );
    expect(element.textContent).to.include("#mtt123");
    expect(element.textContent).to.include("Open My Table");
    expect(element.textContent).to.include("Table 1");
    expect(element.textContent).to.include("Standings");
    expect(element.textContent).to.include("Lobby");
    const rebuyStat = [...element.querySelectorAll(".stat")].find(
      (stat) =>
        stat.querySelector(".label > span")?.textContent.trim() === "Rebuys",
    );
    expect(rebuyStat.querySelector(".value").textContent.trim()).to.equal("1");
    expect(element.textContent).to.include("Normal");
    expect(
      element
        .querySelector("#estimated-duration-tooltip")
        .textContent.replace(/\s+/g, " ")
        .trim(),
    ).to.equal("Estimated duration: 4h 20m play + 15m breaks.");
    const statLabels = [...element.querySelectorAll(".stat .label")].map(
      (label) => label.textContent.trim(),
    );
    expect(statLabels).to.include("Clock");
    expect(statLabels).not.to.include("Estimated Duration");
  });

  it("titles the browser tab after the tournament", async () => {
    await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${createTournamentView()}
      ></phg-mtt-lobby>
    `);

    expect(document.title).to.equal("Friday Deepstack | Pluton Poker");
  });

  it("before the start, lists entrants by name and shows the blind schedule without a clock", async () => {
    const view = createTournamentView();
    view.status = "registration";
    view.level = 1;
    view.tables = [];

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    const statLabels = [...element.querySelectorAll(".stat .label")].map(
      (label) => label.textContent.trim(),
    );
    expect(statLabels).not.to.include("Clock");
    const entrantHeaders = [...element.querySelectorAll(".entrants th")].map(
      (th) => th.textContent.trim(),
    );
    expect(entrantHeaders).to.deep.equal(["Player"]);
    expect(
      element.querySelector(".entrants tbody td").textContent.trim(),
    ).to.equal("Owner");

    const levels = element.querySelector("phg-tournament-levels-panel");
    await levels.updateComplete;
    const levelRows = [...levels.querySelectorAll("tbody tr")];
    expect(levelRows.length).to.equal(
      view.blindLevels.length + view.breakAfterLevels.length,
    );
    expect(levelRows.every((row) => row.classList.contains("next"))).to.equal(
      true,
    );
  });

  it("highlights the current level in the lobby schedule while running", async () => {
    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${createTournamentView()}
      ></phg-mtt-lobby>
    `);

    const levels = element.querySelector("phg-tournament-levels-panel");
    await levels.updateComplete;
    const currentRow = levels.querySelector("tbody tr.current");
    expect(currentRow.querySelector("td").textContent.trim()).to.equal("2");
  });

  it("shows late registration with accessible dynamic tooltips", async () => {
    const view = createTournamentView();
    view.currentPlayer = {
      isOwner: false,
      status: "not_registered",
    };
    view.actions.canRegister = true;

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    const lateRegister = [
      ...element.querySelectorAll(".action-row button.button"),
    ].find((button) => button.textContent.includes("Late Register"));
    expect(lateRegister).to.exist;
    const tooltipCases = [
      {
        triggerLabel: "Rebuy period details",
        tooltipId: "rebuy-period-tooltip",
        text: "Rebuys are allowed through level 4.",
      },
      {
        triggerLabel: "Late registration details",
        tooltipId: "late-registration-tooltip",
        text: "Late registration is allowed through level 4.",
      },
    ];

    for (const tooltipCase of tooltipCases) {
      const trigger = element.querySelector(
        `[aria-label="${tooltipCase.triggerLabel}"]`,
      );
      const tooltip = element.querySelector(`#${tooltipCase.tooltipId}`);
      expect(trigger.tagName).to.equal("BUTTON");
      expect(trigger.getAttribute("aria-describedby")).to.equal(
        tooltipCase.tooltipId,
      );
      expect(trigger.querySelector("svg")).to.exist;
      expect(trigger.querySelector("path").getAttribute("d")).to.equal(
        "M18 22H6V20H18V22ZM6 20H4V18H6V20ZM20 20H18V18H20V20ZM4 18H2V6H4V18ZM13 18H11V16H13V18ZM22 18H20V6H22V18ZM15 13H13V15H11V11H15V13ZM17 11H15V8H17V11ZM9 10H7V8H9V10ZM15 8H9V6H15V8ZM6 6H4V4H6V6ZM20 6H18V4H20V6ZM18 4H6V2H18V4Z",
      );
      expect(tooltip.getAttribute("role")).to.equal("tooltip");
      expect(tooltip.textContent.replace(/\s+/g, " ").trim()).to.equal(
        tooltipCase.text,
      );
      expect(getComputedStyle(tooltip).visibility).to.equal("hidden");

      trigger.focus();
      expect(document.activeElement).to.equal(trigger);
      expect(trigger.parentElement.matches(":focus-within")).to.equal(true);
      await aTimeout(150);
      expect(getComputedStyle(tooltip).visibility).to.equal("visible");
      trigger.blur();
    }
  });

  it("hides registration actions after the entry period closes", async () => {
    const view = createTournamentView();
    view.entryPeriodOpen = false;
    view.currentPlayer = {
      isOwner: false,
      status: "not_registered",
    };
    view.actions.canRegister = false;

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    expect(element.textContent).not.to.include("Late Register");
    expect(element.textContent).not.to.include("Late registration is allowed");
  });

  it("shows a queued running entrant as waiting for a table", async () => {
    const view = createTournamentView();
    const waitingEntrant = {
      playerId: "waiting",
      name: "Waiting Player",
      status: "registered",
      stack: 5000,
      netWinnings: -500,
    };
    view.entrants.push(waitingEntrant);
    view.standings.push(waitingEntrant);
    view.currentPlayer = {
      isOwner: false,
      status: "registered",
    };

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    expect(element.textContent).to.include("Waiting for table");
  });

  it("renders payouts from the backend-provided prize pool", async () => {
    const view = createTournamentView();
    view.entrants = Array.from({ length: 5 }, (_, index) => ({
      playerId: `p${index + 1}`,
    }));
    view.prizePool = 3000;

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    expect(element.textContent).to.include("1st: $24, 2nd: $6");
  });

  it("does not show a history drawer item in the lobby", async () => {
    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${createTournamentView()}
      ></phg-mtt-lobby>
    `);

    const drawerItems = Array.from(
      element.querySelectorAll("phg-navigation-drawer .drawer-main > *"),
    );
    expect(
      drawerItems.some((item) => item.textContent.includes("History")),
    ).to.equal(false);
  });

  it("signs each player's net result and leaves an even result unsigned", async () => {
    const view = createTournamentView();
    const [owner] = view.standings;
    view.standings = [
      { ...owner, netWinnings: 1000 },
      { ...owner, playerId: "p2", name: "Bob", netWinnings: -500 },
      { ...owner, playerId: "p3", name: "Cleo", netWinnings: 0 },
    ];

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    const standings = Array.from(element.querySelectorAll("table")).find(
      (table) => table.tHead.textContent.includes("Net"),
    );
    const netColumn = Array.from(standings.tHead.rows[0].cells).findIndex(
      (cell) => cell.textContent === "Net",
    );
    const netCells = Array.from(standings.tBodies[0].rows, (row) => ({
      text: row.cells[netColumn].textContent.trim(),
      style: row.cells[netColumn].className,
    }));
    expect(netCells).to.deep.equal([
      { text: "+$10", style: "positive" },
      { text: "-$5", style: "negative" },
      { text: "$0", style: "" },
    ]);
  });

  it("prefixes fallback player ids with #", async () => {
    const view = createTournamentView();
    view.standings = [
      {
        playerId: "mp9hladed7d1",
        name: "mp9hladed7d1",
        status: "seated",
        stack: 1500,
        tableId: "table1",
        seatIndex: 0,
        netWinnings: 0,
      },
    ];

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    expect(element.textContent).to.include("#mp9hladed7d1");
  });

  it("shows the owner name in the lobby header when available", async () => {
    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${createTournamentView()}
      ></phg-mtt-lobby>
    `);

    expect(element.textContent).to.include("Owner: Owner");
    expect(element.textContent).not.to.include("Owner: owner");
  });

  it("leaves the owner out of a finished tournament's header", async () => {
    const view = createTournamentView();
    finishTournament(view);

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    expect(element.textContent).not.to.include("Owner:");
  });

  for (const status of ["running", "finished"]) {
    it(`dates a ${status} tournament's header from its start`, async () => {
      const view = createTournamentView();
      if (status === "finished") finishTournament(view);

      const element = await fixture(html`
        <phg-mtt-lobby
          tournament-id="mtt123"
          .tournament=${view}
        ></phg-mtt-lobby>
      `);
      const meta = element.querySelector("header").textContent;

      expect(meta).to.include(
        `Started ${new Date(view.startedAt).toLocaleString()}`,
      );
      expect(meta).not.to.include("Created");
    });
  }

  it("dates a tournament's header from its creation before the start", async () => {
    const view = createTournamentView();
    view.status = "registration";
    view.tables = [];

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    expect(element.querySelector("header").textContent).to.include(
      `Created ${new Date(view.createdAt).toLocaleString()}`,
    );
  });

  it("shows how long a finished tournament took instead of its estimate", async () => {
    const view = createTournamentView();
    finishTournament(view);
    view.startedAt = "2026-03-14T10:05:00.000Z";
    view.endedAt = "2026-03-14T11:28:00.000Z";

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);
    const stats = [...element.querySelectorAll(".stat")].map((stat) =>
      stat.textContent.replace(/\s+/g, " ").trim(),
    );

    expect(stats).to.include("Duration 1h 23m");
    expect(stats).to.include("Speed Normal");
    expect(element.textContent).not.to.include("Estimated duration");
  });

  it("prefixes the owner id in the lobby header when no name is available", async () => {
    const view = createTournamentView();
    view.ownerId = "mp9hladed7d1";
    view.owner = { id: "mp9hladed7d1", name: undefined };
    view.entrants = [
      {
        playerId: "mp9hladed7d1",
        name: "mp9hladed7d1",
        status: "seated",
        stack: 1500,
        tableId: "table1",
        seatIndex: 0,
      },
    ];

    const element = await fixture(html`
      <phg-mtt-lobby tournament-id="mtt123" .tournament=${view}></phg-mtt-lobby>
    `);

    expect(element.textContent).to.include("Owner: #mp9hladed7d1");
  });

  it("uses the backend-provided owner name when available", async () => {
    const view = createTournamentView();
    view.ownerId = "mp9hladed7d1";
    view.owner = { id: "mp9hladed7d1", name: "Mika" };
    view.entrants = [
      {
        playerId: "mp9hladed7d1",
        name: "mp9hladed7d1",
        status: "seated",
        stack: 1500,
        tableId: "table1",
        seatIndex: 0,
      },
    ];

    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${view}
        .user=${{ id: "someone-else", name: "Current User" }}
      ></phg-mtt-lobby>
    `);

    expect(element.textContent).to.include("Owner: Mika");
  });

  it("links players in the MTT player table to their profile", async () => {
    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${createTournamentView()}
      ></phg-mtt-lobby>
    `);

    const playerLink = element.querySelector("td a");
    expect(playerLink.getAttribute("href")).to.equal("/players/owner");
  });

  it("dispatches navigation when opening a table", async () => {
    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${createTournamentView()}
      ></phg-mtt-lobby>
    `);

    setTimeout(() => {
      const buttons = Array.from(element.querySelectorAll("button.button"));
      const openButton = buttons.find((b) =>
        b.textContent.includes("Open My Table"),
      );
      openButton.click();
    });

    const event = await oneEvent(element, "navigate");
    expect(event.detail).to.deep.equal({
      path: "/mtt/mtt123/tables/table1",
    });
  });

  it("opens another table from its card or the drawer", async () => {
    const tournament = createTournamentView();
    tournament.tables.push({
      tableId: "table2",
      tableName: "Table 2",
      playerCount: 5,
      handNumber: 3,
      waiting: false,
      closed: false,
    });
    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${tournament}
      ></phg-mtt-lobby>
    `);
    const buttons = [...element.querySelectorAll("button")];
    const openTableTwo = buttons.find(
      (button) => button.textContent.trim() === "Open Table",
    );
    const tableTwoDrawerItem = buttons.find(
      (button) => button.textContent.trim() === "Table 2",
    );

    for (const button of [openTableTwo, tableTwoDrawerItem]) {
      const navigation = oneEvent(element, "navigate");
      button.click();
      expect((await navigation).detail).to.deep.equal({
        path: "/mtt/mtt123/tables/table2",
      });
    }
  });

  it("dispatches MTT actions from lobby controls", async () => {
    const view = createTournamentView();
    view.status = "registration";
    view.currentPlayer = {
      isOwner: true,
      status: "registered",
    };
    view.actions = {
      canRegister: false,
      canUnregister: true,
      canStart: true,
      canRename: true,
    };

    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${view}
        .user=${{ email: "owner@example.com" }}
      ></phg-mtt-lobby>
    `);

    const buttons = element.querySelectorAll(".action-row button.button");
    setTimeout(() => {
      buttons[0].click();
    });

    const event = await oneEvent(element, "mtt-action");
    expect(event.detail).to.deep.equal({ action: "unregister" });
  });

  it("dispatches rename requests from the editable title", async () => {
    const element = await fixture(html`
      <phg-mtt-lobby
        tournament-id="mtt123"
        .tournament=${createTournamentView()}
      ></phg-mtt-lobby>
    `);

    setTimeout(() => {
      element.querySelector("phg-edit-label").dispatchEvent(
        new CustomEvent("value-changed", {
          detail: { value: "Saturday Major" },
          bubbles: true,
        }),
      );
    });

    const event = await oneEvent(element, "mtt-rename");
    expect(event.detail).to.deep.equal({ name: "Saturday Major" });
  });
});
