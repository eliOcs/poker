import { describe, it } from "node:test";
import assert from "assert";
import * as Player from "../../../src/backend/poker/player.js";
import { DEFAULT_AVATAR } from "../../../src/shared/avatar.js";
import { getAvatarRevision } from "../../../src/backend/avatar.js";

describe("player", function () {
  describe("fromUser", function () {
    it("creates a player from a user", function () {
      const user = {
        id: "user-123",
        name: "Alice",
        settings: { volume: 0.5, vibration: true },
      };

      const player = Player.fromUser(user);

      assert.strictEqual(player.id, "user-123");
      assert.strictEqual(player.name, "Alice");
    });

    it("carries the revision of the user's avatar, so clients refetch it when it changes", function () {
      const user = {
        id: "user-321",
        name: "Cleo",
        settings: { avatar: DEFAULT_AVATAR },
      };

      const first = Player.fromUser(user);
      const again = Player.fromUser(user);

      assert.strictEqual(
        first.avatarRevision,
        getAvatarRevision(DEFAULT_AVATAR),
      );
      assert.strictEqual(again.avatarRevision, first.avatarRevision);
    });

    it("excludes settings from player", function () {
      const user = {
        id: "user-456",
        name: "Bob",
        settings: { volume: 1, vibration: true },
      };

      const player = Player.fromUser(user);

      assert.strictEqual(Object.keys(player).length, 2);
      assert.ok("id" in player);
      assert.ok("name" in player);
      assert.ok(!("settings" in player));
    });

    it("handles undefined name", function () {
      const user = {
        id: "user-789",
        name: undefined,
        settings: { volume: 0.75, vibration: true },
      };

      const player = Player.fromUser(user);

      assert.strictEqual(player.name, undefined);
    });
  });
});
