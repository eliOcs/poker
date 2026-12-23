import { describe, it } from "node:test";
import assert from "node:assert";
import { CHARON } from "../../src/backend/learn-coach.js";
import { findPlayerAvatar } from "../../src/backend/player-profile.js";
import { getAvatarRevision } from "../../src/backend/avatar.js";

describe("learn coach", () => {
  it("serves Charon's avatar under its revision, like a player's", () => {
    assert.strictEqual(findPlayerAvatar("charon"), CHARON.avatar);
    assert.strictEqual(
      CHARON.player.avatarRevision,
      getAvatarRevision(CHARON.avatar),
    );
  });
});
