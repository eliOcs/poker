import * as z from "zod";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import * as Store from "../../src/backend/store.js";
import { DEFAULT_SETTINGS } from "../../src/backend/user.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import {
  AVATAR_SCHEMA_VERSION,
  AVATAR_TYPES,
  DEFAULT_AVATAR,
} from "../../src/shared/avatar.js";
import {
  Avatar,
  getAvatarRevision,
  getUserAvatarRevision,
} from "../../src/backend/avatar.js";
import { AVATAR_SPRITE_PARTS } from "../../src/frontend/avatar-sprite-data.js";

describe("avatar configuration", () => {
  it("canonicalizes legacy configurations and normalizes colors", () => {
    const input = structuredClone(DEFAULT_AVATAR);
    delete input.schemaVersion;
    input.face.color = "#C98255";

    const avatar = Avatar.parse(input);

    assert.equal(avatar.schemaVersion, AVATAR_SCHEMA_VERSION);
    assert.equal(avatar.face.color, "#c98255");
    assert.deepEqual(Object.keys(avatar), Object.keys(DEFAULT_AVATAR));
  });

  it("rejects unknown properties and out-of-range adjustments", () => {
    const unknown = { ...structuredClone(DEFAULT_AVATAR), extra: true };
    assert.deepEqual(
      Avatar.safeParse(unknown).error?.issues.map(({ keys }) => keys),
      [["extra"]],
    );

    const unknownInPart = structuredClone(DEFAULT_AVATAR);
    unknownInPart.nose.color = "#c98255";
    assert.deepEqual(
      Avatar.safeParse(unknownInPart).error?.issues.map(({ path }) => path),
      [["nose"]],
    );

    const outOfRange = structuredClone(DEFAULT_AVATAR);
    outOfRange.eyes.spacing = 3;
    assert.deepEqual(
      Avatar.safeParse(outOfRange).error?.issues.map(({ path }) => path),
      [["eyes", "spacing"]],
    );
  });

  it("rejects a color outside the part's palette", () => {
    const offPalette = structuredClone(DEFAULT_AVATAR);
    offPalette.hair.color = "#ffffff";
    assert.deepEqual(
      Avatar.safeParse(offPalette).error?.issues.map(({ path }) => path),
      [["hair", "color"]],
    );
  });

  it("gives an avatar the same revision whatever order its keys come in", () => {
    const reordered = Object.fromEntries(
      Object.entries(structuredClone(DEFAULT_AVATAR))
        .reverse()
        .map(([key, value]) => [
          key,
          typeof value === "object"
            ? Object.fromEntries(Object.entries(value).reverse())
            : value,
        ]),
    );
    assert.equal(
      getAvatarRevision(Avatar.parse(reordered)),
      getAvatarRevision(DEFAULT_AVATAR),
    );
  });

  it("rejects a schema version it does not know", () => {
    const future = { ...structuredClone(DEFAULT_AVATAR), schemaVersion: 2 };
    assert.equal(Avatar.safeParse(future).success, false);
  });

  it("hashes canonical content and changes revision with appearance", () => {
    const legacy = structuredClone(DEFAULT_AVATAR);
    delete legacy.schemaVersion;
    legacy.face.color = "#C98255";
    const changed = structuredClone(DEFAULT_AVATAR);
    changed.face.size = 1;

    assert.equal(
      getAvatarRevision(Avatar.parse(legacy)),
      getAvatarRevision(DEFAULT_AVATAR),
    );
    assert.notEqual(
      getAvatarRevision(changed),
      getAvatarRevision(DEFAULT_AVATAR),
    );
    assert.equal(getUserAvatarRevision({ settings: {} }), undefined);
  });

  it("keeps shared allowed types aligned with drawable sprites", () => {
    for (const [partId, types] of Object.entries(AVATAR_TYPES)) {
      assert.deepEqual(Object.keys(AVATAR_SPRITE_PARTS[partId].styles), types);
    }
  });
});

describe("stored avatar configurations", () => {
  let directory;
  beforeEach(async () => {
    directory = await createTempDataDir();
    process.env.DATA_DIR = directory;
    Store.initialize();
  });
  afterEach(async () => {
    Store.close();
    await rm(directory, { recursive: true });
    restoreDataDir();
  });

  function insertStoredAvatar(id, avatar, settings = DEFAULT_SETTINGS) {
    const db = new DatabaseSync(`${directory}/poker.db`);
    try {
      db.prepare("INSERT INTO users (id, settings) VALUES (?, ?)").run(
        id,
        JSON.stringify({ ...settings, avatar }),
      );
    } finally {
      db.close();
    }
  }

  it("normalizes legacy avatars when reading saved users", () => {
    const avatar = structuredClone(DEFAULT_AVATAR);
    delete avatar.schemaVersion;
    avatar.face.color = "#C98255";
    insertStoredAvatar("legacy-avatar", avatar);
    assert.deepEqual(
      Store.loadUser("legacy-avatar").settings.avatar,
      DEFAULT_AVATAR,
    );
    assert.deepEqual(
      Store.loadUserProfile("legacy-avatar").settings.avatar,
      DEFAULT_AVATAR,
    );
  });

  it("rejects a stored setting the server does not offer", () => {
    insertStoredAvatar("cents", DEFAULT_AVATAR, {
      ...DEFAULT_SETTINGS,
      amountDisplay: "cents",
    });
    assert.throws(() => Store.loadUser("cents"), z.ZodError);
  });

  it("rejects invalid avatars read from storage", () => {
    insertStoredAvatar("invalid-avatar", { face: {} });
    assert.throws(() => Store.loadUser("invalid-avatar"), z.ZodError);
  });
});
