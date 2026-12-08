import { cardPoints, cardRank, cardSuit, cyc, isWildCard } from './cards';
import { layoffOptions, newMeldOptions } from './melds';
import type { Config, Meld } from './types';

export interface PlayCandidate {
  kind: 'meld' | 'layoff';
  meldId?: number;
  cardIds: number[];
  optionKey: string;
  points: number;
}

/**
 * Enumerates sensible plays for a hand (used by bots, and to decide whether a
 * discard pickup is legal). `prefer` biases which physical copy is used so the
 * caller can ask "is there a play that includes this exact card?".
 */
export function enumeratePlays(melds: Meld[], hand: number[], wildRank: number, cfg: Config, prefer?: number): PlayCandidate[] {
  const out: PlayCandidate[] = [];
  const pts = (ids: number[]) => ids.reduce((a, i) => a + cardPoints(i, wildRank, cfg.points), 0);

  const order = (ids: number[]) => (prefer === undefined ? ids : [...ids].sort((a, b) => (b === prefer ? 1 : 0) - (a === prefer ? 1 : 0)));
  const wilds = order(hand.filter((i) => isWildCard(i, wildRank)));
  const W = wilds.length;
  // nat[suit][pos] -> ids
  const nat: number[][][] = [0, 1, 2, 3].map(() => Array.from({ length: 13 }, () => [] as number[]));
  for (const id of order(hand)) if (!isWildCard(id, wildRank)) nat[cardSuit(id)][cardRank(id) - 1].push(id);

  // ---- new sets ----
  for (let r = 1; r <= 13; r++) {
    if (r === wildRank) continue;
    const ns: number[] = [];
    for (let s = 0; s < 4; s++) if (nat[s][r - 1].length) ns.push(nat[s][r - 1][0]);
    for (let mask = 1; mask < 1 << ns.length; mask++) {
      const sub = ns.filter((_, i) => mask & (1 << i));
      const needW = Math.max(0, cfg.minMeld - sub.length);
      for (let w = needW; w <= Math.min(W, cfg.maxSet - sub.length, needW + 1); w++) {
        const ids = [...sub, ...wilds.slice(0, w)];
        if (ids.length < cfg.minMeld || ids.length > cfg.maxSet) continue;
        const opts = newMeldOptions(ids, wildRank, cfg);
        const o = opts.find((x) => x.kind === 'set');
        if (o) out.push({ kind: 'meld', cardIds: ids, optionKey: o.key, points: pts(ids) });
      }
    }
  }
  for (let n = cfg.minMeld; n <= Math.min(cfg.maxSet, W); n++) {
    const ids = wilds.slice(0, n);
    const o = newMeldOptions(ids, wildRank, cfg).find((x) => x.kind === 'set');
    if (o) out.push({ kind: 'meld', cardIds: ids, optionKey: o.key, points: pts(ids) });
  }

  // ---- new runs ----
  for (let s = 0; s < 4; s++) {
    for (let len = cfg.minMeld; len <= 13; len++) {
      for (let start = 0; start < 13; start++) {
        if (len === 13 && start > 0) break;
        const ids: number[] = [];
        let covered = 0;
        for (let o = 0; o < len; o++) {
          const list = nat[s][cyc(start + o)];
          if (list.length) { ids.push(list[0]); covered++; }
        }
        if (covered < cfg.minRunNaturals) continue;
        const needW = len - covered;
        if (needW > W) continue;
        const all = [...ids, ...wilds.slice(0, needW)];
        const key = `run:${s}:${start}:${len}`;
        const o = newMeldOptions(all, wildRank, cfg).find((x) => x.key === key);
        if (o) out.push({ kind: 'meld', cardIds: all, optionKey: key, points: pts(all) });
      }
    }
  }

  // ---- layoffs ----
  for (const m of melds) {
    if (m.kind === 'set') {
      const room = cfg.maxSet - m.cards.length;
      if (room <= 0) continue;
      const used = new Set(m.cards.filter((c) => !c.wild).map((c) => cardSuit(c.id)));
      const ns: number[] = [];
      if (m.rank !== wildRank) for (let s = 0; s < 4; s++) if (!used.has(s) && nat[s][m.rank - 1].length) ns.push(nat[s][m.rank - 1][0]);
      for (let mask = 0; mask < 1 << ns.length; mask++) {
        const sub = ns.filter((_, i) => mask & (1 << i));
        if (sub.length > room) continue;
        for (let w = 0; w <= Math.min(W, room - sub.length, 1); w++) {
          const ids = [...sub, ...wilds.slice(0, w)];
          if (!ids.length) continue;
          const o = layoffOptions(m, ids, wildRank, cfg)[0];
          if (o) out.push({ kind: 'layoff', meldId: m.id, cardIds: ids, optionKey: o.key, points: pts(ids) });
        }
      }
    } else {
      const len = m.cards.length;
      const maxK = Math.min(13 - len, 6);
      for (let f = 0; f <= maxK; f++) {
        for (let b = 0; f + b <= maxK; b++) {
          if (f + b === 0) continue;
          const positions: number[] = [];
          for (let i = f; i >= 1; i--) positions.push(cyc(m.start - i));
          for (let i = 1; i <= b; i++) positions.push(cyc(m.start + len - 1 + i));
          const ids: number[] = [];
          let wUsed = 0;
          let ok = true;
          for (const p of positions) {
            const list = nat[m.suit][p];
            if (list.length) ids.push(list[0]);
            else if (wUsed < W) ids.push(wilds[wUsed++]);
            else { ok = false; break; }
          }
          if (!ok) continue;
          const key = `lay:${f}:${b}`;
          const o = layoffOptions(m, ids, wildRank, cfg).find((x) => x.key === key);
          if (o) out.push({ kind: 'layoff', meldId: m.id, cardIds: ids, optionKey: key, points: pts(ids) });
        }
      }
    }
  }
  return out;
}

/** Is there any play that uses `cardId` (given everything in `hand`)? */
export function existsPlayWith(melds: Meld[], hand: number[], cardId: number, wildRank: number, cfg: Config): boolean {
  return enumeratePlays(melds, hand, wildRank, cfg, cardId).some((p) => p.cardIds.includes(cardId));
}

// re-exported for tests
export { cardRank };
