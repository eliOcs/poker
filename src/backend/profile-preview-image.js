import { GlobalFonts, createCanvas, loadImage } from "@napi-rs/canvas";
import { formatSignedCurrency } from "../shared/currency.js";
import { PERSON_ICON } from "../shared/person-icon.js";
import { drawAvatarImage } from "./avatar-image.js";

/**
 * @typedef {import("@napi-rs/canvas").SKRSContext2D} Context
 * @typedef {import("../shared/page-meta.js").ProfileSummary} ProfileSummary
 */

export const PREVIEW_WIDTH = 1200;
export const PREVIEW_HEIGHT = 630;
const FONT = "Press Start 2P";
const MARGIN = 59;
const AVATAR_SIZE = PREVIEW_HEIGHT - 2 * MARGIN;
const TEXT_X = 2 * MARGIN + AVATAR_SIZE;
const TEXT_WIDTH = PREVIEW_WIDTH - TEXT_X - MARGIN;
const COLORS = {
  background: "#1a1a2e",
  frame: "#0f0f1a",
  emptyAvatar: "#8888aa",
  name: "#ffffff",
  label: "#a0a0b8",
  value: "#ffffff",
  positive: "#33aa55",
  negative: "#cc3333",
};

GlobalFonts.registerFromPath("src/frontend/fonts/press-start-2p.woff2", FONT);
const logo = loadImage("src/frontend/logo.png");

/**
 * A profile's link-preview picture: the player's avatar, name and results.
 * Without an avatar, the person icon stands in for it, as in the browser.
 * @param {ProfileSummary} profile
 * @param {import("../shared/avatar.js").AvatarConfiguration} [avatar]
 * @returns {Promise<Buffer>}
 */
export async function renderProfilePreviewImage(profile, avatar) {
  const canvas = createCanvas(PREVIEW_WIDTH, PREVIEW_HEIGHT);
  const context = canvas.getContext("2d");
  context.fillStyle = COLORS.background;
  context.fillRect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
  context.imageSmoothingEnabled = false;
  context.fillStyle = COLORS.frame;
  context.fillRect(MARGIN - 8, MARGIN - 8, AVATAR_SIZE + 16, AVATAR_SIZE + 16);
  if (avatar) {
    context.drawImage(
      await drawAvatarImage(avatar),
      MARGIN,
      MARGIN,
      AVATAR_SIZE,
      AVATAR_SIZE,
    );
  } else {
    drawEmptyAvatar(context);
  }
  context.imageSmoothingEnabled = true;
  context.drawImage(await logo, TEXT_X, MARGIN, 320, 124);
  drawName(context, profile.name);
  drawResults(context, profile);
  return canvas.encode("png");
}

/**
 * The icon fills about the share of the frame it does in the browser, in
 * whole pixels per grid cell so its edges stay sharp.
 * @param {Context} context
 */
function drawEmptyAvatar(context) {
  const cell = Math.floor((AVATAR_SIZE * 0.58) / PERSON_ICON.size);
  const offset = MARGIN + (AVATAR_SIZE - cell * PERSON_ICON.size) / 2;
  context.fillStyle = COLORS.emptyAvatar;
  for (const [x, y, width, height] of PERSON_ICON.rects) {
    context.fillRect(
      offset + x * cell,
      offset + y * cell,
      width * cell,
      height * cell,
    );
  }
}

/**
 * The largest size, in steps that keep the pixel font sharp, that fits.
 * @param {Context} context
 * @param {string} name
 */
function drawName(context, name) {
  let size = 48;
  context.font = `${size}px "${FONT}"`;
  while (size > 16 && context.measureText(name).width > TEXT_WIDTH) {
    size -= 8;
    context.font = `${size}px "${FONT}"`;
  }
  context.fillStyle = COLORS.name;
  context.textBaseline = "middle";
  context.fillText(name, TEXT_X, 252, TEXT_WIDTH);
  context.textBaseline = "top";
}

/**
 * @param {Context} context
 * @param {ProfileSummary} profile
 */
function drawResults(context, profile) {
  const net = profile.totalNetWinnings;
  /** @type {[string, string, string][]} */
  const rows = [
    ["Hands", formatCount(profile.totalHands), COLORS.value],
    ["Games", formatCount(profile.recentGames.length), COLORS.value],
    [
      "Net",
      formatSignedCurrency(net),
      net > 0 ? COLORS.positive : net < 0 ? COLORS.negative : COLORS.value,
    ],
  ];
  rows.forEach(([label, value, color], index) => {
    const y = 316 + index * 72;
    context.font = `24px "${FONT}"`;
    context.fillStyle = COLORS.label;
    context.fillText(label.toUpperCase(), TEXT_X, y + 8);
    context.font = `40px "${FONT}"`;
    context.fillStyle = color;
    context.fillText(value, TEXT_X + 168, y, TEXT_WIDTH - 168);
  });
}

/** @param {number} count */
function formatCount(count) {
  return new Intl.NumberFormat("en-US").format(count);
}
