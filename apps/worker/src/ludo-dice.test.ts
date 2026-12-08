import { describe, expect, it } from 'vitest';
import {
  LUDO_DICE_TOTAL_WEIGHT,
  LUDO_DICE_WEIGHTS,
  ludoFaceForWeight,
  secureLudoFace,
} from './ludo-dice';

describe('published Ludo dice distribution', () => {
  it('declares the published weights exactly', () => {
    expect([...LUDO_DICE_WEIGHTS]).toEqual([1_375, 2_250, 1_375, 1_375, 1_375, 2_250]);
    expect(LUDO_DICE_TOTAL_WEIGHT).toBe(10_000);
    expect(LUDO_DICE_WEIGHTS.reduce((total, weight) => total + weight, 0)).toBe(LUDO_DICE_TOTAL_WEIGHT);
  });

  it('maps every weight slice to the correct face', () => {
    const expected: Array<[number, number]> = [
      [0, 1], [1_374, 1],
      [1_375, 2], [3_624, 2],
      [3_625, 3], [4_999, 3],
      [5_000, 4], [6_374, 4],
      [6_375, 5], [7_749, 5],
      [7_750, 6], [9_999, 6],
    ];
    for (const [weight, face] of expected) expect(ludoFaceForWeight(weight)).toBe(face);
  });

  it.each([-1, 10_000, 1.5, Number.NaN])('rejects an out-of-range weight of %s', (weight) => {
    expect(() => ludoFaceForWeight(weight)).toThrow('Dice weight is out of range.');
  });

  it('holds the published percentages over 200,000 authoritative rolls', () => {
    const rolls = 200_000;
    const counts = [0, 0, 0, 0, 0, 0];
    for (let index = 0; index < rolls; index++) counts[secureLudoFace() - 1]++;

    const expected = [13.75, 22.5, 13.75, 13.75, 13.75, 22.5];
    const observed = counts.map((count) => (count / rolls) * 100);
    console.log(
      `Ludo dice over ${rolls.toLocaleString()} rolls:`,
      observed.map((percent, index) => `${index + 1}=${percent.toFixed(2)}%`).join('  '),
      `| 2 or 6=${(observed[1] + observed[5]).toFixed(2)}%`,
    );

    observed.forEach((percent, index) => {
      expect(Math.abs(percent - expected[index])).toBeLessThan(0.4);
    });
    expect(Math.abs(observed[1] + observed[5] - 45)).toBeLessThan(0.5);
  });
});
