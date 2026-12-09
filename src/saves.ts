import type { GameState } from './engine/types';

/** Who was playing an online game, so a loaded save can seat people again. */
export interface OnlineMeta {
  hostName: string;
  timer: number;
  /** guests by name and seat (host is always seat 0) */
  guests: { name: string; seat: number }[];
}

/** The file format for exported saves. `kind` says which way it can be loaded. */
export interface SaveFile {
  app: 'brummy';
  format: 2;
  kind: 'solo' | 'online';
  savedAt: number;
  state: GameState;
  online?: OnlineMeta;
}

export function makeSaveFile(kind: 'solo' | 'online', state: GameState, online?: OnlineMeta): SaveFile {
  return { app: 'brummy', format: 2, kind, savedAt: Date.now(), state, ...(online ? { online } : {}) };
}

/** Fill in fields that older saves don't have. */
export function normalizeState(s: GameState): GameState {
  s.pickedTop ??= null;
  s.discardInfo ??= {};
  s.discardCount ??= 0;
  s.rummyOpen ??= [];
  s.turnTouched ??= [];
  s.makerLock ??= null;
  s.turnTableStart ??= 0;
  s.outCold ??= false;
  s.lastCall ??= null;
  return s;
}

const looksLikeState = (s: unknown): s is GameState => {
  const g = s as GameState;
  return !!g && g.version === 1 && !!g.config && Array.isArray(g.hands) && Array.isArray(g.config.players);
};

export type ParseResult = { ok: true; file: SaveFile } | { ok: false; error: string };

/** Read a save file and check it is the kind the player is trying to load. */
export function parseSaveFile(text: string, want: 'solo' | 'online'): ParseResult {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: "That doesn't look like a Beast Rummy save file." }; }
  let file: SaveFile;
  const r = raw as Partial<SaveFile>;
  if (r && r.app === 'brummy' && r.format === 2 && looksLikeState(r.state) && (r.kind === 'solo' || r.kind === 'online')) {
    file = { app: 'brummy', format: 2, kind: r.kind, savedAt: Number(r.savedAt) || 0, state: r.state, online: r.online };
  } else if (looksLikeState(raw)) {
    file = makeSaveFile('solo', raw); // early beta files were just the bare game state
  } else return { ok: false, error: "That doesn't look like a Beast Rummy save file." };
  if (file.kind !== want) {
    return { ok: false, error: want === 'online'
      ? "Nah, dude. That's a solo save, not an online one."
      : "That's an online save. Open Play online → Host a game to load it." };
  }
  if (want === 'online' && !file.online) return { ok: false, error: "That online save is missing its player list." };
  normalizeState(file.state);
  return { ok: true, file };
}

export type SeatResult = { ok: true; state: GameState; seats: number[] } | { ok: false; error: string };

/**
 * Put the host and the guests who joined into a loaded online game. The host is seat 0.
 * Guests take their old seat if their name matches, then any other seat that used to be a person,
 * then bot seats. Seats nobody takes become bots.
 */
export function seatPlayers(saved: SaveFile, hostName: string, guestNames: string[]): SeatResult {
  const state = JSON.parse(JSON.stringify(saved.state)) as GameState;
  const meta = saved.online!;
  const players = state.config.players;
  if (guestNames.length > players.length - 1) {
    return { ok: false, error: `That save has room for ${players.length} players, and ${guestNames.length + 1} are here.` };
  }
  const taken = new Set<number>([0]);
  const seats: number[] = guestNames.map(() => -1);
  const norm = (n: string) => n.trim().toLowerCase();
  guestNames.forEach((n, i) => {
    const m = meta.guests.find((g) => norm(g.name) === norm(n) && !taken.has(g.seat) && g.seat > 0 && g.seat < players.length);
    if (m) { seats[i] = m.seat; taken.add(m.seat); }
  });
  const oldHumans = meta.guests.map((g) => g.seat).filter((s) => s > 0 && s < players.length);
  const pool = [...oldHumans, ...players.map((_, i) => i)].filter((s, i, a) => a.indexOf(s) === i);
  guestNames.forEach((_, i) => {
    if (seats[i] >= 0) return;
    const s = pool.find((x) => !taken.has(x))!;
    seats[i] = s;
    taken.add(s);
  });
  for (const s of oldHumans) if (!taken.has(s)) { players[s].kind = 'bot'; players[s].level = players[s].level ?? 'normal'; }
  players[0].name = hostName;
  players[0].kind = 'human';
  guestNames.forEach((n, i) => { players[seats[i]].name = n; players[seats[i]].kind = 'human'; });
  // a bot must not share a name with a person
  const humans = new Set(players.filter((p) => p.kind === 'human').map((p) => norm(p.name)));
  for (const p of players) if (p.kind === 'bot' && humans.has(norm(p.name))) p.name = `${p.name} 2`;
  return { ok: true, state, seats };
}
