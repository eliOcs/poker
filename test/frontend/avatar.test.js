import { expect, fixture, html, waitUntil } from "@open-wc/testing";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import { getAvatarSpritePaths } from "../../src/frontend/avatar-sprite-loader.js";
import { loadPlayerAvatar } from "../../src/frontend/avatar-loader.js";
import "../../src/frontend/avatar.js";

/** @param {(typeof import("../../src/shared/avatar.js").BACKGROUND_COLORS)[number]} color */
const withBackground = (color) => ({
  ...DEFAULT_AVATAR,
  background: { color },
});

/** @param {HTMLCanvasElement} canvas */
const cornerColor = (canvas) => [
  ...canvas.getContext("2d").getImageData(0, 0, 1, 1).data,
];

describe("phg-avatar", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("selects only the sprite files used by the avatar", () => {
    const paths = getAvatarSpritePaths(DEFAULT_AVATAR);

    expect(paths).to.include("/assets/avatar/face/oval-skin.png");
    expect(paths).to.include("/assets/avatar/eyes/round-iris-left.png");
    expect(paths).to.include("/assets/avatar/eyes/round-iris-right.png");
    expect(paths).to.not.include("/assets/avatar/face/round-skin.png");
    expect(paths.some((path) => path.includes("sparkle"))).to.be.false;
    expect(paths.some((path) => path.includes("facial-hair"))).to.be.false;
  });

  it("fetches a player revision only once", async () => {
    let requestCount = 0;
    globalThis.fetch = async (url) => {
      if (url !== "/api/players/player1/avatar?revision=revision-1")
        return originalFetch(url);
      requestCount += 1;
      return {
        ok: true,
        json: async () => ({
          revision: "revision-1",
          avatar: DEFAULT_AVATAR,
        }),
      };
    };
    const [first, second] = await Promise.all([
      loadPlayerAvatar("player1", "revision-1"),
      loadPlayerAvatar("player1", "revision-1"),
    ]);

    expect(first).to.deep.equal(DEFAULT_AVATAR);
    expect(second).to.equal(first);
    expect(requestCount).to.equal(1);
  });

  it("asks for an avatar again after a failed load", async () => {
    const responses = [
      { ok: false },
      {
        ok: true,
        json: async () => ({ revision: "r1", avatar: DEFAULT_AVATAR }),
      },
    ];
    globalThis.fetch = async () => responses.shift();

    let failure;
    try {
      await loadPlayerAvatar("retryplayer", "r1");
    } catch (error) {
      failure = error;
    }

    expect(failure.message).to.equal("Unable to load player avatar");
    expect(await loadPlayerAvatar("retryplayer", "r1")).to.deep.equal(
      DEFAULT_AVATAR,
    );
  });

  it("rejects an avatar whose revision changed while it loaded", async () => {
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ revision: "r2", avatar: DEFAULT_AVATAR }),
    });

    let failure;
    try {
      await loadPlayerAvatar("changedplayer", "r1");
    } catch (error) {
      failure = error;
    }

    expect(failure.message).to.equal(
      "Player avatar revision changed while loading",
    );
  });

  it("loads and draws a configured player avatar", async () => {
    globalThis.fetch = async (url) => {
      if (url !== "/api/players/player2/avatar?revision=revision-2")
        return originalFetch(url);
      return {
        ok: true,
        json: async () => ({
          revision: "revision-2",
          avatar: withBackground("#8abeb7"),
        }),
      };
    };
    const element = await fixture(
      html`<phg-avatar playerId="player2" revision="revision-2"></phg-avatar>`,
    );
    const canvas = element.querySelector("canvas");

    await waitUntil(() => canvas.dataset.revision === "revision-2");

    expect(cornerColor(canvas)).to.deep.equal([0x8a, 0xbe, 0xb7, 255]);
  });

  it("draws a local avatar configuration", async () => {
    const element = await fixture(
      html`<phg-avatar .avatar=${withBackground("#b294bb")}></phg-avatar>`,
    );
    const canvas = element.querySelector("canvas");

    await waitUntil(() => canvas.hasAttribute("data-rendered"));

    expect(cornerColor(canvas)).to.deep.equal([0xb2, 0x94, 0xbb, 255]);
  });

  it("reports only the failure of the revision it still shows", async () => {
    let failSuperseded;
    globalThis.fetch = async (url) => {
      if (url.includes("/supersededplayer/avatar?")) {
        return new Promise((resolve) => {
          failSuperseded = () =>
            resolve({
              ok: true,
              json: async () => ({ revision: "r0", avatar: DEFAULT_AVATAR }),
            });
        });
      }
      if (url.includes("/failingplayer/avatar?")) return { ok: false };
      return {
        ok: true,
        json: async () => ({ revision: "r2", avatar: DEFAULT_AVATAR }),
      };
    };
    const reported = [];
    const record = (event) => {
      event.preventDefault();
      reported.push(event.reason.message);
    };
    window.addEventListener("unhandledrejection", record);
    try {
      const element = await fixture(
        html`<phg-avatar
          playerId="supersededplayer"
          revision="r1"
        ></phg-avatar>`,
      );
      Object.assign(element, { playerId: "currentplayer", revision: "r2" });
      await waitUntil(
        () => element.querySelector("canvas").dataset.revision === "r2",
      );
      failSuperseded();
      await loadPlayerAvatar("supersededplayer", "r1").catch(() => {});

      Object.assign(element, { playerId: "failingplayer", revision: "r3" });
      await waitUntil(() => reported.length > 0);

      expect(reported).to.deep.equal(["Unable to load player avatar"]);
    } finally {
      window.removeEventListener("unhandledrejection", record);
    }
  });

  it("redraws an avatar restored after removal without fetching it again", async () => {
    let requests = 0;
    globalThis.fetch = async () => {
      requests += 1;
      return {
        ok: true,
        json: async () => ({ revision: "restored", avatar: DEFAULT_AVATAR }),
      };
    };
    const element = await fixture(
      html`<phg-avatar
        playerId="restoredplayer"
        revision="restored"
      ></phg-avatar>`,
    );
    await waitUntil(() =>
      element.querySelector("canvas")?.hasAttribute("data-rendered"),
    );
    const original = element.querySelector("canvas").toDataURL();
    element.revision = undefined;
    await element.updateComplete;
    expect(element.querySelector("canvas")).to.not.exist;

    element.revision = "restored";
    await element.updateComplete;
    await waitUntil(() =>
      element.querySelector("canvas")?.hasAttribute("data-rendered"),
    );
    expect(element.querySelector("canvas").toDataURL()).to.equal(original);
    expect(requests).to.equal(1);
  });

  it("renders the sign-in icon when no avatar is configured", async () => {
    const element = await fixture(
      html`<phg-avatar label="No avatar selected"></phg-avatar>`,
    );
    const emptyAvatar = element.querySelector(".avatar-empty");

    expect(emptyAvatar).to.exist;
    expect(emptyAvatar.getAttribute("aria-label")).to.equal(
      "No avatar selected",
    );
    expect(emptyAvatar.querySelector("svg")).to.exist;
    expect(element.querySelector("canvas")).to.not.exist;
  });
});
