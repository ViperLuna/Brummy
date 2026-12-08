/**
 * Browsers (iPhone/iPad Safari especially) only let a page make sound after a real tap.
 * The splash screen's button calls `unlockAudio()`; future sound effects should use `audioContext()`.
 */
let ctx: AudioContext | null = null;

export function audioContext(): AudioContext | null { return ctx; }

export function unlockAudio(): void {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx ??= new AC();
    if (ctx.state === 'suspended') void ctx.resume();
    // a one-sample silent blip is what actually wakes up iOS
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, 22050);
    src.connect(ctx.destination);
    src.start(0);
  } catch { /* no audio available; the game is silent anyway for now */ }
}
