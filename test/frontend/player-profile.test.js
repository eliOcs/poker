import { fixture, expect, html, oneEvent, waitUntil } from "@open-wc/testing";
import { sendKeys } from "@web/test-runner-commands";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import "../../src/frontend/player-profile.js";

describe("phg-player-profile", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("shows only the page background while loading", async () => {
    const element = await fixture(html`
      <phg-player-profile></phg-player-profile>
    `);

    expect(element.querySelector(".main .content")).to.exist;
    expect(element.querySelector(".panel")).to.not.exist;
    expect(element.textContent).to.not.include("Loading player");
  });

  it("renders recent games sorted data", async () => {
    const element = await fixture(html`
      <phg-player-profile
        .profile=${{
          id: "player1",
          name: "Alice",
          online: false,
          lastSeenAt: "2026-03-05T18:42:00.000Z",
          joinedAt: "2025-11-14T20:15:00.000Z",
          totalNetWinnings: 7500,
          totalHands: 8,
          recentGames: [
            {
              gameId: "tour123",
              tableId: "tour123",
              gameType: "sitngo",
              netWinnings: -500,
              handsPlayed: 3,
              lastPlayedAt: "2026-03-06T21:08:00.000Z",
              lastHandNumber: 12,
            },
            {
              gameId: "cash456",
              tableId: "cash456",
              gameType: "cash",
              netWinnings: 8000,
              handsPlayed: 5,
              lastPlayedAt: "2026-03-05T19:42:00.000Z",
              lastHandNumber: 44,
            },
          ],
        }}
      ></phg-player-profile>
    `);

    const rows = element.querySelectorAll("tbody tr");
    const avatar = element.querySelector("phg-avatar");

    expect(avatar.playerId).to.equal("player1");
    expect(avatar.revision).to.be.undefined;
    expect(avatar.querySelector(".avatar-empty")).to.exist;
    expect(
      avatar.querySelector(".avatar-empty").getAttribute("aria-label"),
    ).to.equal("Alice avatar");
    expect(rows.length).to.equal(2);
    expect(rows[0].textContent).to.include("Sit n Go");
    expect(rows[0].textContent).to.include("-$5");
    expect(rows[1].textContent).to.include("Cash");
    expect(rows[1].textContent).to.include("+$80");
  });

  it("titles the browser tab after the player", async () => {
    await fixture(html`
      <phg-player-profile
        .profile=${{
          id: "player1",
          name: "Alice",
          online: true,
          joinedAt: "2025-11-14T20:15:00.000Z",
          totalNetWinnings: 0,
          totalHands: 0,
          recentGames: [],
        }}
      ></phg-player-profile>
    `);

    expect(document.title).to.equal("Alice's poker profile | Pluton Poker");
  });

  it("passes the public avatar revision to the avatar renderer", async () => {
    globalThis.fetch = async (url) => {
      if (url !== "/api/players/player2/avatar?revision=avatar-revision")
        return originalFetch(url);
      return {
        ok: true,
        json: async () => ({
          revision: "avatar-revision",
          avatar: DEFAULT_AVATAR,
        }),
      };
    };
    const element = await fixture(html`
      <phg-player-profile
        .profile=${{
          id: "player2",
          name: "Bob",
          avatarRevision: "avatar-revision",
          online: true,
          joinedAt: "2026-03-05T18:42:00.000Z",
          totalNetWinnings: 0,
          totalHands: 0,
          recentGames: [],
        }}
      ></phg-player-profile>
    `);

    const avatar = element.querySelector("phg-avatar");

    expect(avatar.playerId).to.equal("player2");
    expect(avatar.revision).to.equal("avatar-revision");
    expect(avatar.label).to.equal("Bob avatar");
    await waitUntil(
      () =>
        avatar.querySelector("canvas")?.dataset.revision === "avatar-revision",
    );
  });

  const ROW_CASES = [
    {
      name: "a Sit & Go row opens the player's last hand",
      game: { tableId: "tour123", gameType: "sitngo" },
      label: "Sit n Go",
      path: "/history/tour123/12",
    },
    {
      name: "a tournament row opens the tournament lobby",
      game: { tableId: "table789", tournamentId: "mtt42", gameType: "mtt" },
      label: "Tournament",
      path: "/mtt/mtt42",
    },
  ];

  for (const { name, game, label, path } of ROW_CASES) {
    it(`labels and opens a recent game: ${name}`, async () => {
      const element = await fixture(html`
        <phg-player-profile
          .profile=${{
            id: "player1",
            name: "Alice",
            online: false,
            lastSeenAt: "2026-03-05T18:42:00.000Z",
            joinedAt: "2025-11-14T20:15:00.000Z",
            totalNetWinnings: -500,
            totalHands: 3,
            recentGames: [
              {
                gameId: game.tableId,
                netWinnings: -500,
                handsPlayed: 3,
                lastPlayedAt: "2026-03-06T21:08:00.000Z",
                lastHandNumber: 12,
                ...game,
              },
            ],
          }}
        ></phg-player-profile>
      `);
      const row = element.querySelector("tbody tr");

      const navigation = oneEvent(element, "navigate");
      row.click();

      expect(row.textContent).to.include(label);
      expect((await navigation).detail).to.deep.equal({ path });
    });
  }

  for (const [key, opened] of [
    ["Enter", ["/history/cash456/44"]],
    ["Space", ["/history/cash456/44"]],
    ["ArrowDown", []],
  ]) {
    it(`${opened.length ? "opens" : "keeps"} a recent game with ${key} on its focused row`, async () => {
      const element = await fixture(html`
        <phg-player-profile
          .profile=${{
            id: "player1",
            name: "Alice",
            online: true,
            joinedAt: "2025-11-14T20:15:00.000Z",
            totalNetWinnings: 0,
            totalHands: 1,
            recentGames: [
              {
                gameId: "cash456",
                tableId: "cash456",
                gameType: "cash",
                netWinnings: 0,
                handsPlayed: 1,
                lastPlayedAt: "2026-03-06T21:08:00.000Z",
                lastHandNumber: 44,
              },
            ],
          }}
        ></phg-player-profile>
      `);
      const paths = [];
      element.addEventListener("navigate", (event) =>
        paths.push(event.detail.path),
      );
      element.querySelector("tbody tr").focus();

      await sendKeys({ press: key });

      expect(paths).to.deep.equal(opened);
    });
  }

  for (const [ago, shown] of [
    [20 * 1000, "Last played this minute"],
    [3 * 60 * 60 * 1000, "Last played 3 hours ago"],
  ]) {
    it(`shows "${shown}" for an offline player`, async () => {
      const element = await fixture(html`
        <phg-player-profile
          .profile=${{
            id: "player1",
            name: "Alice",
            online: false,
            lastSeenAt: new Date(Date.now() - ago).toISOString(),
            joinedAt: "2025-11-14T20:15:00.000Z",
            totalNetWinnings: 0,
            totalHands: 0,
            recentGames: [],
          }}
        ></phg-player-profile>
      `);

      expect(element.textContent).to.include(shown);
    });
  }
});
