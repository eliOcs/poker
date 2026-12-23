import { readFileSync } from "node:fs";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import { Avatar } from "../../src/backend/avatar.js";
import { CHARON } from "../../src/backend/learn-coach.js";

const fixtures = JSON.parse(
  readFileSync(new URL("./avatars.json", import.meta.url), "utf8"),
);

// Saved output from the avatar editor, randomized once with fixtures.seed.
const avatars = fixtures.avatars.map((avatar) => Avatar.parse(avatar));

/**
 * Keep each fixture player's appearance stable across pages and test order.
 * Charon shows his own avatar, so the catalog reviews his design.
 */
export function getCatalogAvatar(playerId) {
  if (playerId === CHARON.player.id) {
    return { revision: CHARON.player.avatarRevision, avatar: CHARON.avatar };
  }
  if (playerId === "lz1abc12x9k2") {
    return { revision: "catalog-avatar", avatar: DEFAULT_AVATAR };
  }
  let hash = 0;
  for (const character of playerId) {
    hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
  }
  return {
    revision: fixtures.revision,
    avatar: avatars[hash % avatars.length],
  };
}
