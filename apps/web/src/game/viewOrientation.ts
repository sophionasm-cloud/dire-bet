/**
 * View-only board orientation.
 *
 * The game state stays exactly as the server sends it: one canonical board that
 * everybody shares. These helpers only decide how that board is *drawn* for the
 * player who is looking at it, so each player sees their own side at the bottom
 * of their own screen. Nothing here touches rules, turns, dice or money.
 */

/** A clockwise rotation measured in quarter turns. */
export type QuarterTurns = 0 | 1 | 2 | 3;

/** The four room colours a two-player Ludo room can hand to seat 0. */
export type LudoBoardColorName = 'red' | 'yellow' | 'green' | 'blue';

/** Both boards are square grids. */
export const LUDO_GRID_SIZE = 15;
export const CHECKERS_GRID_SIZE = 8;

/**
 * Corner where the viewer's own home base is drawn.
 * 3 = bottom-left, 2 = bottom-right. Change this one value to move every player's
 * base to the other bottom corner.
 */
export const LUDO_VIEW_ANCHOR: QuarterTurns = 3;

/**
 * Quarter turns the Ludo board already applies to piece coordinates so that a
 * room colour lands in its own printed home base. Same table as the board's own
 * colour map (red top-left, red's partner yellow bottom-right, and so on).
 */
export const LUDO_PIECE_TURNS: Record<LudoBoardColorName, QuarterTurns> = {
  red: 1,
  yellow: 3,
  blue: 0,
  green: 2,
};

/** Corner quadrant of each seat's home base in the board's canonical drawing. */
const CANONICAL_BASE: Record<0 | 1, QuarterTurns> = { 0: 0, 1: 2 };

const modulo4 = (value: number): QuarterTurns => (((value % 4) + 4) % 4) as QuarterTurns;

export function isLudoSeat(seat: number): seat is 0 | 1 {
  return seat === 0 || seat === 1;
}

/**
 * Quarter turns that move the viewer's own base onto LUDO_VIEW_ANCHOR.
 * Spectators (or a seat we do not recognise) keep the canonical board.
 */
export function ludoViewTurns(seat: number, playerZeroColor: LudoBoardColorName): QuarterTurns {
  if (!isLudoSeat(seat)) return 0;
  const base = modulo4(CANONICAL_BASE[seat] + LUDO_PIECE_TURNS[playerZeroColor]);
  return modulo4(LUDO_VIEW_ANCHOR - base);
}

/** Quarter turns applied to piece coordinates: the room colour's turns plus the viewer's turns. */
export function ludoPieceTurns(seat: number, playerZeroColor: LudoBoardColorName): QuarterTurns {
  return modulo4(LUDO_PIECE_TURNS[playerZeroColor] + ludoViewTurns(seat, playerZeroColor));
}

/** Which corner the viewer's own base ends up in: 0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left. */
export function ludoBaseQuadrantAfterView(seat: 0 | 1, playerZeroColor: LudoBoardColorName): QuarterTurns {
  return modulo4(CANONICAL_BASE[seat] + ludoPieceTurns(seat, playerZeroColor));
}

/**
 * Checkers: seat 1 owns the two rows nearest the top of the canonical board, so
 * they need a half turn to see their own pieces at the bottom. Seat 0 is already
 * at the bottom, and spectators keep the canonical view.
 */
export function checkersViewTurns(seat: number): QuarterTurns {
  return seat === 1 ? 2 : 0;
}

/** Rotate one [row, column] cell clockwise inside a square grid. */
export function rotateCell([row, column]: [number, number], turns: QuarterTurns, size: number): [number, number] {
  const last = size - 1;
  if (turns === 1) return [column, last - row];
  if (turns === 2) return [last - row, last - column];
  if (turns === 3) return [last - column, row];
  return [row, column];
}

/**
 * Rotate a rectangular block (a Ludo home quadrant) clockwise inside a square grid.
 * The block keeps its size; only its top-left corner moves.
 */
export function rotateBlock([row, column]: [number, number], turns: QuarterTurns, size: number, span: number): [number, number] {
  const start = size - span;
  if (turns === 1) return [column, start - row];
  if (turns === 2) return [start - row, start - column];
  if (turns === 3) return [start - column, row];
  return [row, column];
}

/** Undo rotateCell, so a cell tapped on screen can be mapped back to the board. */
export function unrotateCell(cell: [number, number], turns: QuarterTurns, size: number): [number, number] {
  return rotateCell(cell, modulo4(4 - turns), size);
}

/** Map a flat checkers board index (row * 8 + column) into the viewer's frame. */
export function toViewIndex(index: number, turns: QuarterTurns): number {
  const [row, column] = rotateCell(
    [Math.floor(index / CHECKERS_GRID_SIZE), index % CHECKERS_GRID_SIZE],
    turns,
    CHECKERS_GRID_SIZE,
  );
  return row * CHECKERS_GRID_SIZE + column;
}

/** Map a flat index tapped in the viewer's frame back to the canonical board index. */
export function toCanonicalIndex(index: number, turns: QuarterTurns): number {
  return toViewIndex(index, modulo4(4 - turns));
}
