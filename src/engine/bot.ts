import { cardPoints, cardRank, cardSuit, cyc, isWildCard, nextRandom } from './cards';
import { applyAction, claimableCards, canTakeDiscard, rummyOptions, swapOptions } from './game';
import { canSwap, layoffOptions } from './melds';
import { enumeratePlays } from './plays';
import type { Action, GameState, Level } from './types';

interface Rng { rng: number }

function tableScore(s: GameState, p: number): number {
  const pts = s.config.points;
  let t = 0;
  for (const m of s.melds) for (const c of m.cards) if (c.owner === p) t += cardPoints(c.id, s.wildRank, pts);
  return t;
}
function handScore(s: GameState, p: number): number {
  return s.hands[p].reduce((a, id) => a + cardPoints(id, s.wildRank, s.config.points), 0);
}

/** How good is this state for player p (after their turn finished)? */
function evaluate(s: GameState, p: number): number {
  const base = tableScore(s, p) - handScore(s, p);
  if (s.phase === 'roundOver') return s.winner === p ? 1000 + base : base - 200;
  if (s.lastCall) return s.lastCall.player === p ? 800 + base : base;
  if (s.floating[p]) return base + 250;
  return base;
}

/** Cards worth keeping: pairs for sets, neighbours for runs. */
function synergy(s: GameState, p: number, id: number): number {
  const hand = s.hands[p];
  const r = cardRank(id);
  const su = cardSuit(id);
  let sc = 0;
  for (const o of hand) {
    if (o === id || isWildCard(o, s.wildRank)) continue;
    if (cardRank(o) === r && cardSuit(o) !== su) sc += 1;
    if (cardSuit(o) === su) {
      const d = Math.abs(cyc(cardRank(o) - 1) - cyc(r - 1));
      const dd = Math.min(d, 13 - d);
      if (dd === 1) sc += 1.2;
      else if (dd === 2) sc += 0.6;
    }
  }
  for (const m of s.melds) {
    if (m.kind === 'set' && m.rank === r && m.cards.length < s.config.maxSet) sc += 0.5;
  }
  return sc;
}

/**
 * Points an opponent would pick up by calling Rummy on this card once it lands in the
 * discard fan (0 if it can't be laid on any play right now).
 */
function rummyRisk(s: GameState, id: number): number {
  const fits = s.melds.some((m) => layoffOptions(m, [id], s.wildRank, s.config).length > 0 || m.cards.some((_, slot) => canSwap(m, slot, id, s.wildRank)));
  return fits ? cardPoints(id, s.wildRank, s.config.points) : 0;
}

/** How much a bot of this level cares about feeding opponents a Rummy. */
function rummyCare(level: Level, rng: Rng): number {
  if (level === 'hard') return 1;
  if (level === 'normal') return nextRandom(rng) < 0.7 ? 0.5 : 0; // usually notices, sometimes doesn't
  return 0; // easy bots hand out gifts
}

/** How closely a bot checks the fan before laying down or adding to a play (0 = didn't look this time). */
function fanCare(level: Level, rng: Rng): number {
  const look = level === 'hard' ? 0.9 : level === 'normal' ? 0.6 : 0.15;
  return nextRandom(rng) < look ? (level === 'hard' ? 1 : level === 'normal' ? 0.7 : 0.4) : 0;
}

function chooseDiscard(s: GameState, p: number, rng: Rng, noise: number, level: Level): number {
  const hand = s.hands[p];
  // Rules: the single card just taken from the discards can't go straight back (unless it's all we hold).
  const legal = hand.filter((id) => !(id === s.pickedTop && hand.length > 1));
  const pool = legal.filter((id) => !isWildCard(id, s.wildRank));
  let cands = pool.length ? pool : legal;
  if (level === 'hard') {
    // Hard bots never feed a Rummy while any safe card is available.
    const safe = cands.filter((id) => rummyRisk(s, id) === 0);
    if (safe.length) cands = safe;
  }
  const care = rummyCare(level, rng);
  let best = cands[0];
  let bestScore = -Infinity;
  for (const id of cands) {
    const wild = isWildCard(id, s.wildRank) ? 1000 : 0;
    const risk = care > 0 ? rummyRisk(s, id) : 0;
    const sc = cardPoints(id, s.wildRank, s.config.points) - synergy(s, p, id) * 7 + nextRandom(rng) * noise - wild
      - (risk > 0 ? care * (risk * 1.5 + 12) : 0);
    if (sc > bestScore) { bestScore = sc; best = id; }
  }
  return best;
}

/** Plays out the rest of the turn on a clone; returns the action list and its value. */
function simulate(s0: GameState, p: number, level: Level, rng: Rng, noise: number, care: number): { actions: Action[]; value: number } {
  const s = structuredClone(s0);
  const actions: Action[] = [];
  const cfg = s.config;
  const stopChance = level === 'easy' ? 0.35 : 0;
  const gifts0 = new Set(claimableCards(s));
  for (let guard = 0; guard < 30 && s.phase === 'turn' && s.turn === p && s.turnPhase === 'play'; guard++) {
    const hand = s.hands[p];
    let plays = enumeratePlays(s.melds, hand, s.wildRank, cfg, s.mustPlay ?? undefined);
    if (s.mustPlay !== null) plays = plays.filter((x) => x.cardIds.includes(s.mustPlay!));
    if (s.mustPlay === null && plays.length && nextRandom(rng) < stopChance) plays = [];
    if (!plays.length) {
      const a: Action = { type: 'discard', player: p, cardId: chooseDiscard(s, p, rng, noise, level) };
      actions.push(a);
      applyAction(s, a);
      break;
    }
    const toAction = (pl: (typeof plays)[number]): Action => pl.kind === 'meld'
      ? { type: 'meld', player: p, cardIds: pl.cardIds, optionKey: pl.optionKey }
      : { type: 'layoff', player: p, meldId: pl.meldId!, cardIds: pl.cardIds, optionKey: pl.optionKey };
    const scored = plays.map((pl) => {
      const left = hand.length - pl.cardIds.length;
      let sc = pl.points + pl.cardIds.length * 2 + nextRandom(rng) * noise;
      if (left === 1) sc += 600; // play, then discard the last card and win
      else if (left === 0) sc += 150; // float
      return { pl, sc, left };
    }).sort((x, y) => y.sc - x.sc);
    // Did this play hand the table a Rummy from the fan (a card that now fits, or the card a wild stands in for)?
    // Bots usually look; now and then they don't, like people.
    if (care > 0) {
      const before = new Set(claimableCards(s));
      for (const e of scored.slice(0, 6)) {
        if (e.left <= 1) continue; // going out or floating beats worrying about it
        const c = structuredClone(s);
        if (!applyAction(c, toAction(e.pl)).ok) continue;
        const gifts = claimableCards(c).filter((id) => !before.has(id));
        if (gifts.length) e.sc -= care * (gifts.reduce((m, id) => m + cardPoints(id, s.wildRank, s.config.points), 0) * 1.5 + 12);
      }
      scored.sort((x, y) => y.sc - x.sc);
      if (scored[0].sc < 0 && scored[0].left > 1) {
        // every play would feed the table: hold the cards for now and just discard
        const d: Action = { type: 'discard', player: p, cardId: chooseDiscard(s, p, rng, noise, level) };
        actions.push(d);
        applyAction(s, d);
        break;
      }
    }
    const best = scored[0].pl;
    const a = toAction(best);
    actions.push(a);
    if (!applyAction(s, a).ok) break;
    if (s.hands[p].length === 1 && s.mustPlay === null) {
      const d: Action = { type: 'discard', player: p, cardId: s.hands[p][0] };
      actions.push(d);
      applyAction(s, d);
      break;
    }
  }
  let value = evaluate(s, p);
  const lastA = actions[actions.length - 1];
  if (lastA?.type === 'discard' && s.phase === 'turn') {
    const dcare = rummyCare(level, rng);
    if (dcare > 0) value -= dcare * rummyRisk(s, lastA.cardId);
  }
  if (care > 0 && s.phase === 'turn') {
    // plays that leave a fan card newly callable (or the very card a wild stands in for) hand the table a Rummy
    const handed = claimableCards(s).filter((id) => !gifts0.has(id) && !(lastA?.type === 'discard' && lastA.cardId === id));
    if (handed.length) value -= care * (handed.reduce((m, id) => m + cardPoints(id, s.wildRank, s.config.points), 0) * 1.5 + 12);
  }
  return { actions, value };
}

function runs(level: Level): { n: number; noise: number } {
  if (level === 'easy') return { n: 1, noise: 25 };
  if (level === 'normal') return { n: 2, noise: 4 };
  return { n: 8, noise: 14 };
}

function bestPlan(s: GameState, p: number, level: Level, rng: Rng) {
  const { n, noise } = runs(level);
  const care = fanCare(level, rng); // did this bot look at the fan this turn? (one look per turn, shared by every what-if)
  let best = simulate(s, p, level, rng, level === 'hard' ? 0 : noise, care);
  for (let i = 1; i < n; i++) {
    const r = simulate(s, p, level, rng, noise, care);
    if (r.value > best.value) best = r;
  }
  return best;
}

/** The next single action the bot at s.turn wants to take. */
export function botNextAction(s: GameState): Action | null {
  if (s.phase !== 'turn') return null;
  if (s.lastCall) return { type: 'endLastCall' };
  const p = s.turn;
  const level = s.config.players[p].level;
  const rng: Rng = { rng: (s.rng ^ (s.round * 7919) ^ (s.log.length * 104729)) | 0 };

  if (s.turnPhase === 'start') {
    const swaps = swapOptions(s, p);
    if (swaps.length && !(level === 'easy' && nextRandom(rng) < 0.4)) {
      const w = swaps[0];
      return { type: 'swap', player: p, meldId: w.meldId, slot: w.slot, cardId: w.cardId };
    }
    // Compare drawing blind with each reasonable discard pickup.
    const asPlay = (x: GameState) => { const c = structuredClone(x); c.turnPhase = 'play'; return c; };
    const baseline = bestPlan(asPlay(s), p, level, rng).value - 6; // expected cost of an unknown card
    let bestIdx = -1;
    let bestVal = baseline;
    const len = s.discard.length;
    const lowest = Math.max(0, len - (level === 'easy' ? 1 : level === 'normal' ? 4 : 7));
    for (let i = len - 1; i >= lowest; i--) {
      if (!canTakeDiscard(s, p, i).ok) continue;
      const c = structuredClone(s);
      if (!applyAction(c, { type: 'take', player: p, index: i }).ok) continue;
      // Only take if the card we grab gets used right away (stops endless swap-trading).
      c.mustPlay = s.discard[i];
      const plan = bestPlan(c, p, level, rng);
      if (!plan.actions.length || plan.actions[0].type === 'discard') continue;
      const v = plan.value + (level === 'hard' ? 0 : -1);
      if (v > bestVal) { bestVal = v; bestIdx = i; }
    }
    if (level === 'easy' && nextRandom(rng) < 0.35) bestIdx = -1;
    if (bestIdx >= 0) return { type: 'take', player: p, index: bestIdx };
    if (s.draw.length === 0 && s.discard.length <= 1) return { type: 'take', player: p, index: s.discard.length - 1 };
    return { type: 'draw', player: p };
  }

  const plan = bestPlan(s, p, level, rng);
  return plan.actions[0] ?? { type: 'discard', player: p, cardId: s.hands[p][0] };
}

/** The Rummy call this bot would make right now, if any (timing is handled by the UI). */
export function botRummyAction(s: GameState, p: number): Action | null {
  const opts = rummyOptions(s, p);
  if (!opts.length) return null;
  const hard = s.config.players[p].level === 'hard';
  let best = opts[0];
  let bestPts = -Infinity;
  for (const o of opts) {
    let pts = cardPoints(o.cardId, s.wildRank, s.config.points);
    if (hard) {
      // Prefer the spot that leaves the best follow-up play for the cards still in hand.
      const c = structuredClone(s);
      if (applyAction(c, { type: 'rummy', player: p, cardId: o.cardId, meldId: o.meldId, optionKey: o.optionKey }).ok) {
        const plays = enumeratePlays(c.melds, c.hands[p], c.wildRank, c.config);
        pts += 0.5 * plays.reduce((m, x) => Math.max(m, x.points), 0);
      }
    }
    if (pts > bestPts) { bestPts = pts; best = o; }
  }
  return { type: 'rummy', player: p, cardId: best.cardId, meldId: best.meldId, optionKey: best.optionKey };
}
