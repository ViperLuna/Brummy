/**
 * Sound effects + narration. Events map to files under `public/audio/`; adding a sound is one line
 * in `FILES`. Playback uses the AudioContext the splash button unlocks, so it works on iPhone too.
 * Missing files and a locked/unavailable audio system are silently ignored.
 *
 * Two channels with separate volume: 'voice' (narration, queued so lines never overlap) and 'sfx'.
 */
import { audioContext } from './audio';

export type Channel = 'voice' | 'sfx';

const RANK_NAMES = ['ace', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'jack', 'queen', 'king'];

/** sound id -> file path (relative to the page). */
const FILES: Record<string, string> = {};
for (const r of RANK_NAMES) FILES[`wild_${r}`] = `audio/narration/wild_${r}.mp3`;

FILES.your_turn = 'audio/narration/your_turn.mp3';
FILES.opponent_out = 'audio/narration/opponent_out.mp3';
FILES.round_over = 'audio/narration/round_over.mp3';
for (const k of ['out_tied', 'out_leading', 'out_catching_up', 'out_behind']) FILES[k] = `audio/narration/${k}.mp3`;
for (const k of ['cold_you', 'cold_opponent', 'cold_spectator']) FILES[k] = `audio/narration/${k}.mp3`;
for (const k of ['float_you', 'float_opponent', 'float_spectator']) FILES[k] = `audio/narration/${k}.mp3`;
for (const k of ['gameover_you', 'gameover_opponent', 'gameover_spectator']) FILES[k] = `audio/narration/${k}.mp3`;
for (let i = 1; i <= 4; i++) FILES[`shuffle_${i}`] = `audio/sfx/shuffle_${i}.mp3`;
for (let i = 1; i <= 3; i++) FILES[`lift_${i}`] = `audio/sfx/lift_${i}.mp3`;
for (let i = 1; i <= 3; i++) FILES[`down_${i}`] = `audio/sfx/down_${i}.mp3`;
for (let i = 1; i <= 6; i++) FILES[`player_${i}`] = `audio/narration/player_${i}.mp3`;
FILES.rummy_called = 'audio/narration/rummy_called.mp3';

/** Random-variant groups: `playGroup('shuffle')` plays one of these, never the same twice in a row. */
const GROUPS: Record<string, string[]> = {
  shuffle: ['shuffle_1', 'shuffle_2', 'shuffle_3', 'shuffle_4'],
  lift: ['lift_1', 'lift_2', 'lift_3'],
  down: ['down_1', 'down_2', 'down_3'],
};
/** Per-sound gain for files recorded quietly (shuffle clips peak around -20 dBFS, about 15 dB under the narration). */
const GAIN: Record<string, number> = { shuffle_1: 3.2, shuffle_2: 3.2, shuffle_3: 3.2, shuffle_4: 3.2 };
const lastPick = new Map<string, string>();

/** Narration for "<rank>s are wild" (rank 1..13). */
export const wildSound = (rank: number): string => `wild_${RANK_NAMES[rank - 1]}`;

interface AudioPrefs { voice: number; sfx: number; muted: boolean }
const KEY = 'brummy.audio';
export const audioPrefs: AudioPrefs = (() => {
  try { return { voice: 1, sfx: 1, muted: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { voice: 1, sfx: 1, muted: false }; }
})();
export function saveAudioPrefs(): void {
  try { localStorage.setItem(KEY, JSON.stringify(audioPrefs)); } catch { /* storage blocked */ }
}

const buffers = new Map<string, Promise<AudioBuffer | null>>();
/**
 * Fetch + decode one sound. A file that doesn't exist (404) is remembered as missing and stays silent.
 * A network or decode failure is NOT remembered, so the next preload pass or the next time the sound
 * is actually wanted tries again.
 */
function load(id: string): Promise<AudioBuffer | null> {
  const ctx = audioContext();
  const url = FILES[id];
  if (!ctx || !url) return Promise.resolve(null);
  let p = buffers.get(id);
  if (!p) {
    let missing = false;
    p = fetch(url)
      .then((r) => {
        if (r.status === 404) { missing = true; throw new Error('missing'); }
        return r.ok ? r.arrayBuffer() : Promise.reject(new Error('http ' + r.status));
      })
      // callback form: older Safari has no promise-based decodeAudioData
      .then((data) => new Promise<AudioBuffer | null>((res) => { ctx.decodeAudioData(data, res, () => res(null)); }))
      .catch(() => null)
      .then((buf) => { if (!buf && !missing) buffers.delete(id); return buf; });
    buffers.set(id, p);
  }
  return p;
}

/**
 * Get sounds ready ahead of time (call after the splash unlock).
 * Sound effects are tiny and must play the instant they're triggered, so they load right away, together.
 * Narration is bigger and there will be a lot of it, so it trickles in afterwards, one file at a time,
 * and never competes with the game itself loading. A narration line that's needed before it has arrived
 * simply loads on demand (the browser has usually cached it by then).
 */
export function preload(): void {
  const ids = Object.keys(FILES);
  for (const id of ids.filter((i) => FILES[i].includes('/sfx/'))) void load(id);
  const voices = ids.filter((i) => !FILES[i].includes('/sfx/'));
  // the lines that come up every game first, then the rest
  const first = ['your_turn', 'rummy_called'];
  voices.sort((a, b) => Number(first.includes(b)) - Number(first.includes(a)));
  // up to three background passes; anything that failed gets another go after a pause, then it's left
  // alone until the sound is actually wanted (play() loads it on the spot)
  const pass = (todo: string[], attempt: number): void => {
    const failed: string[] = [];
    let k = 0;
    const next = (): void => {
      if (k >= todo.length) {
        if (failed.length && attempt < 3) window.setTimeout(() => pass(failed, attempt + 1), 8000 * attempt);
        return;
      }
      const id = todo[k++];
      void load(id).then((b) => { if (!b && !buffers.has(id)) failed.push(id); window.setTimeout(next, 60); });
    };
    next();
  };
  window.setTimeout(() => pass(voices, 1), 1500);
}

let voiceTail: Promise<void> = Promise.resolve();
let voiceGen = 0;
let current: AudioBufferSourceNode | null = null;
const activeSfx = new Set<AudioBufferSourceNode>();

/** Cut off any sound effects that are still playing (e.g. the shuffle when the deal is skipped). */
export function stopSfx(): void {
  for (const s of [...activeSfx]) { try { s.stop(); } catch { /* already ended */ } }
  activeSfx.clear();
}

function start(buf: AudioBuffer, channel: Channel, gainMul = 1): Promise<void> {
  const ctx = audioContext();
  if (!ctx) return Promise.resolve();
  const gain = ctx.createGain();
  gain.gain.value = audioPrefs[channel] * gainMul;
  gain.connect(ctx.destination);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(gain);
  if (channel === 'voice') current = src; else activeSfx.add(src);
  return new Promise((res) => { src.onended = () => { if (current === src) current = null; activeSfx.delete(src); res(); }; src.start(0); });
}

/** Play a sound. Voice lines wait their turn; `interrupt` cuts off whatever narration is playing. */
export function play(id: string, channel: Channel = 'voice', interrupt = false): void {
  if (audioPrefs.muted || audioPrefs[channel] <= 0) return;
  const ctx = audioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') void ctx.resume();
  if (channel === 'sfx') { void load(id).then((b) => { if (b) void start(b, 'sfx', GAIN[id] ?? 1); }); return; }
  if (interrupt) { voiceGen++; try { current?.stop(); } catch { /* already ended */ } voiceTail = Promise.resolve(); }
  const gen = voiceGen;
  voiceTail = voiceTail.then(async () => {
    // don't let a stalled download hold up every line queued behind it: give up on this one after 4s
    const b = await Promise.race([load(id), new Promise<null>((res) => window.setTimeout(() => res(null), 4000))]);
    if (b && gen === voiceGen && !audioPrefs.muted) await start(b, 'voice');
  });
}

/** Play one random variant from a group (sound effects channel). */
const lastPlayed = new Map<string, number>();
/** pick-up sounds closer together than this count as one (several cards taken at once = one sound) */
const MIN_GAP: Record<string, number> = { lift: 140 };
export function playGroup(group: string): void {
  const ids = GROUPS[group];
  if (!ids?.length) return;
  const now = performance.now();
  if (now - (lastPlayed.get(group) ?? -1e9) < (MIN_GAP[group] ?? 0)) return;
  lastPlayed.set(group, now);
  const pool = ids.length > 1 ? ids.filter((i) => i !== lastPick.get(group)) : ids;
  const id = pool[Math.floor(Math.random() * pool.length)];
  lastPick.set(group, id);
  play(id, 'sfx');
}

/**
 * A short synthesized "ding" (a soft bell: two sine tones with a quick decay). Used when the turn passes
 * to the next player. Swap it for a recorded file later by adding one to FILES and calling play() instead.
 */
export function ding(): void {
  const ctx = audioContext();
  if (!ctx || audioPrefs.muted || audioPrefs.sfx <= 0) return;
  if (ctx.state === 'suspended') void ctx.resume();
  const now = ctx.currentTime;
  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, now);
  out.gain.exponentialRampToValueAtTime(0.28 * audioPrefs.sfx, now + 0.006);
  out.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);
  out.connect(ctx.destination);
  for (const [freq, level] of [[988, 1], [1976, 0.35]] as const) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.value = level;
    o.connect(g);
    g.connect(out);
    o.start(now);
    o.stop(now + 0.6);
  }
}
