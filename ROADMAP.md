# Beast Rummy ("Brummy") — Notes & Roadmap

Living notes so nothing depends on chat memory. Update when rules or plans change.

## Stack
Vite 6 + TypeScript (strict) + vitest, vanilla DOM. Deployed to GitHub Pages from `main` via GitHub Actions. Dev branch: `ccr-d4c7fdfb-x2g0eg`.
Engine is pure and JSON-serializable (`src/engine`), UI is in `src/ui`. Tests: `npx vitest run`, `npx tsc --noEmit`.

## Settled rules (do not change without asking Viper)
- Swaps (wild for the real card) are allowed only **before drawing**, Uno-style. A swap credits the wild's owner. There is **no limit** on swaps per turn (confirmed by Viper; covered by a test).
- A **meld** is a run or a set. Runs need at least 2 real cards and can wrap (K-A-2). A set needs at least 1 real card.
- Sets of 3–4 wilds are legal and locked. Wilds are worth 100 each.
- Four-card cap on sets. Wilds that are locked cannot be swapped.
- Multi-card discard pickup: the bottom card must be played that turn. A single top card picked up cannot be discarded straight back (unless it is the only card).
- **Rummy call:** opens only after the player who made the play finishes their turn, then can be called any time. The discarder is locked out until someone else discards.
- **Sorting and rearranging the hand is local-only.** It must never enter shared game state (matters for multiplayer).
- Scoring: low cards 5, high cards 10, aces 15, wild 100. Hand deducted at round end. Scores can go negative. Goal 0 = "Many Points" (endless play).
- Hand size: 6 total, 3 extra. Players may play on their own area and on opponents' areas.
- "Table" = each player's own area.

## Done
Rules engine, 3-level bots, animated table, settings, rules page, autosave/export/import, Rummy calls, mobile pan/pinch/zoom + tap-to-focus + shrink button, hand pinned at bottom, drag-to-rearrange hand, **Watch mode** (all-bot games, pause, show hands, click-to-continue).

## Wanted next
1. **Online multiplayer via WebRTC** (high priority to Viper). Host-authoritative; clients send actions, host runs `applyAction`. Sorting stays local.
2. **Global save area** for "Many Points" sessions.
3. Optional "Draw first!" nudge (offered, unconfirmed).
4. Tighten bot discard-pickup evaluation (offered).

## Known limits
- Live site could not be loaded from the sandbox; real-phone pinch is untested.
- Animation feel can't be judged from screenshots.
