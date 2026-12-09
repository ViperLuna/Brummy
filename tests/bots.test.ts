import { describe, expect, it } from 'vitest';
import { botNextAction, botRummyAction } from '../src/engine/bot';
import { applyAction, newGame, startRound } from '../src/engine/game';
import { defaultConfig } from '../src/engine/types';
import type { Level } from '../src/engine/types';

function playRounds(seed: number, bots: number, level: Level, rounds: number) {
  const cfg = defaultConfig();
  cfg.goal = 0;
  cfg.players = Array.from({ length: bots }, (_, i) => ({ name: 'B' + i, kind: 'bot' as const, level, color: '#fff' }));
  const s = newGame(cfg, seed);
  let finished = 0;
  let actions = 0;
  let rummies = 0;
  while (finished < rounds) {
    let steps = 0;
    while (s.phase === 'turn') {
      const a = botNextAction(s);
      expect(a).not.toBeNull();
      const r = applyAction(s, a!);
      if (!r.ok) throw new Error(`illegal bot action ${JSON.stringify(a)}: ${r.error}`);
      // everyone also shouts "Rummy!" whenever they legally can (stress-tests out-of-turn claims)
      for (let p = 0; p < s.config.players.length; p++) {
        const ra = botRummyAction(s, p);
        if (!ra) continue;
        const rr = applyAction(s, ra);
        if (!rr.ok) throw new Error(`illegal rummy ${JSON.stringify(ra)}: ${rr.error}`);
        rummies++;
      }
      if (++steps > 2500) throw new Error('round did not finish');
    }
    actions += steps;
    // card conservation
    const total = s.hands.flat().length + s.draw.length + s.discard.length + s.melds.reduce((a, m) => a + m.cards.length, 0);
    expect(total).toBe(52 * s.decksUsed);
    expect(s.winner).not.toBeNull();
    finished++;
    startRound(s);
  }
  expect(rummies).toBeGreaterThanOrEqual(0);
  return actions;
}

describe('bots', () => {
  for (const level of ['easy', 'normal', 'hard'] as Level[]) {
    it(`${level} bots finish rounds legally with conserved cards`, () => {
      const t0 = Date.now();
      let a = 0;
      for (let seed = 1; seed <= 4; seed++) a += playRounds(seed * 977, 2 + (seed % 3), level, 3);
      console.log(level, 'actions', a, 'ms', Date.now() - t0);
      expect(a).toBeGreaterThan(0);
    }, 120000);
  }
  it('5 bots use two decks without breaking', () => {
    playRounds(31337, 5, 'normal', 2);
  }, 120000);
});

describe('log grammar', () => {
  it('never says "You is", "You has" or "You\'s" in the game log', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const cfg = defaultConfig();
      cfg.goal = 0;
      cfg.players = [
        { name: 'You', kind: 'human', level: 'hard', color: '#fff' },
        { name: 'Ruby', kind: 'bot', level: 'hard', color: '#f00' },
        { name: 'Jax', kind: 'bot', level: 'normal', color: '#0f0' },
      ];
      const s = newGame(cfg, seed * 101);
      for (let round = 0; round < 3; round++) {
        let steps = 0;
        while (s.phase === 'turn' && steps++ < 2500) applyAction(s, botNextAction(s)!);
        for (const line of s.log) {
          expect(line).not.toMatch(/\bYou (is|has|was)\b|You's|You wins|You played onto their/);
        }
        if (s.phase === 'roundOver') startRound(s);
      }
    }
  });

  it('bots usually notice when a play would hand the table a Rummy from the fan, by skill level', () => {
    const c = (rank: number, suit: number) => suit * 13 + (rank - 1);
    const rate = (level: Level) => {
      let lay = 0;
      const N = 300;
      for (let seed = 1; seed <= N; seed++) {
        const cfg = defaultConfig();
        cfg.players = [0, 1].map((i) => ({ name: 'B' + i, kind: 'bot' as const, level, color: '#fff' }));
        const s = newGame(cfg, seed);
        s.wildRank = 12;
        s.hands = [[c(6, 3), c(10, 2), c(13, 1), c(2, 0)], [c(9, 0)]];
        // a 3-4-5 club run; laying the 6♣ would make the 7♣ in the fan callable
        s.melds = [{ id: 1, kind: 'run', home: 1, rank: 0, suit: 3, start: 2, cards: [c(3, 3), c(4, 3), c(5, 3)].map((id) => ({ id, owner: 1, wild: false })) }];
        s.discard = [c(7, 3)]; s.discardInfo = {}; s.discardCount = 0; s.rummyOpen = [];
        s.draw = [c(8, 1), c(9, 1)]; s.turn = 0; s.turnPhase = 'play'; s.phase = 'turn'; s.mustPlay = null; s.pickedTop = null;
        const a = botNextAction(s);
        if (a && a.type === 'layoff') lay++;
      }
      return lay / N;
    };
    const hard = rate('hard');
    const normal = rate('normal');
    const easy = rate('easy');
    expect(hard).toBeLessThan(0.25); // mostly looks, occasionally misses
    expect(hard).toBeGreaterThan(0); // but it is still human-ish: it does miss now and then
    expect(normal).toBeGreaterThan(hard);
    expect(easy).toBeGreaterThan(normal);
  });
});
