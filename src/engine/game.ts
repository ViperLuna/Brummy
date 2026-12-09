import { SUITS, cardName, cardPoints, cardRank, makeDeck, nextRandom, rankLabel, shuffle, isWildCard } from './cards';
import { canSwap, findSwaps, layoffOptions, newMeldOptions } from './melds';
import { existsPlayWith } from './plays';
import type { Action, Config, GameState, Meld, Result, RoundRow } from './types';

const err = (error: string): Result => ({ ok: false, error });
const OK: Result = { ok: true };

export function newGame(config: Config, seed: number = Date.now()): GameState {
  const s: GameState = {
    version: 1,
    config: structuredClone(config),
    rng: seed | 0,
    round: 0,
    dealer: 0,
    totals: config.players.map(() => 0),
    phase: 'roundOver',
    wildRank: 0,
    decksUsed: 1,
    draw: [],
    discard: [],
    hands: config.players.map(() => []),
    melds: [],
    nextMeldId: 1,
    firstCards: [],
    dealOrder: [],
    turn: 0,
    turnPhase: 'start',
    takenCount: 0,
    mustPlay: null,
    pickedTop: null,
    floating: config.players.map(() => false),
    lastCall: null,
    winner: null,
    turnTableStart: 0,
    outCold: false,
    roundRows: [],
    gameWinner: null,
    last: null,
    log: [],
    discardInfo: {},
    discardCount: 0,
    rummyOpen: [],
    turnTouched: [],
    makerLock: null,
  };
  s.dealer = Math.floor(nextRandom(s) * config.players.length);
  startRound(s, true);
  return s;
}

/** Deal a new round. The first round keeps the randomly-chosen dealer; later rounds rotate. */
export function startRound(s: GameState, first = false): void {
  const n = s.config.players.length;
  if (!first) s.dealer = (s.dealer + 1) % n;
  s.round += 1;
  const needed = n * 11 + 2;
  s.decksUsed = Math.max(s.config.decks || 1, Math.ceil(needed / 52));
  s.draw = shuffle(makeDeck(s.decksUsed), s);
  s.discard = [];
  s.hands = s.config.players.map(() => []);
  s.melds = [];
  s.turnTouched = [];
  s.makerLock = null;
  s.turnTableStart = 0;
  s.outCold = false;
  s.nextMeldId = 1;
  s.firstCards = [];
  s.dealOrder = [];
  s.floating = s.config.players.map(() => false);
  s.lastCall = null;
  s.winner = null;
  s.roundRows = [];
  s.last = null;
  s.mustPlay = null;
  s.pickedTop = null;
  s.takenCount = 0;
  s.turnPhase = 'start';

  // Dealer is dealt to last. Each player's first card is face-up and decides how many extra they get.
  let lastCard = -1;
  for (let k = 1; k <= n; k++) {
    const p = (s.dealer + k) % n;
    const first = s.draw.pop()!;
    s.hands[p].push(first);
    s.firstCards[p] = first;
    s.dealOrder.push({ card: first, to: p, faceUp: true });
    const extra = s.config.handExtra[cardRank(first)] ?? 10;
    for (let e = 0; e < extra; e++) {
      const c = s.draw.pop()!;
      s.hands[p].push(c);
      s.dealOrder.push({ card: c, to: p, faceUp: false });
      lastCard = c;
    }
    if (extra === 0) lastCard = first;
  }
  // The dealer's final card is turned face-up: its rank is wild for the round.
  const rev = s.dealOrder[s.dealOrder.length - 1];
  rev.faceUp = true;
  s.wildRank = cardRank(lastCard);
  s.discard.push(s.draw.pop()!);
  s.turn = (s.dealer + 1) % n;
  s.phase = 'turn';
  s.log = [`Round ${s.round}: ${s.config.players[s.dealer].name} dealt. ${rankLabel(s.wildRank)}s are wild.`];
}

const nm = (s: GameState, p: number) => s.config.players[p].name;
/** The default human name is "You", which needs second-person grammar. */
export const isYou = (s: GameState, p: number) => s.config.players[p].kind === 'human' && s.config.players[p].name === 'You';
export const poss = (s: GameState, p: number) => (isYou(s, p) ? 'Your' : nm(s, p) + "'s");

function reshuffleIfNeeded(s: GameState): void {
  if (s.draw.length > 0 || s.discard.length <= 1) return;
  const top = s.discard.pop()!;
  s.draw = shuffle(s.discard, s);
  s.discard = [top];
  s.log.push('The draw pile ran out — discards reshuffled.');
}

function tableCount(s: GameState, p: number): number {
  let n = 0;
  for (const m of s.melds) for (const c of m.cards) if (c.owner === p) n++;
  return n;
}

function nextTurn(s: GameState): void {
  // A Rummy only opens once the player who made it possible has finished their turn.
  s.rummyOpen = claimableCards(s);
  // whoever just played can't call Rummy onto their own plays until another player has discarded
  s.makerLock = { player: s.turn, melds: [...(s.turnTouched ?? [])], seq: s.discardCount };
  s.turnTouched = [];
  s.turn = (s.turn + 1) % s.config.players.length;
  s.turnTableStart = tableCount(s, s.turn);
  s.turnPhase = 'start';
  s.takenCount = 0;
  s.mustPlay = null;
  s.pickedTop = null;
}

function afterPlay(s: GameState, p: number): void {
  if (s.hands[p].length === 0) {
    s.floating[p] = true;
    s.last = { type: 'float', player: p, cardIds: [] };
    s.log.push(`${nm(s, p)} ${isYou(s, p) ? 'are' : 'is'} floating! (played ${isYou(s, p) ? 'your' : 'their'} last card)`);
    nextTurn(s);
  }
}

export function scoreRound(s: GameState): RoundRow[] {
  const pts = s.config.points;
  return s.config.players.map((_, p) => {
    let table = 0;
    for (const m of s.melds) for (const c of m.cards) if (c.owner === p) table += cardPoints(c.id, s.wildRank, pts);
    const hand = s.hands[p].reduce((a, id) => a + cardPoints(id, s.wildRank, pts), 0);
    return { player: p, table, hand, delta: table - hand, total: s.totals[p] + table - hand };
  });
}

function endRound(s: GameState, winner: number): void {
  s.winner = winner;
  // "out cold": nothing of theirs on the table when the turn began, yet they went out this turn
  s.outCold = winner === s.turn && s.turnTableStart === 0 && tableCount(s, winner) > 0;
  s.roundRows = scoreRound(s);
  s.roundRows.forEach((r) => (s.totals[r.player] = r.total));
  s.phase = 'roundOver';
  const goal = s.config.goal;
  s.gameWinner = null;
  if (goal > 0) {
    const max = Math.max(...s.totals);
    if (max >= goal) s.gameWinner = s.totals.indexOf(max);
  }
  s.log.push(`${nm(s, winner)} went out!`);
}

export function canTakeDiscard(s: GameState, player: number, index: number): Result {
  if (index < 0 || index >= s.discard.length) return err('No such card.');
  const k = s.discard.length - index;
  if (k === 1) return OK;
  const taken = s.discard.slice(index);
  const hand = [...s.hands[player], ...taken];
  if (!existsPlayWith(s.melds, hand, taken[0], s.wildRank, s.config)) {
    const swapOnly = s.melds.some((m) => m.cards.some((mc, slot) => mc.wild && canSwap(m, slot, taken[0], s.wildRank)));
    return err(swapOnly
      ? `You can't take that many — ${cardName(taken[0])} (the bottom card) could only swap for a wild, and swaps have to happen before you draw.`
      : `You can't take that many — ${cardName(taken[0])} (the bottom card) has no play.`);
  }
  return OK;
}

export function swapOptions(s: GameState, player: number) {
  return findSwaps(s.melds, s.hands[player], s.wildRank);
}

export function applyAction(s: GameState, a: Action): Result {
  if (s.phase !== 'turn') return err('The round is over.');
  if (a.type === 'endLastCall') {
    if (!s.lastCall) return err('There is no last call.');
    const w = s.lastCall.player;
    s.lastCall = null;
    endRound(s, w);
    return OK;
  }
  if (a.type === 'rummy') return callRummy(s, a);
  if (s.lastCall) return err('Last call — waiting to see if anyone calls Rummy on that wild.');
  if (a.player !== s.turn) return err("It's not your turn.");
  const p = a.player;
  const cfg = s.config;
  const hand = s.hands[p];

  switch (a.type) {
    case 'swap': {
      if (s.turnPhase !== 'start') return err('Swap before you draw.');
      const m = s.melds.find((x) => x.id === a.meldId);
      if (!m) return err('No such play.');
      if (!hand.includes(a.cardId)) return err("You don't hold that card.");
      if (!canSwap(m, a.slot, a.cardId, s.wildRank)) return err("That card can't replace that wild.");
      const old = m.cards[a.slot];
      m.cards[a.slot] = { id: a.cardId, owner: old.owner, wild: false };
      hand.splice(hand.indexOf(a.cardId), 1);
      hand.push(old.id);
      (s.turnTouched ??= []).push(m.id);
      s.last = { type: 'swap', player: p, cardIds: [a.cardId, old.id], meldId: m.id };
      s.log.push(`${nm(s, p)} swapped ${cardName(a.cardId)} for a wild.`);
      return OK;
    }
    case 'draw': {
      if (s.turnPhase !== 'start') return err('You already drew.');
      reshuffleIfNeeded(s);
      if (s.draw.length === 0) return err('The draw pile is empty — take from the discards.');
      const c = s.draw.pop()!;
      hand.push(c);
      s.turnPhase = 'play';
      s.takenCount = 0;
      s.mustPlay = null;
      s.pickedTop = null;
      s.last = { type: 'draw', player: p, cardIds: [c] };
      s.log.push(`${nm(s, p)} drew a card.`);
      return OK;
    }
    case 'take': {
      if (s.turnPhase !== 'start') return err('You already drew.');
      const chk = canTakeDiscard(s, p, a.index);
      if (!chk.ok) return chk;
      const taken = s.discard.splice(a.index);
      hand.push(...taken);
      s.turnPhase = 'play';
      s.takenCount = taken.length;
      s.mustPlay = taken.length > 1 ? taken[0] : null;
      s.pickedTop = taken.length === 1 ? taken[0] : null;
      s.last = { type: 'take', player: p, cardIds: taken };
      s.log.push(`${nm(s, p)} took ${taken.length} from the discards.`);
      return OK;
    }
    case 'meld':
    case 'layoff': {
      if (s.turnPhase !== 'play') return err('Draw first.');
      const ids = a.cardIds;
      if (!ids.length || new Set(ids).size !== ids.length || !ids.every((i) => hand.includes(i))) return err('Those cards are not in your hand.');
      if (s.mustPlay !== null && !ids.includes(s.mustPlay)) {
        return err(`Your first play must use ${cardName(s.mustPlay)} (the bottom card you picked up).`);
      }
      const used = (): void => {
        for (const i of ids) hand.splice(hand.indexOf(i), 1);
        if (s.mustPlay !== null && ids.includes(s.mustPlay)) s.mustPlay = null;
      };
      if (a.type === 'meld') {
        const opts = newMeldOptions(ids, s.wildRank, cfg);
        if (!opts.length) return err(explainBadMeld(ids, s));
        const o = a.optionKey ? opts.find((x) => x.key === a.optionKey) : opts.length === 1 ? opts[0] : undefined;
        if (!o) return err('Which way should that go? Pick an option.');
        const meld: Meld = {
          id: s.nextMeldId++,
          kind: o.kind,
          home: p,
          rank: o.rank,
          suit: o.suit,
          start: o.start,
          cards: o.order.map((id) => ({ id, owner: p, wild: isWildCard(id, s.wildRank) })),
        };
        s.melds.push(meld);
        (s.turnTouched ??= []).push(meld.id);
        used();
        s.last = { type: 'meld', player: p, cardIds: ids, meldId: meld.id };
        s.log.push(`${nm(s, p)} laid down a ${o.kind}.`);
      } else {
        const m = s.melds.find((x) => x.id === a.meldId);
        if (!m) return err('No such play.');
        const opts = layoffOptions(m, ids, s.wildRank, cfg);
        if (!opts.length) {
          // the exact card a wild is standing in for can only be swapped in before you draw
          if (ids.length === 1 && m.cards.some((_, slot) => canSwap(m, slot, ids[0], s.wildRank))) {
            return err(`The ${cardName(ids[0])} is the card a wild there is standing in for. You can only swap it in before you draw.`);
          }
          return err("Those cards don't fit there.");
        }
        const o = a.optionKey ? opts.find((x) => x.key === a.optionKey) : opts.length === 1 ? opts[0] : undefined;
        if (!o) return err('Front or back? Pick an option.');
        const mk = (id: number) => ({ id, owner: p, wild: isWildCard(id, s.wildRank) });
        if (m.kind === 'run') {
          m.cards = [...o.front.map(mk), ...m.cards, ...o.back.map(mk)];
          m.start = (((m.start - o.front.length) % 13) + 13) % 13;
        } else {
          m.cards.push(...o.back.map(mk));
        }
        used();
        (s.turnTouched ??= []).push(m.id);
        s.last = { type: 'layoff', player: p, cardIds: ids, meldId: m.id };
        s.log.push(`${nm(s, p)} played onto ${m.home === p ? (isYou(s, p) ? 'your own' : 'their own') : isYou(s, m.home) ? 'your' : nm(s, m.home) + "'s"} ${m.kind}.`);
      }
      afterPlay(s, p);
      return OK;
    }
    case 'discard': {
      if (s.turnPhase !== 'play') return err('Draw first.');
      if (s.mustPlay !== null) return err(`You must play ${cardName(s.mustPlay)} before you can discard.`);
      if (!hand.includes(a.cardId)) return err("You don't hold that card.");
      // Taking the top discard is not a free pass: you can't throw that same card straight back
      // (unless it's literally all you have, e.g. a floating player).
      if (s.pickedTop === a.cardId && hand.length > 1) {
        return err(`You can't discard the ${cardName(a.cardId)} you just took on its own from the discards. Play it or keep it, and discard something else.`);
      }
      hand.splice(hand.indexOf(a.cardId), 1);
      s.discard.push(a.cardId);
      s.discardInfo[a.cardId] = { by: p, seq: ++s.discardCount };
      s.last = { type: 'discard', player: p, cardIds: [a.cardId] };
      s.log.push(`${nm(s, p)} discarded ${cardName(a.cardId)}.`);
      if (hand.length === 0) {
        // A wild is always callable, even as the final discard: give the table a moment to call it.
        if (isWildCard(a.cardId, s.wildRank)) {
          s.rummyOpen = claimableCards(s);
          s.turnTouched = [];
          if (s.config.players.some((_, q) => q !== p && rummyOptions(s, q).length > 0)) {
            s.lastCall = { player: p, cardId: a.cardId };
            s.log.push(`Last call! ${nm(s, p)} discarded a wild as ${isYou(s, p) ? 'your' : 'their'} last card — anyone can call Rummy on it.`);
            return OK;
          }
        }
        endRound(s, p);
      } else nextTurn(s);
      return OK;
    }
  }
}

export interface RummyOption { cardId: number; meldId: number; optionKey: string; label: string }

function meldTitle(m: Meld): string {
  if (m.kind === 'set') return `the set of ${rankLabel(m.rank)}s`;
  const end = (((m.start + m.cards.length - 1) % 13) + 13) % 13;
  return `the ${SUITS[m.suit]} run ${rankLabel(m.start + 1)}–${rankLabel(end + 1)}`;
}

/**
 * Rummy calls: any card in the discard fan that can be played onto an existing meld may be claimed by
 * anyone except the player who discarded it, until somebody else has discarded after them.
 */
/** Fan cards that could be played onto at least one meld on the table right now. */
export function claimableCards(s: GameState): number[] {
  // A discarded wild is always callable, even with nothing on the table.
  return s.discard.filter((cardId) => isWildCard(cardId, s.wildRank)
    || s.melds.some((m) => layoffOptions(m, [cardId], s.wildRank, s.config).length > 0 || m.cards.some((_, slot) => canSwap(m, slot, cardId, s.wildRank))));
}

/** Who made the most recent discard of the round; they can't call Rummy until someone else discards. */
export function lastDiscarder(s: GameState): number | null {
  for (const info of Object.values(s.discardInfo ?? {})) if (info.seq === s.discardCount) return info.by;
  return null;
}

export function rummyOptions(s: GameState, player: number): RummyOption[] {
  if (s.phase !== 'turn') return [];
  if (lastDiscarder(s) === player) return []; // just discarded: locked out of every Rummy until another player discards
  if (s.discard.length <= 1 && s.draw.length === 0) return []; // never strand the table without cards
  const out: RummyOption[] = [];
  const open = s.rummyOpen ?? [];
  for (const cardId of s.discard) {
    if (!open.includes(cardId)) continue; // not open yet: its maker is still mid-turn
    const info = s.discardInfo?.[cardId];
    if (info && info.by === player && s.discardCount === info.seq) continue;
    for (const m of s.melds) {
      if ((s.turnTouched ?? []).includes(m.id)) continue; // laid or added to this turn: opens when that turn ends
      const ml = s.makerLock;
      if (ml && ml.player === player && ml.seq === s.discardCount && ml.melds.includes(m.id)) continue; // your own play: wait for the next discard
      for (const o of layoffOptions(m, [cardId], s.wildRank, s.config)) {
        const side = m.kind === 'set' ? '' : o.front.length ? ' (front)' : ' (end)';
        out.push({ cardId, meldId: m.id, optionKey: o.key, label: `${cardName(cardId)} on ${meldTitle(m)}${side}` });
      }
    }
    // The exact card a wild is standing in for is a Rummy too: it swaps in and the caller takes the wild.
    if (!s.floating[player]) {
      for (const m of s.melds) {
        if ((s.turnTouched ?? []).includes(m.id)) continue;
        const ml = s.makerLock;
        if (ml && ml.player === player && ml.seq === s.discardCount && ml.melds.includes(m.id)) continue;
        m.cards.forEach((_, slot) => {
          if (canSwap(m, slot, cardId, s.wildRank)) out.push({ cardId, meldId: m.id, optionKey: `swap:${slot}`, label: `${cardName(cardId)} swaps for the wild in ${meldTitle(m)}` });
        });
      }
    }
    // A wild must be played on a play if any will take it; otherwise the caller keeps it in hand.
    if (isWildCard(cardId, s.wildRank) && !out.some((o) => o.cardId === cardId) && !s.floating[player]) {
      out.push({ cardId, meldId: 0, optionKey: 'hand', label: `${cardName(cardId)} into your hand` });
    }
  }
  return out;
}

function callRummy(s: GameState, a: Extract<Action, { type: 'rummy' }>): Result {
  const opts = rummyOptions(s, a.player).filter((o) => o.cardId === a.cardId && o.meldId === a.meldId);
  if (!opts.length) {
    if (!s.discard.includes(a.cardId)) return err('Too late — that card is gone.');
    return err("That card can't be called right now.");
  }
  if (a.meldId === 0) {
    // wild with nowhere to go: straight into the caller's hand
    s.discard.splice(s.discard.indexOf(a.cardId), 1);
    s.hands[a.player].push(a.cardId);
    s.last = { type: 'rummy', player: a.player, cardIds: [a.cardId] };
    s.log.push(`${nm(s, a.player)} called Rummy on the wild ${cardName(a.cardId)} and took it.`);
    settleLastCall(s, a.cardId);
    return OK;
  }
  const o = a.optionKey ? opts.find((x) => x.optionKey === a.optionKey) : opts.length === 1 ? opts[0] : undefined;
  if (!o) return err('Front or back of the run? Pick an option.');
  const m = s.melds.find((x) => x.id === a.meldId)!;
  if (o.optionKey.startsWith('swap:')) {
    const slot = Number(o.optionKey.slice(5));
    const old = m.cards[slot];
    m.cards[slot] = { id: a.cardId, owner: old.owner, wild: false }; // like any swap, the wild's owner keeps the credit
    s.discard.splice(s.discard.indexOf(a.cardId), 1);
    s.hands[a.player].push(old.id);
    s.last = { type: 'rummy', player: a.player, cardIds: [a.cardId, old.id], meldId: m.id };
    s.log.push(`${nm(s, a.player)} called Rummy on the ${cardName(a.cardId)} and swapped it for the wild.`);
    settleLastCall(s, a.cardId);
    return OK;
  }
  const lay = layoffOptions(m, [a.cardId], s.wildRank, s.config).find((x) => x.key === o.optionKey)!;
  const mk = (id: number) => ({ id, owner: a.player, wild: isWildCard(id, s.wildRank) });
  if (m.kind === 'run') {
    m.cards = [...lay.front.map(mk), ...m.cards, ...lay.back.map(mk)];
    m.start = (((m.start - lay.front.length) % 13) + 13) % 13;
  } else {
    m.cards.push(...lay.back.map(mk));
  }
  s.discard.splice(s.discard.indexOf(a.cardId), 1);
  s.last = { type: 'rummy', player: a.player, cardIds: [a.cardId], meldId: m.id };
  s.log.push(`${nm(s, a.player)} called Rummy! (${cardName(a.cardId)})`);
  settleLastCall(s, a.cardId);
  return OK;
}

/** A Rummy on the last-call wild stops the discarder going out: they are left floating and wait their turn. */
function settleLastCall(s: GameState, cardId: number): void {
  if (!s.lastCall || s.lastCall.cardId !== cardId) return;
  const q = s.lastCall.player;
  s.lastCall = null;
  s.floating[q] = true;
  s.log.push(`${nm(s, q)} ${isYou(s, q) ? 'are' : 'is'} floating! The wild was called — try again next turn.`);
  nextTurn(s);
}

function explainBadMeld(ids: number[], s: GameState): string {
  const cfg = s.config;
  if (ids.length < cfg.minMeld) return `A run or set needs at least ${cfg.minMeld} cards.`;
  const nat = ids.filter((i) => !isWildCard(i, s.wildRank));
  if (new Set(nat.map(cardRank)).size === 1 && nat.length > 1) {
    if (ids.length > cfg.maxSet) return `A set can only have ${cfg.maxSet} cards.`;
    return 'A set needs different suits.';
  }
  if (nat.length < cfg.minRunNaturals) return `A run needs at least ${cfg.minRunNaturals} real (non-wild) cards.`;
  return "Those cards don't make a run or a set.";
}

export { canSwap };
