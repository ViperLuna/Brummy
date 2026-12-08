/**
 * A tiny connection abstraction so the game can talk over PeerJS (real play) or
 * BroadcastChannel (two tabs on one machine; used by tests and handy for demos).
 */
export interface Conn {
  send(msg: unknown): void;
  close(): void;
  /** register handlers; called once */
  on(h: { message?: (m: unknown) => void; close?: () => void }): void;
}

export interface HostEndpoint {
  code: string;
  onConnection(cb: (c: Conn) => void): void;
  /** someone has started connecting (before the link is up) — useful for diagnosing */
  onIncoming?(cb: (info: string) => void): void;
  close(): void;
}

export type TransportKind = 'peer' | 'local';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function makeCode(len = 5, rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return s;
}
export const normalizeCode = (c: string): string => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

const PEER_PREFIX = 'brummy-';
const CONNECT_TIMEOUT_MS = 25000;
/**
 * STUN finds each player's public address; TURN relays the (encrypted) game traffic when a direct link is
 * impossible, e.g. phone on mobile data <-> laptop on Wi-Fi. Ports 80/443 get through strict networks.
 */
const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:openrelay.metered.ca:80' },
    { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
    {
      urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turn:openrelay.metered.ca:443?transport=tcp'],
      username: 'openrelayproject',
      credential: 'openrelayproject',
    },
  ],
};
const log = (...a: unknown[]) => console.info('[brummy-net]', ...a);

// ---------------------------------------------------------------- PeerJS
function wrapPeerConn(conn: import('peerjs').DataConnection): Conn {
  let handlers: { message?: (m: unknown) => void; close?: () => void } = {};
  conn.on('data', (d) => handlers.message?.(d));
  conn.on('close', () => handlers.close?.());
  conn.on('error', () => handlers.close?.());
  return {
    send: (m) => { try { conn.send(m); } catch { /* connection already gone */ } },
    close: () => { try { conn.close(); } catch { /* ignore */ } },
    on: (h) => { handlers = h; },
  };
}

async function peerHost(wanted?: string): Promise<HostEndpoint> {
  const { Peer } = await import('peerjs');
  // reopening a room after a refresh: the matchmaking server may need a while to release the old code
  const claimUntil = wanted ? Date.now() + 40000 : 0;
  for (let attempt = 0; attempt < 6 || Date.now() < claimUntil; attempt++) {
    const reclaiming = !!wanted && Date.now() < claimUntil;
    const code = reclaiming ? wanted! : makeCode();
    const peer = new Peer(PEER_PREFIX + code, { debug: 0, config: ICE_CONFIG });
    const ok = await new Promise<boolean>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Could not reach the matchmaking server (timed out).')), 12000);
      peer.on('open', () => { window.clearTimeout(timer); resolve(true); });
      peer.on('error', (e: { type?: string; message?: string }) => {
        window.clearTimeout(timer);
        if (e.type === 'unavailable-id') resolve(false); // code taken: try another
        else reject(new Error(e.message || 'Could not reach the matchmaking server.'));
      });
    }).catch((e) => { peer.destroy(); throw e; });
    if (!ok) { peer.destroy(); if (reclaiming) await new Promise((r) => setTimeout(r, 3000)); continue; }
    log('room registered with the matchmaking server as', PEER_PREFIX + code);
    let cb: (c: Conn) => void = () => {};
    let incoming: (info: string) => void = () => {};
    peer.on('connection', (conn) => {
      log('incoming connection request from', conn.peer);
      incoming('Someone is trying to connect…');
      conn.on('iceStateChanged', (st) => log('host ICE state:', st));
      conn.on('open', () => { log('host data link open'); cb(wrapPeerConn(conn)); });
    });
    // if the link to the matchmaking server drops (sleepy tab, wifi blip), get back on it so new friends can still find us
    peer.on('disconnected', () => { log('lost the matchmaking server, reconnecting'); try { peer.reconnect(); } catch { /* destroyed */ } });
    return { code, onConnection: (f) => { cb = f; }, onIncoming: (f) => { incoming = f; }, close: () => peer.destroy() };
  }
  throw new Error('Could not create a room code. Try again.');
}

async function peerJoin(code: string, onStatus: (s: string) => void = () => {}): Promise<Conn> {
  const { Peer } = await import('peerjs');
  onStatus('Contacting the matchmaking server…');
  const peer = new Peer({ debug: 0, config: ICE_CONFIG });
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('Could not reach the matchmaking server (timed out).')), 12000);
    peer.on('open', () => { window.clearTimeout(timer); log('guest registered as', peer.id); resolve(); });
    peer.on('error', (e: { message?: string }) => { window.clearTimeout(timer); reject(new Error(e.message || 'Could not reach the matchmaking server.')); });
  }).catch((e) => { peer.destroy(); throw e; });
  onStatus('Reaching the host…');
  const conn = peer.connect(PEER_PREFIX + code, { reliable: true, serialization: 'json' });
  let ice = 'not started';
  conn.on('iceStateChanged', (st) => { ice = String(st); log('guest ICE state:', st); onStatus(`Connecting to the host (network check: ${st})…`); });
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(
      ice === 'not started'
        ? 'The host never answered. Check the code, and that the host is still on the "Your room" screen.'
        : `Found the host but couldn't open a direct connection (network check: ${ice}). A VPN, firewall or strict Wi-Fi can block this.`,
    )), CONNECT_TIMEOUT_MS);
    conn.on('open', () => { window.clearTimeout(timer); log('guest data link open'); resolve(); });
    conn.on('error', (e) => { log('connection error', e); });
    peer.on('error', (e: { type?: string; message?: string }) => {
      log('peer error', e.type, e.message);
      window.clearTimeout(timer);
      reject(new Error(e.type === 'peer-unavailable' ? 'No game found with that code. Check it, and that the host is still on the "Your room" screen.' : `Could not connect to that game (${e.type ?? 'error'}).`));
    });
  }).catch((e) => { peer.destroy(); throw e; });
  const c = wrapPeerConn(conn);
  const close = c.close;
  c.close = () => { close(); peer.destroy(); };
  return c;
}

// ---------------------------------------------------------------- BroadcastChannel (same browser)
interface Envelope { room: string; to: string; from: string; kind: 'hello' | 'ack' | 'msg' | 'bye'; m?: unknown }

function localHost(code: string): HostEndpoint {
  const ch = new BroadcastChannel('brummy-local-' + code);
  const conns = new Map<string, { handlers: { message?: (m: unknown) => void; close?: () => void } }>();
  let cb: (c: Conn) => void = () => {};
  ch.onmessage = (ev: MessageEvent<Envelope>) => {
    const e = ev.data;
    if (e.to !== 'host') return;
    if (e.kind === 'hello') {
      const entry = { handlers: {} as { message?: (m: unknown) => void; close?: () => void } };
      conns.set(e.from, entry);
      ch.postMessage({ room: code, to: e.from, from: 'host', kind: 'ack' } satisfies Envelope);
      cb({
        send: (m) => ch.postMessage({ room: code, to: e.from, from: 'host', kind: 'msg', m } satisfies Envelope),
        close: () => { ch.postMessage({ room: code, to: e.from, from: 'host', kind: 'bye' } satisfies Envelope); conns.delete(e.from); },
        on: (h) => { entry.handlers = h; },
      });
    } else if (e.kind === 'msg') conns.get(e.from)?.handlers.message?.(e.m);
    else if (e.kind === 'bye') { conns.get(e.from)?.handlers.close?.(); conns.delete(e.from); }
  };
  return {
    code,
    onConnection: (f) => { cb = f; },
    close: () => {
      for (const id of conns.keys()) ch.postMessage({ room: code, to: id, from: 'host', kind: 'bye' } satisfies Envelope);
      conns.clear();
      ch.close();
    },
  };
}

function localJoin(code: string): Promise<Conn> {
  return new Promise<Conn>((resolve, reject) => {
    const ch = new BroadcastChannel('brummy-local-' + code);
    const me = 'g' + Math.random().toString(36).slice(2, 10);
    let handlers: { message?: (m: unknown) => void; close?: () => void } = {};
    let opened = false;
    const timer = setTimeout(() => { ch.close(); reject(new Error('No game found with that code.')); }, 4000);
    ch.onmessage = (ev: MessageEvent<Envelope>) => {
      const e = ev.data;
      if (e.to !== me) return;
      if (e.kind === 'ack' && !opened) {
        opened = true;
        clearTimeout(timer);
        resolve({
          send: (m) => ch.postMessage({ room: code, to: 'host', from: me, kind: 'msg', m } satisfies Envelope),
          close: () => { ch.postMessage({ room: code, to: 'host', from: me, kind: 'bye' } satisfies Envelope); ch.close(); },
          on: (h) => { handlers = h; },
        });
      } else if (e.kind === 'msg') handlers.message?.(e.m);
      else if (e.kind === 'bye') handlers.close?.();
    };
    ch.postMessage({ room: code, to: 'host', from: me, kind: 'hello' } satisfies Envelope);
  });
}

// ---------------------------------------------------------------- entry points
/** `wanted` reopens a previous room code (after a host refresh); if it can't be had, a new code is made. */
export async function hostEndpoint(kind: TransportKind, wanted?: string): Promise<HostEndpoint> {
  return kind === 'local' ? localHost(wanted || makeCode()) : peerHost(wanted);
}
export async function connectToHost(kind: TransportKind, code: string, onStatus?: (s: string) => void): Promise<Conn> {
  return kind === 'local' ? localJoin(code) : peerJoin(code, onStatus);
}
