/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {{ stack: Cents, startingStack: Cents, bustedPosition?: number }} Contender
 */

/**
 * @template {Contender} T
 * @param {T[]} contenders
 * @returns {{ contender: T, position: number }[]}
 */
export function placeBusts(contenders) {
  const ahead = contenders.filter(({ stack }) => stack > 0).length;
  return contenders
    .filter(
      ({ stack, bustedPosition }) =>
        stack === 0 && bustedPosition === undefined,
    )
    .sort((a, b) => b.startingStack - a.startingStack)
    .map((contender, i) => ({ contender, position: ahead + i + 1 }));
}
