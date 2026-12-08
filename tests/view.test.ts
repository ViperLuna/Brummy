import { describe, expect, it } from 'vitest';
import { botNextAction, botRummyAction } from '../src/engine/bot';
import { applyAction, newGame } from '../src/engine/game';
import { defaultConfig } from '../src/engine/types';
import type { GameState } from '../src/engine/types';
import { ALIAS_BASE, makePerm, viewFor, visibleTo } from '../src/net/view';

function cardIdsIn(v: GameState): number[] {
  const out: number[] = [...v.draw, ...v.hands.flat(), ...v.dealOrder.map((d) => d.card)];
  if (v.mustPlay !== null) out.push(v.mustPlay);
  if (v.pickedTop !== null) out.push(v.pickedTop);
  if (v.last) out.push(...v.last.cardIds);
  return out;
}

function checkNoLeaks(s: GameState, perm: number[]) {
  const n = s.config.players.length;
  for (let seat = 0; seat < n; seat++) {
    const view = viewFor(s, seat, perm);
    const allowed = visibleTo(s, seat);
    for (const id of cardIdsIn(view.state)) {
      if (id < ALIAS_BASE) expect(allowed.has(id)).toBe(true); // any real id shown must be one this seat may know
    }
    // other players' hidden hand cards never appear as real ids
    view.state.hands.forEach((h, p) => {
      if (p === seat) expect(h).toEqual(s.hands[p]);
      else expect(h.length).toBe(s.hands[p].length);
    });
    expect(view.state.draw.length).toBe(s.draw.length);
    expect(view.state.rng).toBe(0);
    // every card has a unique stable key
    expect(Object.keys(view.keys).length).toBe(perm.length);
    expect(new Set(Object.values(view.keys)).size).toBe(perm.length);
  }
}

describe('private views', () => {
  it('only reveal cards the seat may know, through a whole bot game with Rummy calls', () => {
    for (const seed of [3, 11]) {
      const cfg = defaultConfig();
      cfg.goal = 0;
      cfg.players = [0, 1, 2].map((i) => ({ name: 'P' + i, kind: 'bot' as const, level: 'normal' as const, color: '#fff' }));
      const s = newGame(cfg, seed);
      const perm = makePerm(52 * s.decksUsed, () => 0.37);
      let steps = 0;
      checkNoLeaks(s, perm);
      while (s.phase === 'turn' && steps++ < 400) {
        applyAction(s, botNextAction(s)!);
        for (let p = 0; p < 3; p++) { const ra = botRummyAction(s, p); if (ra) applyAction(s, ra); }
        checkNoLeaks(s, perm);
      }
      checkNoLeaks(s, perm); // round over: hands become visible
    }
  });
  it('keeps a card on the same key when it moves between hidden and known', () => {
    const cfg = defaultConfig();
    cfg.players = [0, 1].map((i) => ({ name: 'P' + i, kind: 'bot' as const, level: 'easy' as const, color: '#fff' }));
    const s = newGame(cfg, 5);
    const perm = makePerm(52 * s.decksUsed);
    const top = s.draw[s.draw.length - 1];
    const before = viewFor(s, 0, perm);
    const keyBefore = before.keys[before.state.draw[before.state.draw.length - 1]];
    s.turn = 0; s.turnPhase = 'start';
    applyAction(s, { type: 'draw', player: 0 });
    const after = viewFor(s, 0, perm);
    expect(s.hands[0]).toContain(top);
    expect(after.keys[top]).toBe(keyBefore); // now known to seat 0, same element
    const other = viewFor(s, 1, perm);
    expect(other.keys[other.state.hands[0][other.state.hands[0].length - 1]]).toBe(keyBefore);
  });
});
