/**
 * Browsers (iPhone/iPad Safari especially) only let a page make sound after a real tap.
 * The splash screen's button calls `unlockAudio()`; future sound effects should use `audioContext()`.
 */
let ctx: AudioContext | null = null;

export function audioContext(): AudioContext | null { return ctx; }

/** Wake the audio system if it has stopped (a phone call, Siri, an alarm, another app taking over, a locked screen). */
export function resumeAudio(): void {
  if (!ctx) return;
  // iOS reports 'interrupted' (not in every TypeScript lib), other browsers 'suspended'
  if ((ctx.state as string) !== 'running') void ctx.resume().catch(() => { /* needs a tap first: the next gesture retries */ });
}

export function unlockAudio(): void {
  try {
    // Apple: 'ambient' makes the game's sounds obey the ringer/silent switch and mix with the player's own music or podcast
    // instead of stopping it. (Safari 16.4+; older versions already behave this way for Web Audio.)
    const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'ambient';
  } catch { /* not supported: default behaviour is the same */ }
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx ??= new AC();
    if ((ctx.state as string) !== 'running') void ctx.resume();
    // a one-sample silent blip is what actually wakes up iOS
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, 22050);
    src.connect(ctx.destination);
    src.start(0);
  } catch { /* no audio available; the game is silent anyway for now */ }
}

// Audio can be taken away at any time (a call, Siri, switching apps, locking the phone). Try to get it back whenever the
// player returns to the game or touches the screen. iOS sometimes only allows the resume from inside a tap, hence the last line.
for (const ev of ['visibilitychange', 'pageshow', 'focus']) window.addEventListener(ev, () => { if (!document.hidden) resumeAudio(); });
window.addEventListener('pointerdown', resumeAudio, { passive: true });
