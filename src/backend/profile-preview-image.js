import { formatSignedCurrency } from "../shared/currency.js";
import {
  COLORS,
  createPreviewCard,
  drawName,
  drawRow,
} from "./preview-card.js";

/**
 * A profile's link-preview picture: the player's avatar, name and results.
 * @param {import("../shared/page-meta.js").ProfileSummary} profile
 * @param {import("../shared/avatar.js").AvatarConfiguration} [avatar]
 * @returns {Promise<Buffer>}
 */
export async function renderProfilePreviewImage(profile, avatar) {
  const { canvas, context } = await createPreviewCard(avatar);
  drawName(context, profile.name);
  const net = profile.totalNetWinnings;
  drawRow(context, 0, "Hands", formatCount(profile.totalHands), COLORS.value);
  drawRow(
    context,
    1,
    "Games",
    formatCount(profile.recentGames.length),
    COLORS.value,
  );
  drawRow(
    context,
    2,
    "Net",
    formatSignedCurrency(net),
    net > 0 ? COLORS.positive : net < 0 ? COLORS.negative : COLORS.value,
  );
  return canvas.encode("png");
}

/** @param {number} count */
function formatCount(count) {
  return new Intl.NumberFormat("en-US").format(count);
}
