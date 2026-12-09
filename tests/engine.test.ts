import { describe, expect, it } from 'vitest';
import { cardPoints } from '../src/engine/cards';
import { applyAction, canTakeDiscard, newGame, rummyOptions, scoreRound, startRound } from '../src/engine/game';
import { canSwap, isLockedWild, layoffOptions, newMeldOptions } from '../src/engine/melds';
import { defaultConfig } from '../src/engine/types';
import type { GameState, Meld } from '../src/engine/types';

// card id helper: c(rank, suit) suit 0=S 1=H 2=D 3=C, deck 0
const c = (rank: number, suit: number, deck = 0) => deck * 52 + suit * 13 + (rank - 1);
const S = 0, H = 1, D = 2, C = 3;
const cfg = defaultConfig();
const WILD = 7; // pretend 7s are wild in hand-built scenarios

function blank(): GameState {
  const s = newGame(cfg, 42);
  s.hands = s.config.players.map(() => []);
  s.melds = [];
  s.discard = [c(13, C)];
  s.draw = [c(2, C), c(3, C), c(4, C)];
  s.wildRank = WILD;
  s.turn = 0;
  s.turnPhase = 'start';
  s.phase = 'turn';
  s.mustPlay = null;
  return s;
}

describe('dealing', () => {
  it('gives hand sizes from the first face-up card, dealer last, wild = dealer last card', () => {
    for (let seed = 1; seed < 40; seed++) {
      const s = newGame(cfg, seed);
      const n = cfg.players.length;
      // dealer is dealt last
      expect(s.dealOrder[s.dealOrder.length - 1].to).toBe(s.dealer);
      expect(s.dealOrder[s.dealOrder.length - 1].faceUp).toBe(true);
      expect(s.dealOrder[0].to).toBe((s.dealer + 1) % n);
      for (let p = 0; p < n; p++) {
        const first = s.firstCards[p] % 13 + 1;
        const extra = first === 2 ? 3 : first >= 10 || first === 1 ? 10 : first;
        expect(s.hands[p].length).toBe(1 + extra);
      }
      // the dealer always holds at least one wild
      expect(s.hands[s.dealer].some((id) => (id % 13) + 1 === s.wildRank)).toBe(true);
      const total = s.hands.reduce((a, h) => a + h.length, 0) + s.draw.length + s.discard.length;
      expect(total).toBe(52 * s.decksUsed);
      expect(s.discard).toHaveLength(1);
    }
  });
  it('uses two decks for five or more players', () => {
    const big = defaultConfig();
    big.players = Array.from({ length: 5 }, (_, i) => ({ name: 'P' + i, kind: 'bot' as const, level: 'easy' as const, color: '#fff' }));
    const s = newGame(big, 3);
    expect(s.decksUsed).toBe(2);
  });
  it('rotates the dealer', () => {
    const s = newGame(cfg, 5);
    const d = s.dealer;
    startRound(s);
    expect(s.dealer).toBe((d + 1) % cfg.players.length);
  });
});

describe('sets and runs', () => {
  it('requires 3 cards, different suits for sets', () => {
    expect(newMeldOptions([c(5, S), c(5, H), c(5, D)], WILD, cfg)).toHaveLength(1);
    expect(newMeldOptions([c(5, S), c(5, H)], WILD, cfg)).toHaveLength(0);
    expect(newMeldOptions([c(5, S), c(5, S, 1), c(5, D)], WILD, cfg)).toHaveLength(0);
  });
  it('allows a set made only of wilds', () => {
    const o = newMeldOptions([c(7, S), c(7, H), c(7, D)], WILD, cfg);
    expect(o).toHaveLength(1);
    expect(o[0].kind).toBe('set');
  });
  it('a run needs two real cards', () => {
    expect(newMeldOptions([c(5, S), c(7, S), c(7, H)], WILD, cfg).filter((o) => o.kind === 'run')).toHaveLength(0);
    expect(newMeldOptions([c(5, S), c(6, S), c(7, H)], WILD, cfg).filter((o) => o.kind === 'run').length).toBeGreaterThan(0);
  });
  it('runs wrap: Q K A 2 3 and K A 2', () => {
    const o = newMeldOptions([c(12, S), c(13, S), c(1, S), c(2, S), c(3, S)], WILD, cfg);
    expect(o.filter((x) => x.kind === 'run')).toHaveLength(1);
    expect(newMeldOptions([c(13, S), c(1, S), c(2, S)], WILD, cfg).filter((x) => x.kind === 'run')).toHaveLength(1);
  });
  it('fills a gap with a wild', () => {
    const o = newMeldOptions([c(6, S), c(8, S), c(7, H)], WILD, cfg).filter((x) => x.kind === 'run');
    expect(o).toHaveLength(1);
    expect(o[0].order).toEqual([c(6, S), c(7, H), c(8, S)]);
  });
  it('offers both ends for an ambiguous wild', () => {
    const o = newMeldOptions([c(5, S), c(6, S), c(7, H)], WILD, cfg).filter((x) => x.kind === 'run');
    expect(o.map((x) => x.start).sort()).toEqual([3, 4]); // 4-5-6 or 5-6-7
  });
});

describe('layoffs', () => {
  const run = (cards: number[], start: number, suit: number, home = 1): Meld => ({
    id: 1, kind: 'run', home, rank: 0, suit, start,
    cards: cards.map((id) => ({ id, owner: home, wild: (id % 13) + 1 === WILD })),
  });
  it('K can be played off A 2 3', () => {
    const m = run([c(1, S), c(2, S), c(3, S)], 0, S);
    const o = layoffOptions(m, [c(13, S)], WILD, cfg);
    expect(o).toHaveLength(1);
    expect(o[0].front).toHaveLength(1);
  });
  it('wild can go on either end of a run', () => {
    const m = run([c(5, S), c(6, S), c(8, S)].slice(0, 2).concat([c(7, S)]).sort(), 4, S);
    const o = layoffOptions(m, [c(7, D)], WILD, cfg);
    expect(o.length).toBe(2);
  });
  it('a wild can complete a set even if that natural is in a run', () => {
    const s = blank();
    s.melds = [
      { id: 1, kind: 'set', home: 1, rank: 4, suit: -1, start: 0, cards: [c(4, H), c(4, D), c(4, C)].map((id) => ({ id, owner: 1, wild: false })) },
      { id: 2, kind: 'run', home: 1, rank: 0, suit: S, start: 1, cards: [c(2, S), c(3, S), c(4, S)].map((id) => ({ id, owner: 1, wild: false })) },
    ];
    s.hands[0] = [c(7, S), c(9, C)];
    s.hands[1] = [c(9, S)];
    expect(applyAction(s, { type: 'draw', player: 0 }).ok).toBe(true);
    const r = applyAction(s, { type: 'layoff', player: 0, meldId: 1, cardIds: [c(7, S)] });
    expect(r.ok).toBe(true);
    expect(s.melds[0].cards).toHaveLength(4);
    // a fifth card is refused
    s.hands[0].push(c(7, H));
    expect(applyAction(s, { type: 'layoff', player: 0, meldId: 1, cardIds: [c(7, H)] }).ok).toBe(false);
  });
});

describe('swapping wilds', () => {
  it('a real 4♠ replaces a wild standing as 4♠ and the wild owner scores 5 not 100', () => {
    const s = blank();
    s.melds = [{
      id: 1, kind: 'run', home: 1, rank: 0, suit: S, start: 1,
      cards: [{ id: c(2, S), owner: 1, wild: false }, { id: c(3, S), owner: 1, wild: false }, { id: c(7, D), owner: 1, wild: true }],
    }];
    // slot 2 stands as the 4♠
    expect(canSwap(s.melds[0], 2, c(4, S), WILD)).toBe(true);
    expect(canSwap(s.melds[0], 2, c(4, H), WILD)).toBe(false);
    s.hands[0] = [c(4, S), c(9, H)];
    const r = applyAction(s, { type: 'swap', player: 0, meldId: 1, slot: 2, cardId: c(4, S) });
    expect(r.ok).toBe(true);
    expect(s.hands[0]).toContain(c(7, D));
    expect(s.melds[0].cards[2]).toMatchObject({ id: c(4, S), owner: 1, wild: false });
    // swapping is not a draw and only allowed before drawing
    expect(s.turnPhase).toBe('start');
    applyAction(s, { type: 'draw', player: 0 });
    s.hands[0].push(c(4, S, 1));
    expect(applyAction(s, { type: 'swap', player: 0, meldId: 1, slot: 2, cardId: c(4, S, 1) }).ok).toBe(false);
  });
  it('several wilds can be swapped in one turn, all before drawing', () => {
    const s = blank();
    s.melds = [
      { id: 1, kind: 'run', home: 1, rank: 0, suit: S, start: 1,
        cards: [{ id: c(2, S), owner: 1, wild: false }, { id: c(3, S), owner: 1, wild: false }, { id: c(7, D), owner: 1, wild: true }] },
      { id: 2, kind: 'run', home: 2, rank: 0, suit: H, start: 8,
        cards: [{ id: c(9, H), owner: 2, wild: false }, { id: c(10, H), owner: 2, wild: false }, { id: c(7, C), owner: 2, wild: true }] },
    ];
    s.hands[0] = [c(4, S), c(11, H), c(13, D)];
    expect(applyAction(s, { type: 'swap', player: 0, meldId: 1, slot: 2, cardId: c(4, S) }).ok).toBe(true);
    expect(s.turnPhase).toBe('start');
    expect(applyAction(s, { type: 'swap', player: 0, meldId: 2, slot: 2, cardId: c(11, H) }).ok).toBe(true);
    expect(s.hands[0]).toEqual(expect.arrayContaining([c(7, D), c(7, C), c(13, D)]));
    expect(s.hands[0]).toHaveLength(3);
    // the original owners are still credited for the cards that replaced their wilds
    expect(s.melds[0].cards[2].owner).toBe(1);
    expect(s.melds[1].cards[2].owner).toBe(2);
    expect(applyAction(s, { type: 'draw', player: 0 }).ok).toBe(true);
  });
  it('a wild in a set can be swapped by either missing suit', () => {
    const m: Meld = { id: 1, kind: 'set', home: 1, rank: 4, suit: -1, start: 0, cards: [{ id: c(4, S), owner: 1, wild: false }, { id: c(4, D), owner: 1, wild: false }, { id: c(7, C), owner: 1, wild: true }] };
    expect(canSwap(m, 2, c(4, H), WILD)).toBe(true);
    expect(canSwap(m, 2, c(4, C), WILD)).toBe(true);
    expect(canSwap(m, 2, c(4, S, 1), WILD)).toBe(false); // suit already in the set
  });
  it('wilds standing as their own rank, or in an all-wild set, are locked', () => {
    const run: Meld = { id: 1, kind: 'run', home: 1, rank: 0, suit: S, start: 4, cards: [c(5, S), c(6, S), c(7, D)].map((id) => ({ id, owner: 1, wild: (id % 13) + 1 === WILD })) };
    expect(isLockedWild(run, 2, WILD)).toBe(true);
    const set: Meld = { id: 2, kind: 'set', home: 1, rank: WILD, suit: -1, start: 0, cards: [c(7, S), c(7, H), c(7, D)].map((id) => ({ id, owner: 1, wild: true })) };
    expect(isLockedWild(set, 0, WILD)).toBe(true);
  });
});

describe('turn flow', () => {
  it('discard pickup: bottom card must be in the first play', () => {
    const s = blank();
    s.discard = [c(9, H), c(2, C), c(13, D)];
    s.hands[0] = [c(10, H), c(11, H), c(3, S)];
    // taking 9♥ (3 cards) is legal because 9♥ 10♥ J♥ is a run
    expect(canTakeDiscard(s, 0, 0).ok).toBe(true);
    // taking 2♣ + K♦ has no play for 2♣
    expect(canTakeDiscard(s, 0, 1).ok).toBe(false);
    expect(canTakeDiscard(s, 0, 2).ok).toBe(true); // top card only: always fine
    expect(applyAction(s, { type: 'take', player: 0, index: 0 }).ok).toBe(true);
    expect(applyAction(s, { type: 'discard', player: 0, cardId: c(3, S) }).ok).toBe(false);
    expect(applyAction(s, { type: 'meld', player: 0, cardIds: [c(10, H), c(11, H), c(13, D)] }).ok).toBe(false);
    expect(applyAction(s, { type: 'meld', player: 0, cardIds: [c(9, H), c(10, H), c(11, H)] }).ok).toBe(true);
  });
  it('taking only the top discard does not let you throw that same card back', () => {
    const s = blank();
    s.discard = [c(9, H), c(13, D)];
    s.hands[0] = [c(2, S), c(3, S)];
    expect(applyAction(s, { type: 'take', player: 0, index: 1 }).ok).toBe(true);
    const bad = applyAction(s, { type: 'discard', player: 0, cardId: c(13, D) });
    expect(bad.ok).toBe(false);
    expect(s.turn).toBe(0);
    expect(applyAction(s, { type: 'discard', player: 0, cardId: c(2, S) }).ok).toBe(true);
    expect(s.discard[s.discard.length - 1]).toBe(c(2, S));
    expect(s.turn).toBe(1);
    // ...but a drawn card (from the pile) may be discarded straight away
    expect(applyAction(s, { type: 'draw', player: 1 }).ok).toBe(true);
    const drawn = s.last!.cardIds[0];
    expect(applyAction(s, { type: 'discard', player: 1, cardId: drawn }).ok).toBe(true);
  });
  it('a floating player who takes the top card may still discard it to go out', () => {
    const s = blank();
    s.discard = [c(13, D)];
    s.hands[0] = [];
    expect(applyAction(s, { type: 'take', player: 0, index: 0 }).ok).toBe(true);
    expect(applyAction(s, { type: 'discard', player: 0, cardId: c(13, D) }).ok).toBe(true);
    expect(s.phase).toBe('roundOver');
  });
  it('drawing one card lets you discard immediately', () => {
    const s = blank();
    s.hands[0] = [c(2, S), c(9, H)];
    expect(applyAction(s, { type: 'draw', player: 0 }).ok).toBe(true);
    expect(applyAction(s, { type: 'discard', player: 0, cardId: c(2, S) }).ok).toBe(true);
    expect(s.turn).toBe(1);
  });
  it('trying to add the exact card a wild stands in for, after drawing, explains swaps are before the draw', () => {
    const s = blank();
    s.hands[0] = [c(9, C), c(10, H)];
    s.melds = [{ id: 1, kind: 'set', home: 1, rank: 9, suit: 0, start: 0, cards: [
      { id: c(9, S), owner: 1, wild: false }, { id: c(9, H), owner: 1, wild: false },
      { id: c(9, D), owner: 1, wild: false }, { id: c(WILD, S), owner: 1, wild: true }] }];
    s.nextMeldId = 2;
    s.draw = [c(2, C)];
    applyAction(s, { type: 'draw', player: 0 });
    const r = applyAction(s, { type: 'layoff', player: 0, meldId: 1, cardIds: [c(9, C)] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/before you draw/);
  });

  it('out cold: going from nothing on the table to out in a single turn', () => {
    const s = blank();
    s.hands[0] = [c(5, S), c(5, H), c(5, D), c(9, H)];
    s.hands[1] = [c(9, S), c(10, S)];
    s.hands[2] = [c(2, S), c(2, H)];
    s.draw = [c(5, C)];
    applyAction(s, { type: 'draw', player: 0 });
    expect(applyAction(s, { type: 'meld', player: 0, cardIds: [c(5, S), c(5, H), c(5, D), c(5, C)] }).ok).toBe(true);
    expect(applyAction(s, { type: 'discard', player: 0, cardId: c(9, H) }).ok).toBe(true);
    expect(s.phase).toBe('roundOver');
    expect(s.outCold).toBe(true);
  });

  it('not out cold when the winner already had plays on the table from an earlier turn', () => {
    const s = blank();
    s.hands[0] = [c(5, S), c(5, H), c(5, D), c(9, H), c(9, D), c(9, C), c(10, S)];
    s.hands[1] = [c(2, D), c(10, D), c(3, D)];
    s.hands[2] = [c(2, S), c(2, H), c(3, H)];
    s.draw = [c(12, H), c(11, D), c(4, S), c(9, S), c(4, H), c(4, D), c(5, C)];
    const go = (p: number, a: object) => expect(applyAction(s, { player: p, ...a } as never).ok).toBe(true);
    go(0, { type: 'draw' });
    go(0, { type: 'meld', cardIds: [c(5, S), c(5, H), c(5, D), c(5, C)] });
    go(0, { type: 'discard', cardId: c(10, S) });
    for (const p of [1, 2]) { go(p, { type: 'draw' }); go(p, { type: 'discard', cardId: s.hands[p][0] }); }
    go(0, { type: 'draw' });
    go(0, { type: 'meld', cardIds: [c(9, H), c(9, D), c(9, C), c(9, S)] });
    expect(s.floating[0]).toBe(true);
    for (const p of [1, 2]) { go(p, { type: 'draw' }); go(p, { type: 'discard', cardId: s.hands[p][0] }); }
    expect(s.turn).toBe(0);
    expect(s.turnTableStart).toBe(8);
    go(0, { type: 'draw' });
    go(0, { type: 'discard', cardId: s.hands[0][0] });
    expect(s.phase).toBe('roundOver');
    expect(s.winner).toBe(0);
    expect(s.outCold).toBe(false);
  });

  it('playing your last card floats; discarding your last card ends the round', () => {
    const s = blank();
    s.hands[0] = [c(5, S), c(5, H), c(5, D)];
    s.hands[1] = [c(9, S), c(10, S)];
    s.hands[2] = [c(2, S), c(2, H)];
    // take top discard then lay down a set of 5s using only hand cards + K? build: draw gives 2♣ (top of draw)
    s.draw = [c(5, C)];
    applyAction(s, { type: 'draw', player: 0 });
    expect(applyAction(s, { type: 'meld', player: 0, cardIds: [c(5, S), c(5, H), c(5, D), c(5, C)] }).ok).toBe(true);
    expect(s.floating[0]).toBe(true);
    expect(s.turn).toBe(1);
    // floating player draws and discards to go out
    s.turn = 0; s.turnPhase = 'start';
    s.draw = [c(9, H)];
    applyAction(s, { type: 'draw', player: 0 });
    const r = applyAction(s, { type: 'discard', player: 0, cardId: c(9, H) });
    expect(r.ok).toBe(true);
    expect(s.phase).toBe('roundOver');
    expect(s.winner).toBe(0);
  });
  it('reshuffles the discards when the draw pile runs out', () => {
    const s = blank();
    s.draw = [];
    s.discard = [c(2, S), c(3, S), c(4, S)];
    s.hands[0] = [c(9, H)];
    expect(applyAction(s, { type: 'draw', player: 0 }).ok).toBe(true);
    expect(s.discard).toEqual([c(4, S)]);
    expect(s.hands[0]).toHaveLength(2);
  });
});

describe('scoring', () => {
  it('scores table cards by owner, deducts hand, wild=100, ace=15', () => {
    const s = blank();
    s.melds = [{
      id: 1, kind: 'run', home: 1, rank: 0, suit: S, start: 11,
      cards: [{ id: c(12, S), owner: 1, wild: false }, { id: c(13, S), owner: 0, wild: false }, { id: c(1, S), owner: 1, wild: false }, { id: c(7, D), owner: 0, wild: true }],
    }];
    s.hands[0] = [c(9, S), c(1, H)];
    s.hands[1] = [c(7, H)];
    s.hands[2] = [];
    const rows = scoreRound(s);
    expect(rows[0].table).toBe(10 + 100);
    expect(rows[0].hand).toBe(5 + 15);
    expect(rows[1].table).toBe(10 + 15);
    expect(rows[1].hand).toBe(100);
    expect(rows[2].delta).toBe(0);
    expect(cardPoints(c(10, S), WILD, cfg.points)).toBe(10);
    expect(cardPoints(c(2, S), WILD, cfg.points)).toBe(5);
  });
  it('goal 0 never ends the game, goal > 0 does', () => {
    const s = blank();
    s.config.goal = 0;
    s.hands[0] = [];
    applyAction(s, { type: 'draw', player: 0 });
    s.totals = [900, 0, 0];
    applyAction(s, { type: 'discard', player: 0, cardId: s.hands[0][0] });
    expect(s.phase).toBe('roundOver');
    expect(s.gameWinner).toBeNull();
    const t = blank();
    t.config.goal = 500;
    t.totals = [495, 0, 0];
    t.hands[0] = [];
    t.melds = [{ id: 1, kind: 'set', home: 0, rank: 5, suit: -1, start: 0, cards: [c(5, S), c(5, H), c(5, D)].map((id) => ({ id, owner: 0, wild: false })) }];
    applyAction(t, { type: 'draw', player: 0 });
    applyAction(t, { type: 'discard', player: 0, cardId: t.hands[0][0] });
    expect(t.phase).toBe('roundOver');
    expect(t.gameWinner).toBe(0);
  });
});

describe('Rummy calls', () => {
  const run345 = (): Meld => ({ id: 1, kind: 'run', home: 1, rank: 0, suit: S, start: 2, cards: [c(3, S), c(4, S), c(5, S)].map((id) => ({ id, owner: 1, wild: false })) });

  it('a discard that fits a meld can be called by others, but not by the discarder (yet)', () => {
    const s = blank();
    s.melds = [run345()];
    s.hands[0] = [c(6, S), c(2, D)];
    s.hands[1] = [c(9, H)]; s.hands[2] = [c(9, D)];
    applyAction(s, { type: 'draw', player: 0 });
    expect(applyAction(s, { type: 'discard', player: 0, cardId: c(6, S) }).ok).toBe(true);
    expect(rummyOptions(s, 0)).toHaveLength(0); // discarder is locked out
    expect(rummyOptions(s, 2).map((o) => o.cardId)).toContain(c(6, S)); // everybody else, any time
    expect(rummyOptions(s, 1).length).toBeGreaterThan(0);
    // player 1 discards: now player 0 may call it
    applyAction(s, { type: 'draw', player: 1 });
    applyAction(s, { type: 'discard', player: 1, cardId: c(9, H) });
    expect(rummyOptions(s, 0).map((o) => o.cardId)).toContain(c(6, S));
  });

  it('whoever just discarded is locked out of every Rummy, even on older cards, until another player discards', () => {
    const s = blank();
    s.melds = [run345()];
    s.hands[0] = [c(6, S), c(2, D)];
    s.hands[1] = [c(9, H)]; s.hands[2] = [c(9, D)];
    applyAction(s, { type: 'draw', player: 0 });
    applyAction(s, { type: 'discard', player: 0, cardId: c(6, S) });
    applyAction(s, { type: 'draw', player: 1 });
    applyAction(s, { type: 'discard', player: 1, cardId: c(9, H) });
    expect(rummyOptions(s, 1)).toHaveLength(0); // player 1 just discarded: no Rummy on the older 6♠ either
    expect(rummyOptions(s, 2).map((o) => o.cardId)).toContain(c(6, S));
    expect(rummyOptions(s, 0).map((o) => o.cardId)).toContain(c(6, S));
    applyAction(s, { type: 'draw', player: 2 });
    applyAction(s, { type: 'discard', player: 2, cardId: c(9, D) });
    expect(rummyOptions(s, 2)).toHaveLength(0); // the lock moves to the new discarder
    expect(rummyOptions(s, 1).map((o) => o.cardId)).toContain(c(6, S)); // and player 1 is free again
  });

  it('a play made this turn is closed to Rummy until that turn ends', () => {
    const s = blank();
    // an 8♣ from an earlier discard fits the old set of 8s (so it is open) and would also fit a 9-10-J♣ run laid this turn
    s.melds = [{ id: 7, kind: 'set', home: 1, rank: 8, suit: -1, start: 0, cards: [c(8, S), c(8, H), c(8, D)].map((id) => ({ id, owner: 1, wild: false })) }];
    s.nextMeldId = 8;
    s.discard = [c(8, C), c(4, C)];
    s.discardInfo = {}; s.discardCount = 0;
    s.rummyOpen = [c(8, C)];
    s.hands[0] = [c(9, C), c(10, C), c(11, C), c(2, D)];
    s.turn = 0; s.turnPhase = 'start';
    applyAction(s, { type: 'draw', player: 0 });
    expect(rummyOptions(s, 1).map((o) => o.meldId)).toContain(7); // open onto the old set
    // player 0 lays a brand-new run this turn
    const laid = applyAction(s, { type: 'meld', player: 0, cardIds: [c(9, C), c(10, C), c(11, C)] });
    expect(laid.ok).toBe(true);
    const newId = s.melds[s.melds.length - 1].id;
    expect(rummyOptions(s, 1).every((o) => o.meldId !== newId)).toBe(true); // not onto the fresh run
    expect(rummyOptions(s, 1).map((o) => o.meldId)).toContain(7); // the old set is still fine
    expect(s.turnTouched).toContain(newId);
    // once the turn is over, it is open
    applyAction(s, { type: 'discard', player: 0, cardId: c(2, D) });
    expect(s.turnTouched).toEqual([]);
  });

  it('explains why a deep pick is blocked when its bottom card could only swap for a wild', () => {
    const s = blank();
    s.wildRank = 2;
    // a run 3-4-5 of clubs where the 4 is a wild standing in for the 4♣
    s.melds = [{ id: 3, kind: 'run', home: 1, rank: 0, suit: C, start: 2, cards: [
      { id: c(3, C), owner: 1, wild: false }, { id: c(2, H), owner: 1, wild: true }, { id: c(5, C), owner: 1, wild: false },
    ] }];
    s.discard = [c(4, C), c(9, H), c(12, D)];
    s.hands[0] = [c(7, S), c(13, S)];
    s.turn = 0; s.turnPhase = 'start';
    const r = canTakeDiscard(s, 0, 0);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/could only swap for a wild/);
  });

  it('the exact card a wild stands in for is a Rummy: it swaps in and the caller takes the wild', () => {
    const s = blank();
    // run 3-4-5 of clubs, with a wild (7♥) standing in for the 4♣ — laid by player 1
    s.melds = [{ id: 1, kind: 'run', home: 1, rank: 0, suit: C, start: 2, cards: [
      { id: c(3, C), owner: 1, wild: false }, { id: c(WILD, H), owner: 1, wild: true }, { id: c(5, C), owner: 1, wild: false },
    ] }];
    s.discard = [c(4, C), c(13, D)];
    s.discardInfo = { [c(4, C)]: { by: 1, seq: 1 }, [c(13, D)]: { by: 1, seq: 2 } };
    s.discardCount = 2;
    s.rummyOpen = [c(4, C)];
    s.turn = 1; s.turnPhase = 'start';
    const opts = rummyOptions(s, 2).filter((o) => o.cardId === c(4, C));
    expect(opts.map((o) => o.optionKey)).toEqual(['swap:1']);
    expect(opts[0].label).toMatch(/swaps for the wild/);
    expect(applyAction(s, { type: 'rummy', player: 2, cardId: c(4, C), meldId: 1, optionKey: 'swap:1' }).ok).toBe(true);
    expect(s.melds[0].cards[1]).toMatchObject({ id: c(4, C), wild: false, owner: 1 }); // the wild's owner keeps the credit
    expect(s.hands[2]).toContain(c(WILD, H));
    expect(s.discard).not.toContain(c(4, C));
    expect(s.turn).toBe(1); // a Rummy never changes whose turn it is
  });

  it('once the turn ends, a discarded swap card becomes open (claimableCards sees it)', () => {
    const s = blank();
    s.melds = [{ id: 1, kind: 'run', home: 1, rank: 0, suit: C, start: 2, cards: [
      { id: c(3, C), owner: 1, wild: false }, { id: c(WILD, H), owner: 1, wild: true }, { id: c(5, C), owner: 1, wild: false },
    ] }];
    s.hands[0] = [c(4, C), c(9, D)];
    s.turn = 0; s.turnPhase = 'play';
    expect(applyAction(s, { type: 'discard', player: 0, cardId: c(4, C) }).ok).toBe(true);
    expect(rummyOptions(s, 2).some((o) => o.cardId === c(4, C) && o.optionKey.startsWith('swap:'))).toBe(true);
    expect(rummyOptions(s, 0)).toHaveLength(0); // the discarder is locked out
  });

  it('a floating player cannot Rummy-swap (they cannot take the wild into hand), and a wild that can never be replaced is not swappable', () => {
    const s = blank();
    s.melds = [{ id: 1, kind: 'run', home: 1, rank: 0, suit: C, start: 2, cards: [
      { id: c(3, C), owner: 1, wild: false }, { id: c(WILD, H), owner: 1, wild: true }, { id: c(5, C), owner: 1, wild: false },
    ] }];
    s.discard = [c(4, C), c(13, D)];
    s.discardInfo = { [c(4, C)]: { by: 1, seq: 1 }, [c(13, D)]: { by: 1, seq: 2 } };
    s.discardCount = 2;
    s.rummyOpen = [c(4, C)];
    s.turn = 1;
    s.floating[2] = true;
    expect(rummyOptions(s, 2).filter((o) => o.cardId === c(4, C))).toHaveLength(0);
  });

  it('a call moves the card to the meld, scores for the caller, and does not change whose turn it is', () => {
    const s = blank();
    s.melds = [run345()];
    s.discard = [c(13, C), c(6, S), c(9, D)]; // the 6 is buried in the fan
    s.rummyOpen = [c(6, S)];
    s.hands[0] = [c(2, D)]; s.hands[2] = [c(2, H)];
    const turn = s.turn;
    const hands = s.hands.map((h) => h.length);
    const r = applyAction(s, { type: 'rummy', player: 2, cardId: c(6, S), meldId: 1 });
    expect(r.ok).toBe(true);
    expect(s.turn).toBe(turn);
    expect(s.hands.map((h) => h.length)).toEqual(hands);
    expect(s.discard).toEqual([c(13, C), c(9, D)]);
    expect(s.melds[0].cards.map((x) => x.id)).toEqual([c(3, S), c(4, S), c(5, S), c(6, S)]);
    expect(s.melds[0].cards[3].owner).toBe(2);
    expect(scoreRound(s)[2].table).toBe(5);
    // first caller wins: the same card can't be called twice
    expect(applyAction(s, { type: 'rummy', player: 0, cardId: c(6, S), meldId: 1 }).ok).toBe(false);
  });

  it('only extends existing melds — a card that fits nothing cannot be called', () => {
    const s = blank();
    s.melds = [run345()];
    s.discard = [c(13, C)];
    s.draw = [c(2, C)];
    expect(rummyOptions(s, 1)).toHaveLength(0);
    expect(applyAction(s, { type: 'rummy', player: 1, cardId: c(13, C), meldId: 1 }).ok).toBe(false);
  });

  it('a wild in the fan can be called, and the caller picks which meld / end', () => {
    const s = blank();
    s.melds = [run345(), { id: 2, kind: 'set', home: 1, rank: 9, suit: -1, start: 0, cards: [c(9, S), c(9, H), c(9, D)].map((id) => ({ id, owner: 1, wild: false })) }];
    s.discard = [c(7, C)];
    s.rummyOpen = [c(7, C)];
    s.draw = [c(2, C)];
    const opts = rummyOptions(s, 2);
    expect(opts.length).toBe(3); // run front, run end, set
    const front = opts.find((o) => o.label.includes('front'))!;
    expect(applyAction(s, { type: 'rummy', player: 2, cardId: c(7, C), meldId: front.meldId, optionKey: front.optionKey }).ok).toBe(true);
    expect(s.melds[0].cards).toHaveLength(4);
    expect(s.melds[0].start).toBe(1);
    expect(s.melds[0].cards[0]).toMatchObject({ id: c(7, C), owner: 2, wild: true });
  });

  it('a Rummy made by laying down a meld only opens once that player has discarded', () => {
    const s = blank();
    s.discard = [c(6, S)];
    s.draw = [c(2, C), c(8, C)];
    s.hands[0] = [c(3, S), c(4, S), c(5, S), c(9, H)];
    expect(rummyOptions(s, 1)).toHaveLength(0);
    applyAction(s, { type: 'draw', player: 0 });
    applyAction(s, { type: 'meld', player: 0, cardIds: [c(3, S), c(4, S), c(5, S)] });
    // the 6♠ now fits, but player 0 is still mid-turn: nobody can call yet
    expect(rummyOptions(s, 1)).toHaveLength(0);
    expect(rummyOptions(s, 2)).toHaveLength(0);
    expect(applyAction(s, { type: 'rummy', player: 1, cardId: c(6, S), meldId: 1 }).ok).toBe(false);
    applyAction(s, { type: 'discard', player: 0, cardId: c(9, H) });
    // ...and once they've discarded it's open, to anyone, at any time
    expect(rummyOptions(s, 1).map((o) => o.cardId)).toEqual([c(6, S)]);
    expect(rummyOptions(s, 2).map((o) => o.cardId)).toEqual([c(6, S)]);
    // it stays open into the next player's turn
    applyAction(s, { type: 'draw', player: 1 });
    expect(rummyOptions(s, 2).map((o) => o.cardId)).toEqual([c(6, S)]);
    expect(applyAction(s, { type: 'rummy', player: 2, cardId: c(6, S), meldId: 1 }).ok).toBe(true);
  });

  it('a player who laid down a meld (even by floating, with no discard) cannot Rummy onto it until another player discards', () => {
    const s = blank();
    s.discard = [c(6, S)];
    s.draw = [c(2, C), c(8, C), c(9, C)];
    s.hands[0] = [c(3, S), c(4, S), c(5, S)];
    s.hands[1] = [c(9, H)];
    applyAction(s, { type: 'draw', player: 0 });
    s.hands[0] = [c(3, S), c(4, S), c(5, S)];
    applyAction(s, { type: 'meld', player: 0, cardIds: [c(3, S), c(4, S), c(5, S)] });
    expect(s.floating[0]).toBe(true);
    expect(rummyOptions(s, 0)).toHaveLength(0); // their own play: not yet
    expect(rummyOptions(s, 2).map((o) => o.cardId)).toEqual([c(6, S)]); // everyone else can
    applyAction(s, { type: 'draw', player: 1 });
    applyAction(s, { type: 'discard', player: 1, cardId: c(9, H) });
    expect(rummyOptions(s, 0).map((o) => o.cardId)).toContain(c(6, S)); // another player has discarded: now they can
  });

  it('floating (no discard) also ends the turn and opens Rummies', () => {
    const s = blank();
    s.discard = [c(6, S)];
    s.draw = [c(2, C), c(8, C)];
    s.hands[0] = [c(3, S), c(4, S), c(5, S)];
    applyAction(s, { type: 'draw', player: 0 });
    s.hands[0] = [c(3, S), c(4, S), c(5, S)];
    applyAction(s, { type: 'meld', player: 0, cardIds: [c(3, S), c(4, S), c(5, S)] });
    expect(s.floating[0]).toBe(true);
    expect(rummyOptions(s, 1).map((o) => o.cardId)).toEqual([c(6, S)]);
  });

  it('is not allowed once the round is over', () => {
    const s = blank();
    s.melds = [run345()];
    s.discard = [c(6, S)];
    s.phase = 'roundOver';
    expect(applyAction(s, { type: 'rummy', player: 1, cardId: c(6, S), meldId: 1 }).ok).toBe(false);
  });
});

describe('discarded wilds are always callable', () => {
  function discardWild(s: GameState, wild = c(WILD, H)) {
    s.hands[0] = [wild, c(9, S)];
    s.hands[1] = [c(2, C)];
    s.hands[2] = [c(3, C)];
    s.turn = 0; s.turnPhase = 'play';
    expect(applyAction(s, { type: 'discard', player: 0, cardId: wild }).ok).toBe(true);
  }
  it('with nothing on the table, the caller takes the wild into their hand', () => {
    const s = blank();
    discardWild(s);
    const opts = rummyOptions(s, 1);
    expect(opts).toHaveLength(1);
    expect(opts[0]).toMatchObject({ cardId: c(WILD, H), meldId: 0, optionKey: 'hand' });
    expect(applyAction(s, { type: 'rummy', player: 1, cardId: c(WILD, H), meldId: 0, optionKey: 'hand' }).ok).toBe(true);
    expect(s.hands[1]).toContain(c(WILD, H));
    expect(s.discard).not.toContain(c(WILD, H));
  });
  it('the discarder cannot call their own wild', () => {
    const s = blank();
    discardWild(s);
    expect(rummyOptions(s, 0)).toHaveLength(0);
  });
  it('if the only play is a full set of 4, the wild goes to the hand', () => {
    const s = blank();
    s.melds = [{ id: 1, kind: 'set', home: 1, rank: 9, suit: -1, start: 0, cards: [c(9, H), c(9, D), c(9, C), c(9, S, 1)].map((id) => ({ id, owner: 1, wild: false })) }];
    discardWild(s);
    const opts = rummyOptions(s, 1).filter((o) => o.cardId === c(WILD, H));
    expect(opts.map((o) => o.meldId)).toEqual([0]);
  });
  it('if a play will take it, it must be played there (no keep-in-hand option)', () => {
    const s = blank();
    s.melds = [{ id: 1, kind: 'set', home: 1, rank: 9, suit: -1, start: 0, cards: [c(9, H), c(9, D), c(9, C)].map((id) => ({ id, owner: 1, wild: false })) }];
    discardWild(s);
    const opts = rummyOptions(s, 1).filter((o) => o.cardId === c(WILD, H));
    expect(opts.length).toBeGreaterThan(0);
    expect(opts.every((o) => o.meldId === 1)).toBe(true);
    expect(applyAction(s, { type: 'rummy', player: 1, cardId: c(WILD, H), meldId: 0, optionKey: 'hand' }).ok).toBe(false);
  });
  it('a floating player cannot take a wild into their hand', () => {
    const s = blank();
    discardWild(s);
    s.floating[2] = true;
    s.hands[2] = [];
    expect(rummyOptions(s, 2)).toHaveLength(0);
  });
});

describe('last call on a final wild discard', () => {
  function setup() {
    const s = blank();
    s.hands[0] = [c(WILD, H)];
    s.hands[1] = [c(2, C), c(5, C)];
    s.hands[2] = [c(3, C), c(6, C)];
    s.turn = 0; s.turnPhase = 'play';
    return s;
  }
  it('discarding a wild as your last card pauses the round instead of ending it', () => {
    const s = setup();
    expect(applyAction(s, { type: 'discard', player: 0, cardId: c(WILD, H) }).ok).toBe(true);
    expect(s.phase).toBe('turn');
    expect(s.lastCall).toEqual({ player: 0, cardId: c(WILD, H) });
    // nothing but a Rummy is allowed while it's pending
    expect(applyAction(s, { type: 'draw', player: 1 }).ok).toBe(false);
    expect(rummyOptions(s, 0)).toHaveLength(0); // the discarder can't call it
    expect(rummyOptions(s, 1).length).toBeGreaterThan(0);
  });
  it('if nobody calls it, the discarder goes out when the window ends', () => {
    const s = setup();
    applyAction(s, { type: 'discard', player: 0, cardId: c(WILD, H) });
    expect(applyAction(s, { type: 'endLastCall' }).ok).toBe(true);
    expect(s.phase).toBe('roundOver');
    expect(s.winner).toBe(0);
    expect(s.lastCall).toBeNull();
  });
  it('if someone calls it, the discarder is floating and the game goes on', () => {
    const s = setup();
    applyAction(s, { type: 'discard', player: 0, cardId: c(WILD, H) });
    const o = rummyOptions(s, 1)[0];
    expect(applyAction(s, { type: 'rummy', player: 1, cardId: o.cardId, meldId: o.meldId, optionKey: o.optionKey }).ok).toBe(true);
    expect(s.phase).toBe('turn');
    expect(s.lastCall).toBeNull();
    expect(s.floating[0]).toBe(true);
    expect(s.hands[0]).toHaveLength(0);
    expect(s.turn).toBe(1); // play moves on; the floater waits for their next turn
    expect(applyAction(s, { type: 'endLastCall' }).ok).toBe(false);
  });
  it('a natural final discard still ends the round immediately', () => {
    const s = setup();
    s.hands[0] = [c(9, S)];
    applyAction(s, { type: 'discard', player: 0, cardId: c(9, S) });
    expect(s.phase).toBe('roundOver');
    expect(s.lastCall).toBeNull();
  });
});
