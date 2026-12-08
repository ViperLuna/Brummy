import type { Points } from './types';

export const SUITS = ['♠', '♥', '♦', '♣'] as const;
export const SUIT_NAMES = ['Spades', 'Hearts', 'Diamonds', 'Clubs'] as const;

/** Card ids: deck*52 + suit*13 + (rank-1). Rank 1 = Ace ... 13 = King. */
export const cardRank = (id: number): number => (id % 13) + 1;
export const cardSuit = (id: number): number => Math.floor(id / 13) % 4;
export const cardDeck = (id: number): number => Math.floor(id / 52);
export const isRedSuit = (s: number): boolean => s === 1 || s === 2;

export const rankLabel = (r: number): string =>
  r === 1 ? 'A' : r === 11 ? 'J' : r === 12 ? 'Q' : r === 13 ? 'K' : String(r);
export const cardName = (id: number): string => rankLabel(cardRank(id)) + SUITS[cardSuit(id)];

/** Wrap any integer onto the 13-position rank circle (Ace low/high, K-A-2 wraps). */
export const cyc = (n: number): number => ((n % 13) + 13) % 13;

export const isWildCard = (id: number, wildRank: number): boolean => cardRank(id) === wildRank;

export function cardPoints(id: number, wildRank: number, pts: Points): number {
  const r = cardRank(id);
  if (r === wildRank) return pts.wild;
  if (r === 1) return pts.ace;
  if (r >= 10) return pts.high;
  return pts.low;
}

export function makeDeck(decks: number): number[] {
  return Array.from({ length: 52 * decks }, (_, i) => i);
}

/** mulberry32 stored in a plain number so game state stays JSON-serialisable. */
export function nextRandom(holder: { rng: number }): number {
  holder.rng = (holder.rng + 0x6d2b79f5) | 0;
  let t = holder.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function shuffle<T>(arr: T[], holder: { rng: number }): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom(holder) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
