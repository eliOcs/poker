/**
 * Names a pot among the pots a hand contested: none when there was only
 * one, otherwise the main pot, then side pots, numbered once there are two.
 * @param {number} index - 0 for the main pot
 * @param {number} count - Pots contested in the hand
 */
export function potLabel(index, count) {
  if (count === 1) return "";
  if (index === 0) return "Main pot";
  return count === 2 ? "Side pot" : `Side pot ${index}`;
}
