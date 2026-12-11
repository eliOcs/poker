import { expect } from "@open-wc/testing";
import { titleTabAfterTable } from "../../src/frontend/table-title.js";
import { createTournamentView } from "./mtt-lobby-test-helpers.js";

describe("table title", () => {
  const game = {
    blinds: { ante: 0, small: 25, big: 50 },
    tournament: { buyIn: 500 },
  };

  beforeEach(() => {
    document.title = "Page";
  });

  it("names a cash table's stakes and a Sit & Go's buy-in", () => {
    titleTabAfterTable({ game, gameKind: "cash" });
    const cash = document.title;
    titleTabAfterTable({ game, gameKind: "sitngo" });

    expect(cash).to.equal("$0.25/$0.50 cash game | Pluton Poker");
    expect(document.title).to.equal("$5 Sit & Go | Pluton Poker");
  });

  it("names a tournament table after the table and its tournament", () => {
    titleTabAfterTable({
      game,
      gameKind: "mtt",
      gameId: "table1",
      mttTournament: createTournamentView(),
    });

    expect(document.title).to.equal("Table 1, Friday Deepstack | Pluton Poker");
  });

  it("keeps the page's title until it knows the table, and at bot tables", () => {
    titleTabAfterTable({ gameKind: "cash" });
    titleTabAfterTable({ game, gameKind: "mtt" });
    titleTabAfterTable({ game, gameKind: "bots" });

    expect(document.title).to.equal("Page");
  });
});
