/**
 * The published Ludo dice distribution.
 *
 *  1 -> 13.75%   2 -> 22.50%   3 -> 13.75%
 *  4 -> 13.75%   5 -> 13.75%   6 -> 22.50%
 *
 * Both seats and every bot use this exact table. The weights are integer basis
 * points so the mapping is exact and never rounded.
 */
export const LUDO_DICE_WEIGHTS = [1_375, 2_250, 1_375, 1_375, 1_375, 2_250] as const;
export const LUDO_DICE_TOTAL_WEIGHT = 10_000;

/** Map a weight in [0, 10_000) to the face that owns that slice. */
export function ludoFaceForWeight(weight: number): number {
  if (!Number.isInteger(weight) || weight < 0 || weight >= LUDO_DICE_TOTAL_WEIGHT) {
    throw new Error('Dice weight is out of range.');
  }
  let cumulative = 0;
  for (let index = 0; index < LUDO_DICE_WEIGHTS.length; index++) {
    cumulative += LUDO_DICE_WEIGHTS[index];
    if (weight < cumulative) return index + 1;
  }
  return LUDO_DICE_WEIGHTS.length;
}

/**
 * Authoritative Ludo roll. Rejection sampling keeps the mapping free of modulo
 * bias, so the published percentages are exact rather than approximate.
 */
export function secureLudoFace(): number {
  const limit = Math.floor(0x1_0000_0000 / LUDO_DICE_TOTAL_WEIGHT) * LUDO_DICE_TOTAL_WEIGHT;
  const buffer = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return ludoFaceForWeight(value % LUDO_DICE_TOTAL_WEIGHT);
}
