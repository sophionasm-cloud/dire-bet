import { describe, expect, it } from 'vitest';
import {
  CHECKERS_GRID_SIZE,
  LUDO_GRID_SIZE,
  LUDO_VIEW_ANCHOR,
  checkersViewTurns,
  ludoBaseQuadrantAfterView,
  ludoPieceTurns,
  ludoViewTurns,
  rotateBlock,
  rotateCell,
  toCanonicalIndex,
  toViewIndex,
  unrotateCell,
  type LudoBoardColorName,
  type QuarterTurns,
} from './viewOrientation';

const COLORS: LudoBoardColorName[] = ['red', 'yellow', 'green', 'blue'];
const SEATS = [0, 1] as const;
const ALL_TURNS: QuarterTurns[] = [0, 1, 2, 3];

/** Canonical corner cell of each seat's 6x6 home base. */
const BASE_CORNER: Record<0 | 1, [number, number]> = { 0: [0, 0], 1: [9, 9] };

/** Quadrant of a cell: 0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left. */
function quadrantOf([row, column]: [number, number]): number {
  if (row < 7) return column < 7 ? 0 : 1;
  return column < 7 ? 3 : 2;
}

describe('ludo view orientation', () => {
  it('round-trips every cell for every colour pair and seat', () => {
    for (const color of COLORS) {
      for (const seat of SEATS) {
        const turns = ludoViewTurns(seat, color);
        for (let row = 0; row < LUDO_GRID_SIZE; row += 1) {
          for (let column = 0; column < LUDO_GRID_SIZE; column += 1) {
            const viewed = rotateCell([row, column], turns, LUDO_GRID_SIZE);
            expect(unrotateCell(viewed, turns, LUDO_GRID_SIZE)).toEqual([row, column]);
          }
        }
      }
    }
  });

  it('draws each player own home base in the anchor corner', () => {
    for (const color of COLORS) {
      for (const seat of SEATS) {
        const drawnCorner = rotateCell(BASE_CORNER[seat], ludoPieceTurns(seat, color), LUDO_GRID_SIZE);
        expect(quadrantOf(drawnCorner)).toBe(LUDO_VIEW_ANCHOR);
        expect(ludoBaseQuadrantAfterView(seat, color)).toBe(LUDO_VIEW_ANCHOR);
      }
    }
  });

  it('never gives both players the same view', () => {
    for (const color of COLORS) {
      expect(ludoViewTurns(0, color)).not.toBe(ludoViewTurns(1, color));
    }
  });

  it('keeps the canonical board for spectators and unknown seats', () => {
    expect(ludoViewTurns(-1, 'red')).toBe(0);
    expect(ludoViewTurns(2, 'blue')).toBe(0);
    expect(ludoBaseQuadrantAfterView(0, 'yellow')).toBe(LUDO_VIEW_ANCHOR);
    expect(ludoPieceTurns(0, 'yellow')).toBe(3);
  });

  it('rotates a home quadrant block without pushing it off the board', () => {
    const corners: [number, number][] = [[0, 0], [0, 9], [9, 0], [9, 9]];
    for (const turns of ALL_TURNS) {
      const drawn = corners.map((corner) => rotateBlock(corner, turns, LUDO_GRID_SIZE, 6));
      for (const [row, column] of drawn) {
        expect(row).toBeGreaterThanOrEqual(0);
        expect(column).toBeGreaterThanOrEqual(0);
        expect(row + 6).toBeLessThanOrEqual(LUDO_GRID_SIZE);
        expect(column + 6).toBeLessThanOrEqual(LUDO_GRID_SIZE);
      }
      expect(new Set(drawn.map((cell) => cell.join()))).toEqual(new Set(['0,0', '0,9', '9,0', '9,9']));
      for (const corner of corners) {
        const back = rotateBlock(rotateBlock(corner, turns, LUDO_GRID_SIZE, 6), ((4 - turns) % 4) as QuarterTurns, LUDO_GRID_SIZE, 6);
        expect(back).toEqual(corner);
      }
    }
  });

  it('returns to the original cell after four quarter turns', () => {
    for (const turns of ALL_TURNS) {
      expect(rotateCell(rotateCell([2, 11], turns, LUDO_GRID_SIZE), ((4 - turns) % 4) as QuarterTurns, LUDO_GRID_SIZE)).toEqual([2, 11]);
    }
  });
});

describe('checkers view orientation', () => {
  it('only flips the player who starts at the top', () => {
    expect(checkersViewTurns(0)).toBe(0);
    expect(checkersViewTurns(1)).toBe(2);
    expect(checkersViewTurns(-1)).toBe(0);
  });

  it('round-trips every square for every seat', () => {
    for (const seat of [-1, 0, 1]) {
      const turns = checkersViewTurns(seat);
      for (let index = 0; index < CHECKERS_GRID_SIZE * CHECKERS_GRID_SIZE; index += 1) {
        expect(toCanonicalIndex(toViewIndex(index, turns), turns)).toBe(index);
      }
    }
  });

  it('puts the canonical top row at the bottom for seat 1', () => {
    expect(toCanonicalIndex(CHECKERS_GRID_SIZE * CHECKERS_GRID_SIZE - 1, checkersViewTurns(1))).toBe(0);
    expect(toViewIndex(0, checkersViewTurns(1))).toBe(CHECKERS_GRID_SIZE * CHECKERS_GRID_SIZE - 1);
  });

  it('keeps the light and dark squares in the same places', () => {
    const dark = (index: number) => (Math.floor(index / CHECKERS_GRID_SIZE) + (index % CHECKERS_GRID_SIZE)) % 2 === 1;
    for (let index = 0; index < CHECKERS_GRID_SIZE * CHECKERS_GRID_SIZE; index += 1) {
      expect(dark(toViewIndex(index, checkersViewTurns(1)))).toBe(dark(index));
    }
  });
});
