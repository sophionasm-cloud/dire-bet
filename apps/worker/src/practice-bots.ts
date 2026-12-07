import { botCheckerMove, legalCheckerMoves, type CheckersState } from '@dire-bet/engines/checkers';
import { botLudoToken, legalLudoActions, type LudoState } from '@dire-bet/engines/ludo';
import { botMove, legalActions, type XOState } from '@dire-bet/engines/xo';

export type PracticeGame = 'ludo' | 'checkers' | 'xo';

export type PracticeBotSettings = {
  enabled: boolean;
  games: PracticeGame[];
  amounts: number[];
  maxRoomsPerGame: number;
  botIds: number[];
  turnDelayMinMs: number;
  turnDelayMaxMs: number;
  skill: number;
  waitingSeconds: number;
};

export type PracticeAction =
  | { type: 'roll' }
  | { type: 'move'; token: number }
  | { type: 'move'; from: number; to: number }
  | { type: 'move'; index: number };

export const PRACTICE_BOT_IDS = [900001, 900002, 900003, 900004, 900005];

/**
 * Ludo only: two practice opponents sit in the normal waiting room as ordinary players, so
 * they carry a human-looking name. Only the lead house player has a profile photo; the other
 * seats have none and render as a plain name initial. XO and Checkers keep the labelled
 * practice lane for every opponent.
 */
export type LudoHousePlayer = { id: number; name: string; avatar: string | null };

export const LUDO_HOUSE_PLAYERS: LudoHousePlayer[] = [
  { id: 900001, name: 'Yonas T.', avatar: '/brand/bots/player-1.jpg' },
  { id: 900002, name: 'Hanna A.', avatar: null },
];

export function ludoHousePlayer(id: number): LudoHousePlayer | null {
  return LUDO_HOUSE_PLAYERS.find((player) => player.id === id) || null;
}

export const DEFAULT_PRACTICE_BOT_SETTINGS: PracticeBotSettings = {
  enabled: true,
  games: ['ludo', 'checkers', 'xo'],
  amounts: [30, 50, 100],
  maxRoomsPerGame: 1,
  botIds: [...PRACTICE_BOT_IDS],
  turnDelayMinMs: 6000,
  turnDelayMaxMs: 9000,
  skill: 40,
  waitingSeconds: 90,
};

const GAMES = new Set<PracticeGame>(['ludo', 'checkers', 'xo']);

export function parsePracticeBotSettings(value: unknown): PracticeBotSettings | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.enabled !== 'boolean') return null;
  if (!Array.isArray(raw.games) || raw.games.length === 0 || raw.games.some((game) => !GAMES.has(game as PracticeGame))) return null;
  if (!Array.isArray(raw.amounts) || raw.amounts.length === 0 || raw.amounts.some((amount) => !Number.isSafeInteger(amount) || (amount as number) < 1 || (amount as number) > 10_000)) return null;
  if (!Number.isSafeInteger(raw.maxRoomsPerGame) || (raw.maxRoomsPerGame as number) < 1 || (raw.maxRoomsPerGame as number) > 3) return null;
  if (!Array.isArray(raw.botIds) || raw.botIds.length === 0 || raw.botIds.some((id) => !Number.isSafeInteger(id) || (id as number) < 900000)) return null;
  if (!Number.isSafeInteger(raw.turnDelayMinMs) || (raw.turnDelayMinMs as number) < 1000 || (raw.turnDelayMinMs as number) > 30_000) return null;
  if (!Number.isSafeInteger(raw.turnDelayMaxMs) || (raw.turnDelayMaxMs as number) < (raw.turnDelayMinMs as number) || (raw.turnDelayMaxMs as number) > 30_000) return null;
  if (!Number.isSafeInteger(raw.skill) || (raw.skill as number) < 0 || (raw.skill as number) > 100) return null;
  if (!Number.isSafeInteger(raw.waitingSeconds) || (raw.waitingSeconds as number) < 60 || (raw.waitingSeconds as number) > 900) return null;
  return {
    enabled: raw.enabled,
    games: [...new Set(raw.games as PracticeGame[])],
    amounts: [...new Set(raw.amounts as number[])].sort((a, b) => a - b),
    maxRoomsPerGame: raw.maxRoomsPerGame as number,
    botIds: [...new Set(raw.botIds as number[])],
    turnDelayMinMs: raw.turnDelayMinMs as number,
    turnDelayMaxMs: raw.turnDelayMaxMs as number,
    skill: raw.skill as number,
    waitingSeconds: raw.waitingSeconds as number,
  };
}

function random(): number {
  const value = crypto.getRandomValues(new Uint32Array(1))[0];
  return value / 0x1_0000_0000;
}

function pickBest<T>(best: T | null, actions: T[], skill: number): T | null {
  if (!actions.length) return null;
  if (best && random() * 100 < skill) return best;
  return actions[Math.min(actions.length - 1, Math.floor(random() * actions.length))];
}

function mirrorLudo(state: LudoState, seat: 0 | 1): LudoState {
  if (seat === 1) return state;
  return {
    ...state,
    tokens: [state.tokens[1].slice(), state.tokens[0].slice()],
    turn: 1,
    winner: state.winner === 0 ? 1 : state.winner === 1 ? 0 : null,
  };
}

/** Rotate the board so the seat-0 player becomes the engine's player 1. */
function mirrorCheckers(state: CheckersState, seat: 0 | 1): CheckersState {
  if (seat === 1) return state;
  const board = Array.from({ length: 64 }, () => null) as CheckersState['board'];
  state.board.forEach((piece, index) => {
    if (piece) board[63 - index] = { ...piece, player: piece.player === 0 ? 1 : 0 };
  });
  return {
    ...state,
    board,
    turn: 1,
    chain: state.chain === null ? null : 63 - state.chain,
    winner: state.winner === 0 ? 1 : state.winner === 1 ? 0 : null,
  };
}

function mirrorXO(state: XOState, seat: 0 | 1): XOState {
  if (seat === 0) return state;
  return {
    ...state,
    board: state.board.map((cell) => cell === 'X' ? 'O' : cell === 'O' ? 'X' : null),
    turn: 'O',
    winner: state.winner === 'X' ? 'O' : state.winner === 'O' ? 'X' : state.winner,
  };
}

/** Pick a legal engine move for the house-controlled player in a practice room. */
export function choosePracticeAction(game: PracticeGame, state: unknown, seat: 0 | 1, skill: number): PracticeAction | null {
  if (game === 'ludo') {
    const ludo = state as LudoState;
    if (ludo.winner !== null) return null;
    if (ludo.dice === null) return { type: 'roll' };
    const mirrored = mirrorLudo(ludo, seat);
    const actions = legalLudoActions(mirrored);
    const token = pickBest(botLudoToken(mirrored), actions, skill);
    return token === null || token === undefined ? null : { type: 'move', token };
  }
  if (game === 'checkers') {
    const checkers = state as CheckersState;
    if (checkers.winner !== null) return null;
    const mirrored = mirrorCheckers(checkers, seat);
    const actions = legalCheckerMoves(mirrored);
    const move = pickBest(botCheckerMove(mirrored), actions, skill);
    if (!move) return null;
    return seat === 0
      ? { type: 'move', from: 63 - move.from, to: 63 - move.to }
      : { type: 'move', from: move.from, to: move.to };
  }
  const xo = state as XOState;
  if (xo.winner !== null) return null;
  const mirrored = mirrorXO(xo, seat);
  const actions = legalActions(mirrored);
  const index = pickBest(botMove(mirrored, 'hard', random), actions, skill);
  return index === null || index === undefined ? null : { type: 'move', index };
}
