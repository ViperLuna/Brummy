import { describe, expect, it } from 'vitest';
import { newGame } from '../src/engine/game';
import { defaultConfig } from '../src/engine/types';
import { makeSaveFile, parseSaveFile, seatPlayers } from '../src/saves';

function sampleState() {
  const cfg = defaultConfig();
  cfg.players = [
    { name: 'Hosty', kind: 'human', level: 'normal', color: '#111' },
    { name: 'Gwen', kind: 'human', level: 'normal', color: '#222' },
    { name: 'Ruby', kind: 'bot', level: 'hard', color: '#333' },
  ];
  return newGame(cfg, 5);
}

describe('save files', () => {
  it('refuses the wrong kind with a clear message', () => {
    const solo = JSON.stringify(makeSaveFile('solo', sampleState()));
    const online = JSON.stringify(makeSaveFile('online', sampleState(), { hostName: 'Hosty', timer: 90, guests: [{ name: 'Gwen', seat: 1 }] }));
    expect(parseSaveFile(solo, 'solo').ok).toBe(true);
    expect(parseSaveFile(online, 'online').ok).toBe(true);
    const a = parseSaveFile(solo, 'online');
    expect(!a.ok && a.error).toMatch(/solo save, not an online one/);
    const b = parseSaveFile(online, 'solo');
    expect(!b.ok && b.error).toMatch(/online save/);
    expect(parseSaveFile('{"nope":1}', 'solo').ok).toBe(false);
    expect(parseSaveFile('not json', 'solo').ok).toBe(false);
  });
  it('still reads a bare early-beta state as a solo save', () => {
    expect(parseSaveFile(JSON.stringify(sampleState()), 'solo').ok).toBe(true);
    expect(parseSaveFile(JSON.stringify(sampleState()), 'online').ok).toBe(false);
  });
  it('seats guests by name first, then free seats, and rejects crowds', () => {
    const file = makeSaveFile('online', sampleState(), { hostName: 'Hosty', timer: 90, guests: [{ name: 'Gwen', seat: 1 }] });
    const same = seatPlayers(file, 'Hosty', ['Gwen']);
    expect(same.ok && same.seats).toEqual([1]);
    const other = seatPlayers(file, 'Hosty', ['Zed']);
    expect(other.ok && other.seats).toEqual([1]);
    expect(other.ok && other.state.config.players.map((p) => `${p.name}:${p.kind}`)).toEqual(['Hosty:human', 'Zed:human', 'Ruby:bot']);
    const two = seatPlayers(file, 'Hosty', ['Zed', 'Amy']);
    expect(two.ok && two.seats.sort()).toEqual([1, 2]);
    expect(seatPlayers(file, 'Hosty', ['A', 'B', 'C']).ok).toBe(false);
    const none = seatPlayers(file, 'Hosty', []);
    expect(none.ok && none.state.config.players[1].kind).toBe('bot'); // nobody took Gwen's old seat
  });
});
