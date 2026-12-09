import type { Action } from '../engine/types';
import { connectToHost } from './transport';
import type { Conn, HostEndpoint, TransportKind } from './transport';
import type { PlayerView } from './view';

// ---------------------------------------------------------------- protocol
export interface LobbyInfo {
  hostName: string;
  players: { name: string; connected: boolean }[];
  started: boolean;
  /** index of the receiving guest in `players` */
  you: number;
}

export type ToHost =
  | { t: 'join'; name: string; token: string }
  | { t: 'action'; action: Action }
  | { t: 'chat'; text: string }
  | { t: 'ping' }
  | { t: 'leave' };

export type ToGuest =
  | { t: 'joined' }
  | { t: 'lobby'; lobby: LobbyInfo }
  | { t: 'view'; view: PlayerView; deal?: boolean }
  | { t: 'error'; msg: string }
  | { t: 'hold'; text: string | null }
  | { t: 'chat'; seat: number; name: string; text: string }
  | { t: 'timer'; seat: number | null; ms: number }
  | { t: 'pong' }
  | { t: 'bye'; reason: string };

export const MAX_GUESTS = 5;
const HOST_TIMEOUT_MS = 10000;
const GUEST_TIMEOUT_MS = 12000;

// ---------------------------------------------------------------- host side
export interface GuestInfo {
  token: string;
  name: string;
  conn: Conn | null;
  lastSeen: number;
  /** seat in the game (assigned when it starts), -1 in the lobby */
  seat: number;
  connected: boolean;
}

export interface HostHooks {
  onLobby(): void;
  onAction(seat: number, a: Action): void;
  onDisconnect(g: GuestInfo, left: boolean): void;
  onRejoin(g: GuestInfo): void;
  onChat(seat: number, name: string, text: string): void;
}

export function cleanName(raw: string, taken: string[]): string {
  let n = raw.replace(/\s+/g, ' ').trim().slice(0, 14) || 'Player';
  if (n.toLowerCase() === 'you') n = 'Player';
  const lower = taken.map((t) => t.toLowerCase());
  let out = n;
  for (let i = 2; lower.includes(out.toLowerCase()); i++) out = `${n.slice(0, 12)} ${i}`;
  return out;
}

export class HostSession {
  guests: GuestInfo[] = [];
  started = false;
  perm: number[] = [];
  private timer: ReturnType<typeof setInterval>;
  private pending = new Set<Conn>();

  constructor(
    private ep: HostEndpoint,
    public hostName: string,
    private hooks: HostHooks,
    private now: () => number = () => Date.now(),
  ) {
    ep.onConnection((c) => this.accept(c));
    this.timer = setInterval(() => this.tick(), 2000);
  }

  get code(): string { return this.ep.code; }

  lobbyFor(g: GuestInfo | null): LobbyInfo {
    return {
      hostName: this.hostName,
      players: this.guests.map((x) => ({ name: x.name, connected: x.connected })),
      started: this.started,
      you: g ? this.guests.indexOf(g) : -1,
    };
  }

  broadcastLobby(): void {
    for (const g of this.guests) if (g.conn) g.conn.send({ t: 'lobby', lobby: this.lobbyFor(g) } satisfies ToGuest);
  }

  /** Reopen a game that was in progress (after the host refreshed): everyone starts out disconnected. */
  restore(saved: { token: string; name: string; seat: number }[], perm: number[]): void {
    this.started = true;
    this.perm = perm;
    this.guests = saved.map((s) => ({ token: s.token, name: s.name, seat: s.seat, conn: null, connected: false, lastSeen: this.now() }));
  }

  /** Lock the lobby and give every guest a seat (host is seat 0). */
  start(): GuestInfo[] {
    this.started = true;
    this.guests.forEach((g, i) => { g.seat = i + 1; });
    this.broadcastLobby();
    return this.guests;
  }

  guestAt(seat: number): GuestInfo | undefined { return this.guests.find((g) => g.seat === seat); }

  sendView(g: GuestInfo, view: PlayerView, deal = false): void {
    g.conn?.send({ t: 'view', view, deal } satisfies ToGuest);
  }

  sendViews(build: (seat: number) => PlayerView, deal = false): void {
    for (const g of this.guests) if (g.conn && g.seat >= 0) this.sendView(g, build(g.seat), deal);
  }

  sendError(seat: number, msg: string): void { this.guestAt(seat)?.conn?.send({ t: 'error', msg } satisfies ToGuest); }

  sendHold(text: string | null): void {
    for (const g of this.guests) g.conn?.send({ t: 'hold', text } satisfies ToGuest);
  }

  /** whose turn clock is running (seat) and how many ms are left; null clears it */
  sendTimer(seat: number | null, ms: number): void {
    for (const g of this.guests) g.conn?.send({ t: 'timer', seat, ms } satisfies ToGuest);
  }

  sendChat(seat: number, name: string, text: string): void {
    for (const g of this.guests) g.conn?.send({ t: 'chat', seat, name, text } satisfies ToGuest);
  }

  private accept(conn: Conn): void {
    this.pending.add(conn);
    conn.on({
      message: (m) => this.onMessage(conn, m as ToHost),
      close: () => { this.pending.delete(conn); this.dropConn(conn, false); },
    });
  }

  private byConn(conn: Conn): GuestInfo | undefined { return this.guests.find((g) => g.conn === conn); }

  private onMessage(conn: Conn, m: ToHost): void {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join') { this.onJoin(conn, m.name, String(m.token || '')); return; }
    const g = this.byConn(conn);
    if (!g) return;
    g.lastSeen = this.now();
    if (m.t === 'ping') conn.send({ t: 'pong' } satisfies ToGuest);
    else if (m.t === 'action') { if (this.started && g.seat >= 0) this.hooks.onAction(g.seat, m.action); }
    else if (m.t === 'chat') { const text = String(m.text ?? '').slice(0, 200).trim(); if (text) this.hooks.onChat(g.seat, g.name, text); }
    else if (m.t === 'leave') this.dropConn(conn, true);
  }

  private onJoin(conn: Conn, name: string, token: string): void {
    this.pending.delete(conn);
    let existing = this.guests.find((g) => g.token === token);
    if (this.started) {
      if (!existing) {
        // A new tab or browser has no key. Let someone take back a seat that is empty right now by using the same name.
        const want = cleanName(name, []).toLowerCase();
        const t = this.now();
        const byName = this.guests.find((g) => g.name.toLowerCase() === want);
        if (byName && (!byName.conn || !byName.connected || t - byName.lastSeen > 5000)) {
          existing = byName;
          if (existing.conn) { const old = existing.conn; existing.conn = null; old.close(); }
          existing.token = token;
        } else {
          const why = byName
            ? `${byName.name} still looks connected. Give it a few seconds and try again.`
            : 'That game has already started. To get back into your seat, join with the same name you played with.';
          conn.send({ t: 'bye', reason: why } satisfies ToGuest); conn.close(); return;
        }
      }
      if (existing.conn && existing.conn !== conn) { const old = existing.conn; existing.conn = null; old.close(); }
      existing.conn = conn;
      existing.connected = true;
      existing.lastSeen = this.now();
      conn.send({ t: 'joined' } satisfies ToGuest);
      this.hooks.onRejoin(existing);
      return;
    }
    if (existing) {
      if (existing.conn && existing.conn !== conn) { const old = existing.conn; existing.conn = null; old.close(); }
      existing.conn = conn; existing.connected = true; existing.lastSeen = this.now();
      conn.send({ t: 'joined' } satisfies ToGuest);
      this.broadcastLobby();
      this.hooks.onLobby();
      return;
    }
    if (this.guests.length >= MAX_GUESTS) { conn.send({ t: 'bye', reason: 'That room is full.' } satisfies ToGuest); conn.close(); return; }
    const g: GuestInfo = {
      token, conn, connected: true, lastSeen: this.now(), seat: -1,
      name: cleanName(name, [this.hostName, ...this.guests.map((x) => x.name)]),
    };
    this.guests.push(g);
    conn.send({ t: 'joined' } satisfies ToGuest);
    this.broadcastLobby();
    this.hooks.onLobby();
  }

  private dropConn(conn: Conn, left: boolean): void {
    const g = this.byConn(conn);
    if (!g) return;
    g.conn = null;
    g.connected = false;
    if (left) conn.close();
    if (!this.started) {
      this.guests = this.guests.filter((x) => x !== g);
      this.broadcastLobby();
      this.hooks.onLobby();
    } else this.hooks.onDisconnect(g, left);
  }

  /** Drops guests that have gone quiet. Runs on a timer; exposed for tests. */
  tick(): void {
    const t = this.now();
    for (const g of this.guests) {
      if (g.conn && t - g.lastSeen > HOST_TIMEOUT_MS) { const c = g.conn; c.close(); this.dropConn(c, false); }
    }
  }

  close(reason = 'The host closed the game.'): void {
    clearInterval(this.timer);
    for (const g of this.guests) { g.conn?.send({ t: 'bye', reason } satisfies ToGuest); g.conn?.close(); g.conn = null; }
    for (const c of this.pending) c.close();
    this.ep.close();
  }
}

// ---------------------------------------------------------------- guest side
export interface GuestHooks {
  onLobby(l: LobbyInfo): void;
  onView(v: PlayerView, deal: boolean): void;
  onError(msg: string): void;
  onHold(text: string | null): void;
  onChat(seat: number, name: string, text: string): void;
  onTimer(seat: number | null, ms: number): void;
  /** `lost` = the link dropped (the host may come back); otherwise the host ended the game on purpose */
  onClosed(reason: string, lost: boolean): void;
}

export class GuestSession {
  private conn!: Conn;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastHost = Date.now();
  private closed = false;
  private ready = false;

  private constructor(private hooks: GuestHooks, private now: () => number = () => Date.now()) {}

  static async connect(kind: TransportKind, code: string, name: string, token: string, hooks: GuestHooks, onStatus?: (s: string) => void): Promise<GuestSession> {
    const gs = new GuestSession(hooks);
    gs.conn = await connectToHost(kind, code, onStatus);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { gs.conn.close(); reject(new Error('The host did not answer.')); }, 8000);
      gs.conn.on({
        message: (m) => {
          const msg = m as ToGuest;
          if (msg.t === 'joined') { clearTimeout(timer); resolve(); return; }
          if (msg.t === 'bye') { clearTimeout(timer); reject(new Error(msg.reason)); return; }
          gs.handle(msg);
        },
        close: () => { clearTimeout(timer); reject(new Error('Could not join that game.')); },
      });
      gs.conn.send({ t: 'join', name, token } satisfies ToHost);
    });
    gs.ready = true;
    gs.conn.on({ message: (m) => gs.handle(m as ToGuest), close: () => gs.finish('Lost connection to the host.', true) });
    gs.lastHost = gs.now();
    gs.timer = setInterval(() => {
      if (gs.closed) return;
      gs.conn.send({ t: 'ping' } satisfies ToHost);
      if (gs.now() - gs.lastHost > GUEST_TIMEOUT_MS) gs.finish('Lost connection to the host.', true);
    }, 3000);
    return gs;
  }

  private handle(m: ToGuest): void {
    this.lastHost = this.now();
    switch (m.t) {
      case 'lobby': this.hooks.onLobby(m.lobby); break;
      case 'view': this.hooks.onView(m.view, !!m.deal); break;
      case 'error': this.hooks.onError(m.msg); break;
      case 'hold': this.hooks.onHold(m.text); break;
      case 'chat': this.hooks.onChat(m.seat, m.name, m.text); break;
      case 'timer': this.hooks.onTimer(m.seat, m.ms); break;
      case 'bye': this.finish(m.reason); break;
      default: break;
    }
  }

  private finish(reason: string, lost = false): void {
    if (this.closed || !this.ready) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    try { this.conn.close(); } catch { /* already gone */ }
    this.hooks.onClosed(reason, lost);
  }

  sendAction(action: Action): void { if (!this.closed) this.conn.send({ t: 'action', action } satisfies ToHost); }
  sendChat(text: string): void { if (!this.closed) this.conn.send({ t: 'chat', text } satisfies ToHost); }

  leave(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.conn.send({ t: 'leave' } satisfies ToHost);
    this.conn.close();
  }
}
