import type { GameState } from '../engine/types';

/**
 * Per-seat private views for online play.
 *
 * The host holds the real game. Each guest only gets the table plus their own hand:
 * every card they are not allowed to see (other hands, the draw pile) is replaced by an
 * opaque alias id >= ALIAS_BASE. The alias of a card never changes during a round, so the
 * guest's renderer can keep animating the "same" physical card as it flips between hidden
 * and known (`keys` maps whatever id the guest currently sees to that stable alias).
 */
export const ALIAS_BASE = 1000;

export interface PlayerView {
  seat: number;
  state: GameState;
  /** current id (real or alias) -> stable per-card key (the card's alias) */
  keys: Record<number, number>;
  keyBase: number;
  keyCount: number;
}

/** A secret random permutation for a round: card id -> alias offset. Host only. */
export function makePerm(count: number, rand: () => number = Math.random): number[] {
  const perm = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  return perm;
}

/** Cards this seat is allowed to know the identity of. */
export function visibleTo(s: GameState, seat: number): Set<number> {
  const vis = new Set<number>(s.hands[seat] ?? []);
  for (const c of s.discard) vis.add(c);
  for (const m of s.melds) for (const mc of m.cards) vis.add(mc.id);
  // first cards are dealt face-up; the dealer's last card is flipped to reveal the wild
  for (const c of s.firstCards) if (c !== undefined && c !== null) vis.add(c);
  const rev = s.dealOrder[s.dealOrder.length - 1];
  if (rev) vis.add(rev.card);
  if (s.phase === 'roundOver') for (const h of s.hands) for (const c of h) vis.add(c);
  return vis;
}

export function viewFor(s: GameState, seat: number, perm: number[]): PlayerView {
  const vis = visibleTo(s, seat);
  const alias = (c: number) => ALIAS_BASE + perm[c];
  const id = (c: number) => (vis.has(c) ? c : alias(c));
  const v = structuredClone(s) as GameState;
  v.rng = 0;
  v.draw = s.draw.map(id);
  v.hands = s.hands.map((h, p) => (p === seat ? h.slice() : h.map(id)));
  v.dealOrder = s.dealOrder.map((d) => ({ ...d, card: id(d.card) }));
  v.mustPlay = s.mustPlay === null ? null : id(s.mustPlay);
  v.pickedTop = s.pickedTop === null ? null : id(s.pickedTop);
  if (v.last) v.last = { ...v.last, cardIds: v.last.cardIds.map(id) };
  const keys: Record<number, number> = {};
  for (let c = 0; c < perm.length; c++) keys[id(c)] = alias(c);
  return { seat, state: v, keys, keyBase: ALIAS_BASE, keyCount: perm.length };
}
