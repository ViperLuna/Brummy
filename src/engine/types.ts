export type Level = 'easy' | 'normal' | 'hard';

export interface PlayerCfg {
  name: string;
  kind: 'human' | 'bot';
  level: Level;
  color: string;
}

export interface Points {
  low: number; // 2-9
  high: number; // 10, J, Q, K
  ace: number;
  wild: number;
}

export interface Config {
  players: PlayerCfg[];
  /** 0 = automatic (as many as needed) */
  decks: number;
  /** 0 = endless ("Many Points") */
  goal: number;
  points: Points;
  /** extra cards dealt after the face-up first card, by that card's rank */
  handExtra: Record<number, number>;
  minMeld: number;
  maxSet: number;
  minRunNaturals: number;
}

export interface MeldCard {
  id: number;
  /** player who is credited with the points for this card */
  owner: number;
  /** true when this slot holds a wild-rank card */
  wild: boolean;
}

export interface Meld {
  id: number;
  kind: 'set' | 'run';
  /** player who started it */
  home: number;
  /** sets: the shared rank (wild rank for an all-wild set) */
  rank: number;
  /** runs: the suit */
  suit: number;
  /** runs: cyclic position (0 = Ace ... 12 = King) of cards[0] */
  start: number;
  cards: MeldCard[];
}

export type Phase = 'turn' | 'roundOver';
export type TurnPhase = 'start' | 'play';

export interface RoundRow {
  player: number;
  table: number;
  hand: number;
  delta: number;
  total: number;
}

export interface LastAction {
  type: 'draw' | 'take' | 'meld' | 'layoff' | 'swap' | 'discard' | 'float' | 'rummy';
  player: number;
  cardIds: number[];
  meldId?: number;
}

export interface GameState {
  version: 1;
  config: Config;
  rng: number;
  round: number;
  dealer: number;
  totals: number[];
  phase: Phase;
  wildRank: number;
  decksUsed: number;
  draw: number[];
  discard: number[];
  hands: number[][];
  melds: Meld[];
  nextMeldId: number;
  firstCards: number[];
  dealOrder: { card: number; to: number; faceUp: boolean }[];
  turn: number;
  turnPhase: TurnPhase;
  /** number of cards taken from discard this turn (0 if none) */
  takenCount: number;
  /** card that must be in the first play (bottom of a multi-card discard pickup) */
  mustPlay: number | null;
  /** the single top card taken from the discards this turn; it can't be thrown straight back */
  pickedTop: number | null;
  floating: boolean[];
  /** the player's final discard was a wild: the round waits briefly in case someone calls Rummy on it */
  lastCall: { player: number; cardId: number } | null;
  winner: number | null;
  roundRows: RoundRow[];
  gameWinner: number | null;
  last: LastAction | null;
  log: string[];
  /** who discarded each card in the fan, and the discard counter at that moment (for Rummy calls) */
  discardInfo: Record<number, { by: number; seq: number }>;
  discardCount: number;
  /** fan cards whose Rummy has opened (set when a turn ends; stays open until the card is gone) */
  rummyOpen: number[];
  /** plays laid down or added to during the current turn: closed to Rummy calls until that turn ends */
  turnTouched: number[];
  /** the player who just finished a turn can't call Rummy onto the plays they made until another player discards */
  makerLock: { player: number; melds: number[]; seq: number } | null;
  /** how many cards the player to move had on the table when their turn began (for "out cold") */
  turnTableStart: number;
  /** the round was won by someone who went from nothing on the table to out in a single turn */
  outCold: boolean;
}

export type Action =
  | { type: 'swap'; player: number; meldId: number; slot: number; cardId: number }
  | { type: 'draw'; player: number }
  | { type: 'take'; player: number; index: number }
  | { type: 'meld'; player: number; cardIds: number[]; optionKey?: string }
  | { type: 'layoff'; player: number; meldId: number; cardIds: number[]; optionKey?: string }
  | { type: 'discard'; player: number; cardId: number }
  /** Call "Rummy!": take a playable card out of the discard fan onto an existing meld (any time) */
  | { type: 'rummy'; player: number; cardId: number; meldId: number; optionKey?: string }
  /** the last-call window ran out with no Rummy: the discarder wins the round */
  | { type: 'endLastCall' };

export type Result = { ok: true } | { ok: false; error: string };

export const PLAYER_COLORS = ['#f4c542', '#ff7a59', '#4ec9b0', '#b48ead', '#7aa2f7', '#e5798f'];

export function defaultConfig(): Config {
  return {
    players: [
      { name: 'You', kind: 'human', level: 'normal', color: PLAYER_COLORS[0] },
      { name: 'Ruby', kind: 'bot', level: 'normal', color: PLAYER_COLORS[1] },
      { name: 'Jax', kind: 'bot', level: 'normal', color: PLAYER_COLORS[2] },
    ],
    decks: 0,
    goal: 500,
    points: { low: 5, high: 10, ace: 15, wild: 100 },
    handExtra: { 1: 10, 2: 3, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 10, 12: 10, 13: 10 },
    minMeld: 3,
    maxSet: 4,
    minRunNaturals: 2,
  };
}
