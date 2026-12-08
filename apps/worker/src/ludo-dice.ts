import { LUDO_DICE_TOTAL_WEIGHT, ludoFaceForWeight } from '@dire-bet/engines/ludo';

// The weights live in the engine so online dice, offline practice and tests all use
// the same published table.
export { LUDO_DICE_WEIGHTS, LUDO_DICE_TOTAL_WEIGHT, ludoFaceForWeight } from '@dire-bet/engines/ludo';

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
