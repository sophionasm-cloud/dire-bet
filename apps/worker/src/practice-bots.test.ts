import { describe, expect, it } from 'vitest';
import { applyCheckerMove, legalCheckerMoves, newCheckersGame, type CheckersState } from '@dire-bet/engines/checkers';
import { initLudo, legalLudoActions, type LudoState } from '@dire-bet/engines/ludo';
import type { XOState } from '@dire-bet/engines/xo';
import {
  choosePracticeAction,
  DEFAULT_PRACTICE_BOT_SETTINGS,
  LUDO_HOUSE_PLAYERS,
  parsePracticeBotSettings,
  planOrganicLudoTables,
  PRACTICE_DAILY_TABLE_BUDGET,
  practiceBudgetRemaining,
  rollBotLudoDice,
} from './practice-bots';

describe('practice opponent settings', () => {
  it('ships an 8-bot roster with aligned photos and high default skill', () => {
    expect(DEFAULT_PRACTICE_BOT_SETTINGS).toMatchObject({
      enabled: true,
      games: ['ludo', 'checkers', 'xo'],
      amounts: [30, 50, 100],
      maxRoomsPerGame: 1,
      skill: 85,
      turnDelayMinMs: 6000,
      turnDelayMaxMs: 9000,
      waitingSeconds: 300,
    });
    expect(DEFAULT_PRACTICE_BOT_SETTINGS.botIds).toEqual([
      900001, 900002, 900003, 900004, 900005, 900006, 900007, 900008,
    ]);
    expect(LUDO_HOUSE_PLAYERS).toEqual([
      { id: 900001, name: 'Abdosh 💪💪🫵', avatar: '/brand/bots/bot-1.jpg' },
      { id: 900002, name: 'Allah 🕌🕋', avatar: '/brand/bots/bot-2.jpg' },
      { id: 900003, name: 'Dagmawi 🇪🇹🇪🇹🇪🇹', avatar: '/brand/bots/bot-3.jpg' },
      { id: 900004, name: 'Ashu', avatar: '/brand/bots/bot-4.jpg' },
      { id: 900005, name: 'Hámžéx Hàbîbíi', avatar: '/brand/bots/bot-5.jpg' },
      { id: 900006, name: 'addis', avatar: null },
      { id: 900007, name: 'abel', avatar: null },
      { id: 900008, name: 'hanah a', avatar: null },
    ]);
  });

  it('normalizes duplicate games and stakes from admin input', () => {
    const parsed = parsePracticeBotSettings({
      ...DEFAULT_PRACTICE_BOT_SETTINGS,
      games: ['ludo', 'ludo', 'xo'],
      amounts: [100, 30, 100, 50],
    });
    expect(parsed?.games).toEqual(['ludo', 'xo']);
    expect(parsed?.amounts).toEqual([30, 50, 100]);
  });

  it.each([
    ['no games', { games: [] }],
    ['an unsupported game', { games: ['poker'] }],
    ['a fractional stake', { amounts: [30.5] }],
    ['too many rooms per game', { maxRoomsPerGame: 4 }],
    ['skill above 100', { skill: 101 }],
    ['a delay below one second', { turnDelayMinMs: 500 }],
    ['a maximum delay below the minimum', { turnDelayMinMs: 9000, turnDelayMaxMs: 6000 }],
    ['a waiting room below one minute', { waitingSeconds: 30 }],
  ])('rejects %s', (_label, override) => {
    expect(parsePracticeBotSettings({ ...DEFAULT_PRACTICE_BOT_SETTINGS, ...override })).toBeNull();
  });

  it('caps daily practice tables so bots cannot exhaust the account write budget', () => {
    expect(practiceBudgetRemaining(0)).toBe(PRACTICE_DAILY_TABLE_BUDGET);
    expect(practiceBudgetRemaining(PRACTICE_DAILY_TABLE_BUDGET - 1)).toBe(1);
    expect(practiceBudgetRemaining(PRACTICE_DAILY_TABLE_BUDGET)).toBe(0);
    expect(practiceBudgetRemaining(PRACTICE_DAILY_TABLE_BUDGET * 3)).toBe(0);
    expect(practiceBudgetRemaining(-5)).toBe(PRACTICE_DAILY_TABLE_BUDGET);
  });
});

describe('practice bot move selection', () => {
  it('rolls at the start of a Ludo turn and then moves a legal token', () => {
    const start = initLudo(0, 4);
    expect(choosePracticeAction('ludo', start, 0, 40)).toEqual({ type: 'roll' });
    const rolled: LudoState = { ...start, dice: 6 };
    const action = choosePracticeAction('ludo', rolled, 0, 100);
    expect(action?.type).toBe('move');
    if (action?.type !== 'move' || !('token' in action)) throw new Error('Expected a token move.');
    expect(legalLudoActions(rolled)).toContain(action.token);
  });

  it('takes an immediate XO win for the bot as seat 0', () => {
    const state: XOState = {
      board: ['X', 'X', null, 'O', 'O', null, null, null, null],
      turn: 'O',
      winner: null,
    };
    expect(choosePracticeAction('xo', state, 0, 100)).toEqual({ type: 'move', index: 5 });
  });

  it('mirrors XO when the bot is seat 1 so it still plays its own mark', () => {
    const state: XOState = {
      board: ['O', 'O', null, 'X', 'X', null, null, null, null],
      turn: 'X',
      winner: null,
    };
    expect(choosePracticeAction('xo', state, 1, 100)).toEqual({ type: 'move', index: 5 });
  });

  it('returns a legal checker move that advances the seat-0 bot toward promotion', () => {
    const state = newCheckersGame(0);
    const action = choosePracticeAction('checkers', state, 0, 100);
    expect(action?.type).toBe('move');
    if (action?.type !== 'move' || !('from' in action) || !('to' in action)) throw new Error('Expected a checker move.');
    expect(legalCheckerMoves(state)).toContainEqual(expect.objectContaining({ from: action.from, to: action.to }));
    expect(action.to).toBeLessThan(action.from);
    expect(() => applyCheckerMove(state, action.from, action.to)).not.toThrow();
  });

  it('rotates a later checker position without losing legality', () => {
    const state: CheckersState = {
      ...newCheckersGame(0),
      board: newCheckersGame(0).board.map((piece, index) => index === 41 ? { player: 0, king: false } : index > 40 ? null : piece),
      moveCount: 6,
    };
    const action = choosePracticeAction('checkers', state, 0, 100);
    expect(action?.type).toBe('move');
    if (action?.type !== 'move' || !('from' in action) || !('to' in action)) throw new Error('Expected a checker move.');
    expect(legalCheckerMoves(state)).toContainEqual(expect.objectContaining({ from: action.from, to: action.to }));
  });

  it('does not move after the game is over', () => {
    expect(choosePracticeAction('xo', { board: Array(9).fill(null), turn: 'X', winner: 'X' } as XOState, 0, 100)).toBeNull();
  });

  it('plans organic Ludo tables without duplicating busy bots and with staggered timers', () => {
    let seed = 0.25;
    const rng = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    const busy = new Set([900001, 900003]);
    const planned = planOrganicLudoTables({
      eligibleBotIds: DEFAULT_PRACTICE_BOT_SETTINGS.botIds,
      busyBotIds: busy,
      existingWaitingAmounts: [],
      configuredAmounts: [30, 50, 100],
      standardAmounts: [30, 50, 100, 200, 300, 500, 1000],
      customEnabled: true,
      waitingSeconds: 90,
      rng,
    });
    expect(planned.length).toBeGreaterThanOrEqual(3);
    expect(planned.length).toBeLessThanOrEqual(5);
    for (const room of planned) {
      expect(busy.has(room.botId)).toBe(false);
      expect([1, 2, 4]).toContain(room.crownTarget);
      expect(['yellow', 'blue', 'green', 'red']).toContain(room.player0Color);
      expect(room.waitSeconds).toBeGreaterThanOrEqual(45);
      expect(room.waitSeconds).toBeLessThanOrEqual(90);
    }
    expect(new Set(planned.map((r) => r.botId)).size).toBe(planned.length);
  });

  it('returns valid dice rolls 1..6 for bot Ludo turns', () => {
    const start = initLudo(1, 1);
    for (let i = 0; i < 20; i++) {
      const roll = rollBotLudoDice(start, 1, 85);
      expect(roll).toBeGreaterThanOrEqual(1);
      expect(roll).toBeLessThanOrEqual(6);
      expect(Number.isInteger(roll)).toBe(true);
    }
  });
});
