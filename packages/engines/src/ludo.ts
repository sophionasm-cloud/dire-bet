export type LudoPlayer = 0 | 1;
export type LudoEvent = 'roll' | 'move' | 'no-move' | 'extra-roll' | 'triple-six' | 'capture' | 'home' | 'win';
export type LudoState = {
  tokens: [number[], number[]];
  turn: LudoPlayer;
  crownTarget: 1 | 2 | 4;
  dice: number | null;
  lastDice: number | null;
  lastRoller: LudoPlayer | null;
  rollVersion: number;
  consecutiveSixes: number;
  winner: LudoPlayer | null;
  lastEvent: LudoEvent | null;
  lastMove: { player: LudoPlayer; token: number; captured?: { player: LudoPlayer; token: number } } | null;
};

export const LUDO_HOME = 56;
const HOME = LUDO_HOME;
const TRACK_LENGTH = 52;
const STARTS: [number, number] = [0, 26];
const SAFE_TRACK_CELLS = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

/**
 * Published Ludo dice table. Every seat, human or bot, uses these exact weights.
 * Stored as integer basis points out of 10,000 so the split is exact.
 */
export const LUDO_DICE_WEIGHTS = [1_375, 2_250, 1_375, 1_375, 1_375, 2_250] as const;
export const LUDO_DICE_TOTAL_WEIGHT = 10_000;

/** Map a weight in [0, 10,000) to the face that owns that slice. */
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
 * Published-odds roll for offline practice. Online matches use the worker's
 * `secureLudoFace()`, which applies the same table with a cryptographic source.
 */
export function randomLudoFace(rng: () => number = Math.random): number {
  const value = Math.min(0.999999999, Math.max(0, rng()));
  return ludoFaceForWeight(Math.floor(value * LUDO_DICE_TOTAL_WEIGHT));
}

export function initLudo(firstPlayer: LudoPlayer = 0, crownTarget: 1 | 2 | 4 = 4): LudoState {
  if (![1, 2, 4].includes(crownTarget)) throw new Error('Ludo crown target must be 1, 2, or 4.');
  return { tokens: [[-1, -1, -1, -1], [-1, -1, -1, -1]], turn: firstPlayer, crownTarget, dice: null, lastDice: null, lastRoller: null, rollVersion: 0, consecutiveSixes: 0, winner: null, lastEvent: null, lastMove: null };
}

export function legalLudoActions(state: LudoState): number[] {
  if (state.winner !== null || state.dice === null) return [];
  return state.tokens[state.turn].flatMap((position, token) => {
    if (position === HOME) return [];
    if (position === -1) return state.dice === 6 ? [token] : [];
    return position + (state.dice ?? 0) <= HOME ? [token] : [];
  });
}

export function rollLudo(state: LudoState, dice: number): LudoState {
  if (state.winner !== null || state.dice !== null || !Number.isInteger(dice) || dice < 1 || dice > 6) throw new Error('Illegal roll');
  const consecutiveSixes = dice === 6 ? state.consecutiveSixes + 1 : 0;
  if (consecutiveSixes >= 3) return { ...state, turn: other(state.turn), dice: null, lastDice: dice, lastRoller: state.turn, rollVersion: state.rollVersion + 1, consecutiveSixes: 0, lastEvent: 'triple-six', lastMove: null };
  const rolled = { ...state, dice, lastDice: dice, lastRoller: state.turn, rollVersion: state.rollVersion + 1, consecutiveSixes, lastEvent: 'roll' as const, lastMove: null };
  if (legalLudoActions(rolled).length) return rolled;
  if (dice === 6) return { ...rolled, dice: null, lastEvent: 'extra-roll' };
  return { ...rolled, turn: other(state.turn), dice: null, consecutiveSixes: 0, lastEvent: 'no-move' };
}

export function moveLudo(state: LudoState, token: number): LudoState {
  if (!Number.isInteger(token) || !legalLudoActions(state).includes(token) || state.dice === null) throw new Error('Illegal move');
  const player = state.turn;
  const tokens: [number[], number[]] = [state.tokens[0].slice(), state.tokens[1].slice()];
  const previous = tokens[player][token];
  const position = previous === -1 ? 0 : previous + state.dice;
  tokens[player][token] = position;
  let captured: { player: LudoPlayer; token: number } | undefined;
  if (position < TRACK_LENGTH - 1) {
    const trackCell = (position + STARTS[player]) % TRACK_LENGTH;
    if (!SAFE_TRACK_CELLS.has(trackCell)) {
      const opponent = other(player);
      const victim = tokens[opponent].findIndex((value) => value >= 0 && value < TRACK_LENGTH - 1 && (value + STARTS[opponent]) % TRACK_LENGTH === trackCell);
      if (victim >= 0) { tokens[opponent][victim] = -1; captured = { player: opponent, token: victim }; }
    }
  }
  const winner = tokens[player].filter((value) => value === HOME).length >= (state.crownTarget ?? 4) ? player : null;
  const lastEvent: LudoEvent = winner !== null ? 'win' : position === HOME ? 'home' : captured ? 'capture' : 'move';
  const keepTurn = winner !== null || state.dice === 6 || Boolean(captured) || position === HOME;
  return {
    ...state,
    tokens,
    turn: keepTurn ? player : other(player),
    dice: null,
    consecutiveSixes: winner !== null || state.dice === 6 ? state.consecutiveSixes : 0,
    winner,
    lastEvent,
    lastMove: { player, token, ...(captured ? { captured } : {}) },
  };
}

function trackCellFor(player: LudoPlayer, position: number): number | null {
  if (position < 0 || position >= TRACK_LENGTH - 1) return null;
  return (position + STARTS[player]) % TRACK_LENGTH;
}

function threatCount(tokens: [number[], number[]], player: LudoPlayer, position: number): number {
  const cell = trackCellFor(player, position);
  if (cell === null || SAFE_TRACK_CELLS.has(cell)) return 0;
  const opponent = other(player);
  let threats = 0;
  for (const oppPos of tokens[opponent]) {
    const oppCell = trackCellFor(opponent, oppPos);
    if (oppCell === null) continue;
    const distance = (cell - oppCell + TRACK_LENGTH) % TRACK_LENGTH;
    if (distance >= 1 && distance <= 6) threats++;
  }
  return threats;
}

function attackCount(tokens: [number[], number[]], player: LudoPlayer, position: number): number {
  const cell = trackCellFor(player, position);
  if (cell === null) return 0;
  const opponent = other(player);
  let targets = 0;
  for (const oppPos of tokens[opponent]) {
    const oppCell = trackCellFor(opponent, oppPos);
    if (oppCell === null || SAFE_TRACK_CELLS.has(oppCell)) continue;
    const distance = (oppCell - cell + TRACK_LENGTH) % TRACK_LENGTH;
    if (distance >= 1 && distance <= 6) targets++;
  }
  return targets;
}

export type LudoDifficulty = 'normal' | 'advanced';

/**
 * Public bot tiers. The tier is shown in the lobby and decides both how deeply the
 * bot reads the board and how often it settles for a lower-ranked move.
 */
export type LudoTier = 'easy' | 'medium' | 'hard';

export const LUDO_TIERS: readonly LudoTier[] = ['easy', 'medium', 'hard'];

export function isLudoTier(value: unknown): value is LudoTier {
  return value === 'easy' || value === 'medium' || value === 'hard';
}

/**
 * How often each tier takes its top-ranked move, which evaluator it reads, and the
 * advertised five-game target. The dice never change between tiers: every seat still
 * uses the same published table. Easy reads a simpler board, medium/hard read the full
 * public board, and hard is simply the most consistent of the three.
 */
export const LUDO_MOVE_ACCURACY: Record<LudoTier, number> = { easy: 60, medium: 68, hard: 84 };
export const LUDO_TIER_DIFFICULTY: Record<LudoTier, LudoDifficulty> = {
  easy: 'normal',
  medium: 'advanced',
  hard: 'advanced',
};
export const LUDO_TIER_WINS: Record<LudoTier, number> = { easy: 2, medium: 3, hard: 4 };

export type LudoMoveEvaluation = {
  token: number;
  score: number;
  reasons: string[];
};

/**
 * Score one legal token choice for whoever is on turn.
 *
 * `normal` plays like an ordinary opponent: it values finishing, capturing, bringing
 * a token out of base and raw progress. `advanced` adds the tactical layer on top —
 * escaping a threat, landing on a safe cell, avoiding exposure and lining up future
 * captures. Both levels only ever see the public board state.
 */
export function evaluateLudoMove(
  state: LudoState,
  token: number,
  difficulty: LudoDifficulty = 'advanced',
): LudoMoveEvaluation {
  const player = state.turn;
  const opponent = other(player);
  const previous = state.tokens[player][token];
  const next = moveLudo(state, token);
  const nextPos = next.tokens[player][token];
  const reasons: string[] = [];
  let score = 0;

  if (next.winner === player) return { token, score: 100_000, reasons: ['win'] };

  if (next.lastEvent === 'capture' && next.lastMove?.captured) {
    const victimPos = state.tokens[opponent][next.lastMove.captured.token];
    score += 1_200 + Math.max(0, victimPos) * 15;
    reasons.push('capture');
  }
  if (next.lastEvent === 'home') {
    score += 900;
    reasons.push('finish');
  }

  // Leaving base gets another token into play.
  if (previous === -1 && nextPos === 0) {
    const activeCount = state.tokens[player].filter((p) => p >= 0 && p < HOME).length;
    score += activeCount === 0 ? 550 : 260;
    reasons.push('base');
  }

  // Pushing a token toward home is always worth something, especially in short races.
  const progressWeight = state.crownTarget === 1 ? 9 : state.crownTarget === 2 ? 6 : 4;
  score += Math.max(0, nextPos) * progressWeight;
  reasons.push('progress');

  if (difficulty === 'advanced') {
    // Entering the safe home stretch from the outer track is very strong.
    if (previous < TRACK_LENGTH - 1 && nextPos >= TRACK_LENGTH - 1) {
      score += 500;
      reasons.push('home-stretch');
    }

    const wasThreatened = threatCount(state.tokens, player, previous);
    const nowThreatened = threatCount(next.tokens, player, nextPos);
    if (wasThreatened > 0 && nowThreatened === 0) {
      score += 420 + Math.max(0, previous) * 6;
      reasons.push('escape');
    }
    if (nowThreatened > 0) {
      score -= nowThreatened * (260 + nextPos * 6);
      reasons.push('exposed');
    }

    const nowCell = trackCellFor(player, nextPos);
    if (nowCell !== null && SAFE_TRACK_CELLS.has(nowCell)) {
      score += 220;
      reasons.push('safe');
    }

    const attacks = attackCount(next.tokens, player, nextPos);
    if (attacks > 0) {
      score += attacks * 110;
      reasons.push('attack');
    }

    // Prefer advancing the token that is already furthest along.
    const leadPos = Math.max(...state.tokens[player].filter((p) => p < HOME), -1);
    if (previous === leadPos && previous >= 0) {
      score += 90;
      reasons.push('lead');
    }
  }

  return { token, score, reasons };
}

/** Every legal token choice ranked best-first. Ties break on the lower token index. */
export function rankLudoMoves(
  state: LudoState,
  difficulty: LudoDifficulty = 'advanced',
): LudoMoveEvaluation[] {
  return legalLudoActions(state)
    .map((token) => evaluateLudoMove(state, token, difficulty))
    .sort((a, b) => b.score - a.score || a.token - b.token);
}

/**
 * Pick a legal move with human-like consistency: usually the best available move,
 * otherwise the second-best or a lower-ranked legal option. Never invents a move
 * or reads anything a human could not see.
 */
export function chooseLudoMove(
  state: LudoState,
  tier: LudoTier = 'medium',
  rng: () => number = Math.random,
): number | null {
  const ranked = rankLudoMoves(state, LUDO_TIER_DIFFICULTY[tier]);
  if (!ranked.length) return null;
  if (ranked.length === 1 || rng() * 100 < LUDO_MOVE_ACCURACY[tier]) return ranked[0].token;

  // Fall back to the remaining ranked moves, biased toward the second-best.
  const rest = ranked.slice(1);
  const weights = rest.map((_, index) => 0.3 ** index);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let roll = rng() * total;
  for (let index = 0; index < rest.length; index++) {
    roll -= weights[index];
    if (roll <= 0) return rest[index].token;
  }
  return rest[rest.length - 1].token;
}

/** Score a legal token choice with the full tactical evaluation. */
export function scoreLudoMove(state: LudoState, token: number): number {
  return evaluateLudoMove(state, token, 'advanced').score;
}

/** Best legal token for whoever is on turn. Used by timeout auto-play and practice bots. */
export function bestLudoToken(state: LudoState): number | null {
  return rankLudoMoves(state, 'advanced')[0]?.token ?? null;
}

export function botLudoToken(state: LudoState): number | null {
  if (state.turn !== 1) return null;
  return bestLudoToken(state);
}

export function viewLudo(state: LudoState): LudoState {
  return { ...state, tokens: [state.tokens[0].slice(), state.tokens[1].slice()], lastMove: state.lastMove ? { ...state.lastMove, ...(state.lastMove.captured ? { captured: { ...state.lastMove.captured } } : {}) } : null };
}

function other(player: LudoPlayer): LudoPlayer { return player === 0 ? 1 : 0; }
