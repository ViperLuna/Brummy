import { cardRank, cardSuit, cyc, isWildCard, rankLabel } from './cards';
import type { Config, Meld } from './types';

export interface NewOption {
  key: string;
  kind: 'set' | 'run';
  rank: number;
  suit: number;
  start: number;
  /** card ids in table order */
  order: number[];
  label: string;
}

export interface LayoffOption {
  key: string;
  /** cards placed before the current start (run only), in table order */
  front: number[];
  /** cards placed after the current end (run) or appended (set) */
  back: number[];
  label: string;
}

/** Rank shown at a run slot. */
export const runSlotRank = (m: Meld, slot: number): number => cyc(m.start + slot) + 1;

/** All the ways `ids` can be laid down as a brand-new set or run. */
export function newMeldOptions(ids: number[], wildRank: number, cfg: Config): NewOption[] {
  const n = ids.length;
  const out: NewOption[] = [];
  if (n < cfg.minMeld || new Set(ids).size !== n) return out;
  const nat = ids.filter((i) => !isWildCard(i, wildRank));
  const wl = ids.filter((i) => isWildCard(i, wildRank));

  // ---- set: same rank, different suits (or nothing but wilds) ----
  if (n <= cfg.maxSet) {
    if (nat.length === 0) {
      out.push({ key: `set:${wildRank}`, kind: 'set', rank: wildRank, suit: -1, start: 0, order: [...ids], label: `Set of ${rankLabel(wildRank)}s (all wild)` });
    } else {
      const r = cardRank(nat[0]);
      const suits = new Set(nat.map(cardSuit));
      if (nat.every((i) => cardRank(i) === r) && suits.size === nat.length) {
        out.push({ key: `set:${r}`, kind: 'set', rank: r, suit: -1, start: 0, order: [...ids], label: `Set of ${rankLabel(r)}s` });
      }
    }
  }

  // ---- run: same suit, consecutive ranks (wraps K-A-2), at least N real cards ----
  if (n <= 13 && nat.length >= cfg.minRunNaturals) {
    const s = cardSuit(nat[0]);
    if (nat.every((i) => cardSuit(i) === s)) {
      const pos = nat.map((i) => cardRank(i) - 1);
      if (new Set(pos).size === pos.length) {
        for (let start = 0; start < 13; start++) {
          if (n === 13 && start > 0) break;
          const slots: number[] = new Array(n).fill(-1);
          let ok = true;
          for (let k = 0; k < nat.length; k++) {
            const off = cyc(pos[k] - start);
            if (off >= n) { ok = false; break; }
            slots[off] = nat[k];
          }
          if (!ok) continue;
          let w = 0;
          for (let i = 0; i < n; i++) if (slots[i] === -1) slots[i] = wl[w++];
          out.push({
            key: `run:${s}:${start}:${n}`,
            kind: 'run',
            rank: 0,
            suit: s,
            start,
            order: slots,
            label: `Run ${rankLabel(start + 1)}–${rankLabel(cyc(start + n - 1) + 1)}`,
          });
        }
      }
    }
  }
  return out;
}

/** All the ways `ids` can be added onto an existing set or run. */
export function layoffOptions(meld: Meld, ids: number[], wildRank: number, cfg: Config): LayoffOption[] {
  const k = ids.length;
  if (k === 0 || new Set(ids).size !== k) return [];
  const nat = ids.filter((i) => !isWildCard(i, wildRank));

  if (meld.kind === 'set') {
    if (meld.cards.length + k > cfg.maxSet) return [];
    if (meld.rank === wildRank) {
      if (nat.length > 0) return [];
    } else {
      const used = new Set(meld.cards.filter((c) => !c.wild).map((c) => cardSuit(c.id)));
      const mine = new Set<number>();
      for (const i of nat) {
        if (cardRank(i) !== meld.rank) return [];
        const s = cardSuit(i);
        if (used.has(s) || mine.has(s)) return [];
        mine.add(s);
      }
    }
    return [{ key: 'set', front: [], back: [...ids], label: `Add to the set of ${rankLabel(meld.rank)}s` }];
  }

  // run
  const len = meld.cards.length;
  if (len + k > 13) return [];
  if (!nat.every((i) => cardSuit(i) === meld.suit)) return [];
  const wl = ids.filter((i) => isWildCard(i, wildRank));
  const out: LayoffOption[] = [];
  for (let f = 0; f <= k; f++) {
    const b = k - f;
    const positions: number[] = [];
    for (let i = f; i >= 1; i--) positions.push(cyc(meld.start - i));
    for (let i = 1; i <= b; i++) positions.push(cyc(meld.start + len - 1 + i));
    const placed: number[] = new Array(k).fill(-1);
    const used = new Set<number>();
    let ok = true;
    for (const id of nat) {
      const idx = positions.findIndex((p, j) => p === cardRank(id) - 1 && !used.has(j));
      if (idx === -1) { ok = false; break; }
      used.add(idx);
      placed[idx] = id;
    }
    if (!ok) continue;
    let w = 0;
    for (let j = 0; j < k; j++) if (placed[j] === -1) placed[j] = wl[w++];
    const frontLabel = f > 0 ? `front (${rankLabel(positions[0] + 1)})` : '';
    const backLabel = b > 0 ? `end (${rankLabel(positions[positions.length - 1] + 1)})` : '';
    out.push({
      key: `lay:${f}:${b}`,
      front: placed.slice(0, f),
      back: placed.slice(f),
      label: `Add to ${[frontLabel, backLabel].filter(Boolean).join(' and ')}`,
    });
  }
  return out;
}

/** Can the real card `naturalId` replace the wild sitting in `slot`? */
export function canSwap(meld: Meld, slot: number, naturalId: number, wildRank: number): boolean {
  const mc = meld.cards[slot];
  if (!mc || !mc.wild) return false;
  if (isWildCard(naturalId, wildRank)) return false;
  if (meld.kind === 'run') {
    const rank = runSlotRank(meld, slot);
    return rank !== wildRank && cardRank(naturalId) === rank && cardSuit(naturalId) === meld.suit;
  }
  if (meld.rank === wildRank) return false;
  if (cardRank(naturalId) !== meld.rank) return false;
  const used = new Set(meld.cards.filter((c) => !c.wild).map((c) => cardSuit(c.id)));
  return !used.has(cardSuit(naturalId));
}

/** A wild is "locked" when no real card could ever replace it. */
export function isLockedWild(meld: Meld, slot: number, wildRank: number): boolean {
  if (!meld.cards[slot]?.wild) return false;
  return meld.kind === 'run' ? runSlotRank(meld, slot) === wildRank : meld.rank === wildRank;
}

export function findSwaps(melds: Meld[], hand: number[], wildRank: number) {
  const out: { meldId: number; slot: number; cardId: number }[] = [];
  for (const m of melds) {
    m.cards.forEach((mc, slot) => {
      if (!mc.wild) return;
      const cardId = hand.find((h) => canSwap(m, slot, h, wildRank));
      if (cardId !== undefined) out.push({ meldId: m.id, slot, cardId });
    });
  }
  return out;
}
