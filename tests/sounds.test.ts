import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeCtx = {
  state: 'running',
  resume: () => Promise.resolve(),
  decodeAudioData: (_d: ArrayBuffer, ok: (b: unknown) => void) => ok({ duration: 1 }),
  createGain: () => ({ gain: { value: 1 }, connect: () => {} }),
  createBufferSource: () => ({ connect: () => {}, start() { setTimeout(() => (this as { onended?: () => void }).onended?.(), 0); }, stop: () => {} }),
  destination: {},
};
vi.mock('../src/audio', () => ({ audioContext: () => fakeCtx }));

describe('sound loading failsafe', () => {
  beforeEach(() => { vi.resetModules(); (globalThis as { window?: unknown }).window = globalThis; });

  it('retries a sound after a network failure but remembers a missing file', async () => {
    const calls: Record<string, number> = {};
    (globalThis as { fetch: unknown }).fetch = async (url: string) => {
      calls[url] = (calls[url] ?? 0) + 1;
      if (url.includes('your_turn')) {
        if (calls[url] === 1) throw new Error('network down');
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) };
      }
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const s = await import('../src/sounds');
    // first play: the fetch fails, nothing plays, nothing is remembered as broken
    s.play('your_turn');
    await new Promise((r) => setTimeout(r, 20));
    expect(calls['audio/narration/your_turn.mp3']).toBe(1);
    // next play tries again (and this time works)
    s.play('your_turn');
    await new Promise((r) => setTimeout(r, 20));
    expect(calls['audio/narration/your_turn.mp3']).toBe(2);
    // a file that doesn't exist is only asked for once
    s.play('wild_5');
    await new Promise((r) => setTimeout(r, 20));
    s.play('wild_5');
    await new Promise((r) => setTimeout(r, 20));
    expect(calls['audio/narration/wild_5.mp3']).toBe(1);
  });
});
