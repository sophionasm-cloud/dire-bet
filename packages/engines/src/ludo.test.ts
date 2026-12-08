import { describe, expect, it } from 'vitest';
import { bestLudoToken, chooseLudoMove, initLudo, legalLudoActions, LUDO_DICE_WEIGHTS, LUDO_HOME, LUDO_MOVE_ACCURACY, LUDO_TIERS, LUDO_TIER_WINS, moveLudo, randomLudoFace, rankLudoMoves, rollLudo } from './ludo';

describe('Ludo rules', () => {
  it('requires a six to leave base and grants an extra roll', () => {
    const failed = rollLudo(initLudo(), 4);
    expect(failed.turn).toBe(1);
    expect(failed.dice).toBeNull();
    expect(failed.lastDice).toBe(4);
    expect(failed.rollVersion).toBe(1);
    expect(failed.lastRoller).toBe(0);
    const six = rollLudo(initLudo(), 6);
    expect(six.lastRoller).toBe(0);
    expect(legalLudoActions(six)).toEqual([0, 1, 2, 3]);
    const moved = moveLudo(six, 0);
    expect(moved.tokens[0][0]).toBe(0);
    expect(moved.turn).toBe(0);
    expect(moved.consecutiveSixes).toBe(1);
  });

  it('forfeits the turn after three sixes in a row', () => {
    const first = rollLudo(initLudo(), 6);
    const second = rollLudo(moveLudo(first, 0), 6);
    const third = rollLudo(moveLudo(second, 1), 6);
    expect(third.turn).toBe(1);
    expect(third.dice).toBeNull();
    expect(third.consecutiveSixes).toBe(0);
    expect(third.lastEvent).toBe('triple-six');
    expect(third.lastDice).toBe(6);
    expect(third.lastRoller).toBe(0);
  });

  it('attributes every roll to the player who rolled it, whichever seat starts', () => {
    expect(initLudo(1).lastRoller).toBeNull();
    expect(rollLudo(initLudo(1), 3).lastRoller).toBe(1);
    const first = rollLudo(initLudo(1), 6);
    const second = rollLudo(moveLudo(first, 0), 6);
    const third = rollLudo(moveLudo(second, 1), 6);
    expect(third.lastEvent).toBe('triple-six');
    expect(third.lastRoller).toBe(1);
    expect(third.turn).toBe(0);
  });

  it('captures an opponent off a non-safe track cell and grants an extra turn', () => {
    const state = { ...initLudo(), tokens: [[1, -1, -1, -1], [28, -1, -1, -1]] as [number[], number[]], dice: 1 };
    const moved = moveLudo(state, 0);
    expect(moved.tokens[1][0]).toBe(-1);
    expect(moved.lastEvent).toBe('capture');
    expect(moved.turn).toBe(0);
  });

  it('protects tokens on safe star cells from capture', () => {
    const state = { ...initLudo(), tokens: [[7, -1, -1, -1], [34, -1, -1, -1]] as [number[], number[]], dice: 1 };
    const moved = moveLudo(state, 0);
    expect(moved.tokens[0][0]).toBe(8);
    expect(moved.tokens[1][0]).toBe(34);
    expect(moved.lastEvent).toBe('move');
    expect(moved.turn).toBe(1);
  });

  it('enters home lane at step 51 without being capturable on the outer track', () => {
    const state = { ...initLudo(), tokens: [[50, -1, -1, -1], [25, -1, -1, -1]] as [number[], number[]], dice: 1 };
    const moved = moveLudo(state, 0);
    expect(moved.tokens[0][0]).toBe(51);
    expect(moved.tokens[1][0]).toBe(25);
    expect(moved.lastEvent).toBe('move');
  });

  it('grants an extra turn when a token reaches home without winning yet', () => {
    const state = { ...initLudo(0, 4), tokens: [[54, -1, -1, -1], [-1, -1, -1, -1]] as [number[], number[]], dice: 2 };
    const moved = moveLudo(state, 0);
    expect(moved.tokens[0][0]).toBe(56);
    expect(moved.lastEvent).toBe('home');
    expect(moved.winner).toBeNull();
    expect(moved.turn).toBe(0);
  });

  it('finishes in six steps from the home-lane entry arrow without requiring a second move', () => {
    const state = { ...initLudo(0, 1), tokens: [[50, -1, -1, -1], [-1, -1, -1, -1]] as [number[], number[]], dice: 6 };
    const moved = moveLudo(state, 0);
    expect(moved.tokens[0][0]).toBe(56);
    expect(moved.lastEvent).toBe('win');
    expect(moved.winner).toBe(0);
  });

  it('requires an exact roll to enter home', () => {
    const state = { ...initLudo(), tokens: [[55, -1, -1, -1], [-1, -1, -1, -1]] as [number[], number[]], dice: 2 };
    expect(legalLudoActions(state)).toEqual([]);
    expect(() => moveLudo(state, 0)).toThrow('Illegal move');
  });

  it.each([1, 2, 4] as const)('ends at the selected %i-crown target', (target) => {
    const tokens: [number[], number[]] = [[...Array(target - 1).fill(56), 55, ...Array(4 - target).fill(-1)], [-1, -1, -1, -1]];
    expect(moveLudo({ ...initLudo(0, target), tokens, dice: 1 }, target - 1).winner).toBe(0);
  });

  it.each([2, 4] as const)('does not end before the selected %i-crown target', (target) => {
    const finished = target - 2;
    const tokens: [number[], number[]] = [[...Array(finished).fill(56), 55, ...Array(3 - finished).fill(-1)], [-1, -1, -1, -1]];
    expect(moveLudo({ ...initLudo(0, target), tokens, dice: 1 }, finished).winner).toBeNull();
  });

  it('prefers escaping danger onto a safe star cell over moving an unthreatened token into risk', () => {
    // Player 1 token 0 is at step 7 (track cell 33), threatened by player 0 at step 30 (track cell 30, 3 steps behind).
    // With dice 1, token 0 moves to step 8 (track cell 34, a safe star cell!).
    const state = { ...initLudo(1, 1), tokens: [[30, -1, -1, -1], [7, 20, -1, -1]] as [number[], number[]], dice: 1 };
    expect(bestLudoToken(state)).toBe(0);
  });
});

describe('Ludo bot difficulty', () => {
  it('uses the published dice table for offline practice rolls too', () => {
    expect([...LUDO_DICE_WEIGHTS]).toEqual([1_375, 2_250, 1_375, 1_375, 1_375, 2_250]);
    expect(randomLudoFace(() => 0)).toBe(1);
    expect(randomLudoFace(() => 0.1374)).toBe(1);
    expect(randomLudoFace(() => 0.1375)).toBe(2);
    expect(randomLudoFace(() => 0.3624)).toBe(2);
    expect(randomLudoFace(() => 0.3625)).toBe(3);
    expect(randomLudoFace(() => 0.999999999)).toBe(6);
  });

  it('exposes easy, medium and hard as a 2/5, 3/5, 4/5 ladder', () => {
    expect([...LUDO_TIERS]).toEqual(['easy', 'medium', 'hard']);
    expect(LUDO_TIER_WINS).toEqual({ easy: 2, medium: 3, hard: 4 });
    expect(LUDO_MOVE_ACCURACY.easy).toBeLessThan(LUDO_MOVE_ACCURACY.medium);
    expect(LUDO_MOVE_ACCURACY.medium).toBeLessThan(LUDO_MOVE_ACCURACY.hard);
  });

  it('plays the top move most of the time and a ranked alternative when it slips', () => {
    const state = {
      ...initLudo(0, 1),
      tokens: [[27, 7, -1, -1], [2, -1, -1, -1]] as [number[], number[]],
      dice: 1,
    };
    const ranked = rankLudoMoves(state, 'advanced');
    expect(chooseLudoMove(state, 'hard', () => 0)).toBe(ranked[0].token);

    let calls = 0;
    const slipped = () => calls++ === 0 ? 0.99 : 0;
    expect(chooseLudoMove(state, 'hard', slipped)).toBe(ranked[1].token);
    expect(LUDO_MOVE_ACCURACY.hard).toBeLessThan(100);
  });

  it('stays near its human-like accuracy over many decisions', () => {
    const state = {
      ...initLudo(0, 4),
      tokens: [[10, 40, -1, -1], [30, -1, -1, -1]] as [number[], number[]],
      dice: 1,
    };
    let seed = 123_456_789;
    const rng = () => {
      seed = (seed * 1_664_525 + 1_013_904_223) % 0x1_0000_0000;
      return seed / 0x1_0000_0000;
    };
    const decisions = 2_000;
    let easyTop = 0;
    let mediumTop = 0;
    let hardTop = 0;
    const easyBest = rankLudoMoves(state, 'normal')[0].token;
    const mediumBest = rankLudoMoves(state, 'advanced')[0].token;
    const hardBest = rankLudoMoves(state, 'advanced')[0].token;
    for (let index = 0; index < decisions; index++) {
      if (chooseLudoMove(state, 'easy', rng) === easyBest) easyTop++;
      if (chooseLudoMove(state, 'medium', rng) === mediumBest) mediumTop++;
      if (chooseLudoMove(state, 'hard', rng) === hardBest) hardTop++;
    }
    expect(easyTop / decisions).toBeGreaterThan(0.56);
    expect(easyTop / decisions).toBeLessThan(0.64);
    expect(mediumTop / decisions).toBeGreaterThan(0.64);
    expect(mediumTop / decisions).toBeLessThan(0.72);
    expect(hardTop / decisions).toBeGreaterThan(0.81);
    expect(hardTop / decisions).toBeLessThan(0.87);
  });

  it('ranks the tactical escape above progress at the advanced level', () => {
    // Player 1 sits on track cell 4, six behind player 0's token on cell 10.
    // Moving that token to cell 11 leaves the danger zone; token 1 is simply further along.
    const state = {
      ...initLudo(0, 4),
      tokens: [[10, 40, -1, -1], [30, -1, -1, -1]] as [number[], number[]],
      dice: 1,
    };
    const advanced = rankLudoMoves(state, 'advanced');
    const normal = rankLudoMoves(state, 'normal');
    expect(advanced[0].token).toBe(0);
    expect(advanced[0].reasons).toContain('escape');
    expect(normal[0].token).toBe(1);
  });

  it('ranks a capture above a quiet move at both levels', () => {
    const state = {
      ...initLudo(0, 1),
      tokens: [[27, 7, -1, -1], [2, -1, -1, -1]] as [number[], number[]],
      dice: 1,
    };
    expect(rankLudoMoves(state, 'advanced')[0]).toMatchObject({ token: 0 });
    expect(rankLudoMoves(state, 'advanced')[0].reasons).toContain('capture');
    expect(rankLudoMoves(state, 'normal')[0]).toMatchObject({ token: 0 });
    expect(rankLudoMoves(state, 'normal')[0].reasons).toContain('capture');
  });

  it('never throws away a finished token or the turn that follows it', () => {
    const state = {
      ...initLudo(0, 4),
      tokens: [[54, -1, -1, -1], [-1, -1, -1, -1]] as [number[], number[]],
      dice: 2,
    };
    const moved = moveLudo(state, 0);
    expect(moved.tokens[0][0]).toBe(LUDO_HOME);
    expect(moved.turn).toBe(0);
    expect(moved.dice).toBeNull();
    expect(legalLudoActions(moved)).toEqual([]);
    const nextRoll = rollLudo(moved, 3);
    expect(nextRoll.turn).toBe(1);
  });
});
