import { afterEach, describe, expect, it } from 'vitest';
import { newGame } from '../src/engine/game';
import { defaultConfig } from '../src/engine/types';
import { GuestSession, HostSession } from '../src/net/session';
import type { GuestInfo } from '../src/net/session';
import { hostEndpoint } from '../src/net/transport';
import { makePerm, viewFor } from '../src/net/view';

const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const closers: (() => void)[] = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

async function setup() {
  const ep = await hostEndpoint('local');
  const log: string[] = [];
  const actions: [number, unknown][] = [];
  const chats: string[] = [];
  const host = new HostSession(ep, 'Hosty', {
    onLobby: () => log.push('lobby'),
    onAction: (seat, a) => actions.push([seat, a]),
    onDisconnect: (g: GuestInfo, left) => log.push(`disc:${g.name}:${left}`),
    onRejoin: (g) => log.push(`rejoin:${g.name}`),
    onChat: (seat, name, text) => chats.push(`${seat}:${name}:${text}`),
  });
  closers.push(() => host.close());
  return { host, log, actions, chats };
}

function guestHooks(name: string, store: { views: unknown[]; lobbies: unknown[]; errors: string[]; holds: (string | null)[]; closed: string[]; chats: string[]; timers: string[] }) {
  void name;
  return {
    onLobby: (l: unknown) => store.lobbies.push(l),
    onView: (v: unknown) => store.views.push(v),
    onError: (m: string) => store.errors.push(m),
    onHold: (t: string | null) => store.holds.push(t),
    onChat: (_s: number, n: string, t: string) => store.chats.push(`${n}:${t}`),
    onTimer: (s: number | null, ms: number) => store.timers.push(`${s}:${ms}`),
    onClosed: (r: string) => store.closed.push(r),
  };
}
const store = () => ({ views: [] as unknown[], lobbies: [] as unknown[], errors: [] as string[], holds: [] as (string | null)[], closed: [] as string[], chats: [] as string[], timers: [] as string[] });

describe('online sessions (same-browser transport)', () => {
  it('lobby, start, actions, chat, drop and rejoin', async () => {
    const { host, log, actions, chats } = await setup();
    const s1 = store();
    const g1 = await GuestSession.connect('local', host.code, 'Ann', 'tok-ann', guestHooks('Ann', s1));
    closers.push(() => g1.leave());
    await wait();
    expect(host.guests.map((g) => g.name)).toEqual(['Ann']);
    expect(s1.lobbies.length).toBeGreaterThan(0);

    // a "You" nickname and duplicate names get tidied
    const s2 = store();
    const g2 = await GuestSession.connect('local', host.code, 'you', 'tok-2', guestHooks('x', s2));
    closers.push(() => g2.leave());
    await wait();
    expect(host.guests.map((g) => g.name)).toEqual(['Ann', 'Player']);

    host.start();
    expect(host.guests.map((g) => g.seat)).toEqual([1, 2]);

    // views are delivered per seat
    const cfg = defaultConfig();
    cfg.players = ['Hosty', 'Ann', 'Player'].map((n) => ({ name: n, kind: 'human' as const, level: 'normal' as const, color: '#fff' }));
    const st = newGame(cfg, 9);
    host.perm = makePerm(52 * st.decksUsed);
    host.sendViews((seat) => viewFor(st, seat, host.perm), true);
    await wait();
    expect(s1.views).toHaveLength(1);
    expect((s1.views[0] as { seat: number }).seat).toBe(1);
    expect((s2.views[0] as { seat: number }).seat).toBe(2);

    // actions arrive tagged with the seat that sent them
    g1.sendAction({ type: 'draw', player: 99 });
    await wait();
    expect(actions[0][0]).toBe(1);

    // chat reaches the host and can be relayed
    g2.sendChat('hello there');
    await wait();
    expect(chats).toEqual(['2:Player:hello there']);
    host.sendChat(2, 'Player', 'hello there');
    host.sendTimer(1, 90000);
    await wait();
    expect(s1.chats).toEqual(['Player:hello there']);
    expect(s1.timers).toEqual(['1:90000']);

    // someone leaves mid-game: the host hears about it, can hold, and they can come back
    g1.leave();
    await wait();
    expect(log).toContain('disc:Ann:true');
    host.sendHold('Ann disconnected');
    await wait();
    expect(s2.holds).toContain('Ann disconnected');
    const s3 = store();
    const g3 = await GuestSession.connect('local', host.code, 'Ann', 'tok-ann', guestHooks('Ann', s3));
    closers.push(() => g3.leave());
    await wait();
    expect(log).toContain('rejoin:Ann');
    expect(host.guestAt(1)?.connected).toBe(true);

    // strangers can't join a running game
    await expect(GuestSession.connect('local', host.code, 'Zed', 'tok-zed', guestHooks('Zed', store()))).rejects.toThrow(/already started/);
  });

  it('a silent guest is dropped by the heartbeat check', async () => {
    let clock = 1000;
    const ep = await hostEndpoint('local');
    const log: string[] = [];
    const host = new HostSession(ep, 'H', { onLobby() {}, onAction() {}, onDisconnect: (g) => log.push('disc:' + g.name), onRejoin() {}, onChat() {} }, () => clock);
    closers.push(() => host.close());
    const g = await GuestSession.connect('local', host.code, 'Bo', 'tok-bo', guestHooks('Bo', store()));
    closers.push(() => g.leave());
    await wait();
    host.start();
    clock += 11000;
    host.tick();
    expect(log).toEqual(['disc:Bo']);
  });

  it('a restored host (after a refresh) takes the same guests back into their seats on the same code', async () => {
    const first = await setup();
    const s1 = store();
    const g1 = await GuestSession.connect('local', first.host.code, 'Ann', 'tok-ann', guestHooks('Ann', s1));
    await wait();
    first.host.start();
    const code = first.host.code;
    first.host.close(); // the host's page went away
    g1.leave();
    await wait();
    const ep = await hostEndpoint('local', code);
    expect(ep.code).toBe(code);
    const log: string[] = [];
    const host = new HostSession(ep, 'Hosty', {
      onLobby: () => {}, onAction: () => {}, onDisconnect: () => {},
      onRejoin: (g) => log.push(`rejoin:${g.name}:${g.seat}`), onChat: () => {},
    });
    closers.push(() => host.close());
    host.restore([{ token: 'tok-ann', name: 'Ann', seat: 1 }], [1, 2, 3]);
    const s2 = store();
    const g2 = await GuestSession.connect('local', code, 'Ann', 'tok-ann', guestHooks('Ann', s2));
    closers.push(() => g2.leave());
    await wait();
    expect(log).toEqual(['rejoin:Ann:1']);
    const stranger = store();
    await expect(GuestSession.connect('local', code, 'Zed', 'tok-zed', guestHooks('Zed', stranger))).rejects.toThrow(/already started/);
  });

  it('a guest on a new tab can take back an empty seat by name, but not a connected one or a stranger\'s', async () => {
    const { host, log } = await setup();
    const s1 = store();
    const g1 = await GuestSession.connect('local', host.code, 'Ann', 'tok-ann', guestHooks('Ann', s1));
    await wait();
    host.start();
    // Ann is still connected: a different tab with her name is turned away for now
    const s2 = store();
    await expect(GuestSession.connect('local', host.code, 'Ann', 'tok-new', guestHooks('Ann', s2))).rejects.toThrow(/still looks connected/);
    // a stranger's name is turned away too
    await expect(GuestSession.connect('local', host.code, 'Zed', 'tok-zed', guestHooks('Zed', store()))).rejects.toThrow(/same name/);
    // Ann's tab closes; now the same name from a new tab gets her seat back
    g1.leave();
    await wait();
    const s3 = store();
    const g3 = await GuestSession.connect('local', host.code, 'ann', 'tok-new', guestHooks('Ann', s3));
    closers.push(() => g3.leave());
    await wait();
    expect(log).toContain('rejoin:Ann');
    expect(host.guestAt(1)?.token).toBe('tok-new');
  });
});
