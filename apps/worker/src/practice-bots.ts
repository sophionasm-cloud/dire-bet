import { botCheckerMove, legalCheckerMoves, type CheckersState } from '@dire-bet/engines/checkers';
import { botLudoToken, legalLudoActions, rollLudo, scoreLudoMove, type LudoState } from '@dire-bet/engines/ludo';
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

export const PRACTICE_BOT_IDS = [900001, 900002, 900003, 900004, 900005, 900006, 900007, 900008];

/**
 * Ludo house players sit in the normal waiting room as ordinary players.
 * Five carry the exact provided profile photos in sequence; the remaining three
 * (`addis`, `abel`, `hanah a`) have no photo and render as plain letter initials.
 */
export type LudoHousePlayer = { id: number; name: string; avatar: string | null };

export const LUDO_HOUSE_PLAYERS: LudoHousePlayer[] = [
  { id: 900001, name: 'Abdosh 💪💪🫵', avatar: '/brand/bots/bot-1.jpg' },
  { id: 900002, name: 'Allah 🕌🕋', avatar: '/brand/bots/bot-2.jpg' },
  { id: 900003, name: 'Dagmawi 🇪🇹🇪🇹🇪🇹', avatar: '/brand/bots/bot-3.jpg' },
  { id: 900004, name: 'Ashu', avatar: '/brand/bots/bot-4.jpg' },
  { id: 900005, name: 'Hámžéx Hàbîbíi', avatar: '/brand/bots/bot-5.jpg' },
  { id: 900006, name: 'addis', avatar: null },
  { id: 900007, name: 'abel', avatar: null },
  { id: 900008, name: 'hanah a', avatar: null },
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
  skill: 85,
  waitingSeconds: 300,
};

/**
 * Workers Free allows 100,000 Durable Object rows written per day, shared by every
 * object on the account. A practice table costs roughly a dozen of those rows across
 * the Matchmaker and GameRoom, so the lobby gets its own ceiling. When it is reached
 * the bots stop opening tables instead of starving real players of write capacity.
 */
export const PRACTICE_DAILY_TABLE_BUDGET = 3_000;

export function practiceBudgetRemaining(createdToday: number): number {
  return Math.max(0, PRACTICE_DAILY_TABLE_BUDGET - Math.max(0, createdToday));
}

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

function randomDie(rng: () => number = random): number {
  return Math.min(6, Math.floor(rng() * 6) + 1);
}

function scoreLudoRoll(state: LudoState, dice: number): number {
  const rolled = rollLudo(state, dice);
  if (rolled.lastEvent === 'triple-six') return -5_000;
  if (rolled.lastEvent === 'no-move') return -500;
  const actions = legalLudoActions(rolled);
  if (!actions.length) return 100;
  return Math.max(...actions.map((token) => scoreLudoMove(rolled, token)));
}

/**
 * Calibrated dice roll for bot-controlled seats in practice/house Ludo matches.
 * Uses best-of-two fair 1..6 rolls at a rate scaled by `skill` and `crownTarget`
 * to target a ~70-80% bot win rate at default high skill without affecting PvP.
 */
export function rollBotLudoDice(
  state: LudoState,
  seat: 0 | 1,
  skill: number,
  rng: () => number = random,
): number {
  const first = randomDie(rng);
  if (skill <= 50) return first;
  const skillFactor = Math.min(1, Math.max(0, (skill - 50) / 50));
  const crownScale = state.crownTarget === 1 ? 0.95 : state.crownTarget === 2 ? 0.72 : 0.5;
  if (rng() >= skillFactor * crownScale) return first;
  const second = randomDie(rng);
  if (second === first) return first;
  const mirrored = mirrorLudo(state, seat);
  const firstScore = scoreLudoRoll(mirrored, first);
  const secondScore = scoreLudoRoll(mirrored, second);
  return secondScore > firstScore ? second : first;
}

export type PlannedLudoTable = {
  botId: number;
  amount: number;
  entryKind: 'standard' | 'custom';
  crownTarget: 1 | 2 | 4;
  player0Color: 'yellow' | 'blue' | 'green' | 'red';
  waitSeconds: number;
};

const LUDO_WEIGHTED_STAKES = [30, 30, 50, 50, 100, 100, 200, 200, 300, 500, 1000];
const LUDO_CUSTOM_STAKES = [150, 250];
const LUDO_TARGET_COUNTS = [3, 3, 4, 4, 5, 5, 5, 6, 7, 8];
const LUDO_CROWN_WEIGHTS: (1 | 2 | 4)[] = [1, 1, 1, 2, 2, 4];
const LUDO_COLORS: ('yellow' | 'blue' | 'green' | 'red')[] = ['yellow', 'blue', 'green', 'red'];

function pickFrom<T>(items: readonly T[], rng: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))];
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function isDefaultAmounts(amounts: number[]): boolean {
  return amounts.length === 3 && amounts[0] === 30 && amounts[1] === 50 && amounts[2] === 100;
}

/**
 * Plan new staggered Ludo house tables from idle bots in the 8-bot pool so the lobby
 * organically fluctuates between 3 and 8 tables (typically 4-5) with varied stakes,
 * crown targets, colors, bot order, and countdown timers.
 */
export function planOrganicLudoTables(input: {
  eligibleBotIds: number[];
  busyBotIds: Set<number>;
  existingWaitingAmounts: number[];
  configuredAmounts: number[];
  standardAmounts: number[];
  customEnabled: boolean;
  waitingSeconds: number;
  rng?: () => number;
}): PlannedLudoTable[] {
  const rng = input.rng ?? random;
  const idleBots = shuffled(
    input.eligibleBotIds.filter((id) => !input.busyBotIds.has(id)),
    rng,
  );
  if (!idleBots.length) return [];

  const existingCount = input.existingWaitingAmounts.length;
  const targetTotal = Math.min(8, pickFrom(LUDO_TARGET_COUNTS, rng));
  const needed = Math.max(0, targetTotal - existingCount);
  if (needed === 0) return [];

  // Cold start fills up to 5 tables immediately with staggered timers; steady ticks add 1-2 gradually.
  const spawnCap = existingCount === 0 ? Math.min(5, needed) : Math.min(2, needed);
  const count = Math.min(spawnCap, idleBots.length);

  const stakePool = isDefaultAmounts(input.configuredAmounts)
    ? [...LUDO_WEIGHTED_STAKES, ...(input.customEnabled ? LUDO_CUSTOM_STAKES : [])]
    : input.configuredAmounts;
  const standardSet = new Set(input.standardAmounts);
  const usedAmounts = [...input.existingWaitingAmounts];

  const minWait = Math.max(45, Math.floor(input.waitingSeconds * 0.5));
  const maxWait = Math.max(minWait, input.waitingSeconds);

  const planned: PlannedLudoTable[] = [];
  for (let i = 0; i < count; i++) {
    const botId = idleBots[i];
    const freshStakes = stakePool.filter((value) => !usedAmounts.includes(value));
    const amount = freshStakes.length && rng() < 0.78
      ? pickFrom(freshStakes, rng)
      : pickFrom(stakePool, rng);
    usedAmounts.push(amount);

    const entryKind: 'standard' | 'custom' = standardSet.has(amount) ? 'standard' : 'custom';
    const crownTarget = pickFrom(LUDO_CROWN_WEIGHTS, rng);
    const player0Color = pickFrom(LUDO_COLORS, rng);
    const waitSeconds = existingCount === 0 && count > 1
      ? Math.round(minWait + ((maxWait - minWait) * i) / (count - 1))
      : minWait + Math.floor(rng() * (maxWait - minWait + 1));

    planned.push({ botId, amount, entryKind, crownTarget, player0Color, waitSeconds });
  }
  return planned;
}
