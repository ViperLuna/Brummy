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
- **Rummy call:** (the maker also can't Rummy onto their own plays until another player discards: `makerLock`, covers floaters who never discard; a meld laid or added to this turn is closed to Rummy calls until that turn ends: `turnTouched`; fixed after a bot laid a meld and Rummy'd a card onto it in the same turn) opens only after the player who made the play finishes their turn, then can be called any time. The discarder is locked out of ALL Rummy calls (any card, not just their own discard) until someone else discards (`lastDiscarder` in game.ts) — Viper's ruling after a bot discarded and then called Rummy on an older card.
- **Sorting and rearranging the hand is local-only.** It must never enter shared game state (matters for multiplayer).
- **A discarded wild is always a callable Rummy, even as your final discard** (Viper: long-standing Brummy rule; NOT yet implemented — today the round ends instantly on the last discard). If called, the discarder has an empty hand, becomes floating, and waits for their next turn to try again. Other final discards still win immediately. Proposed: a short timed "last call" window (~4s x speed) before the round ends, since bots would otherwise draw before a human can react. Awaiting Viper's OK on the window. **Implemented:** a discarded wild is always callable, even with no plays on the table. If any play will take it, the caller must play it there; if none will (empty table, or only full sets of 4), it goes into the caller's hand. Floating players can't take a wild into hand. **Final-discard wild: implemented** as a ~4.5s (x speed) "last call" window (`lastCall` in state; UI timer sends `endLastCall`). If someone calls the wild the discarder floats and play moves on; otherwise the discarder wins. Only wilds get this window; natural final discards still win instantly.
- Scoring: low cards 5, high cards 10, aces 15, wild 100. Hand deducted at round end. Scores can go negative. Goal 0 = "Many Points" (endless play).
- Hand size: 6 total, 3 extra. Players may play on their own area and on opponents' areas.
- "Table" = each player's own area.

## House rule ideas (not in the app yet)
- **Fan melds count as Rummy** (Viper's table rule): a meld made purely of discard-fan cards can be called. Would be an optional setting, off by default. Open questions: must the cards be adjacent in the fan or anywhere in it? Caller owns the new play (assumed). Same timing/lock as normal Rummy (assumed). Can a wild complete it?
- Bots currently look only 1 (Easy) / 4 (Normal) / 7 (Hard) cards deep into the fan, so deep fan cards are never taken.

## Done
Rules engine, 3-level bots, animated table, settings, rules page, autosave/export/import, Rummy calls, mobile pan/pinch/zoom + tap-to-focus + shrink button, hand pinned at bottom, drag-to-rearrange hand, **Watch mode** (all-bot games, pause, show hands, click-to-continue), **online multiplayer core** (room codes via PeerJS, lobby, host-authoritative with private per-seat views, disconnect popup with replace-with-bot / rejoin by tab; verified with two browser pages over a same-browser transport), **animated deal** (deck sits at the dealer's seat; each player's face-up card lands, short pause, then their cards; dealer's last card flips to reveal the wild; then the draw pile slides to its spot and the top card is drawn and turned up as the discard; skippable via button or Esc/Space/Enter).

## Multiplayer design (agreed with Viper)
- **Room codes + lobby.** Host creates a room (short code), friends join by code + name and sit in a lobby until the host presses Start. Empty seats can be filled with bots. Free public PeerJS broker for the handshake (some strict networks may need a relay; manual-code fallback maybe later).
- **Host-authoritative.** The host's browser runs the engine (bots, timers, Rummy races, last-call). Guests send actions, host sends back results.
- **Private views from day one.** Each guest only receives game info + their own hand. Hidden cards (other hands, draw pile) are replaced with opaque aliases; the host never sends the real ids. Sorting stays local.
- **Disconnects.** A popup tells everyone "<name> disconnected" and the host chooses: replace with a bot or wait for rejoin (rejoin reclaims the seat). If the host drops, the game ends/pauses for everyone (host migration is not feasible with a host-authoritative design; the host's saved game can be resumed from its autosave).
- **Testing.** Transport is an interface: PeerJS for real play, BroadcastChannel for same-browser tabs (testable here). The public PeerJS handshake can only be verified by Viper on real devices.
- **Chat (requested):** a chat button opens a small text box; sent messages show as a speech bubble in that player's play area, the bubble sits over that player's hand (not the play area) and tapping it dismisses it; a chat icon in the corner toggles a scrolling log of what people said. Host relays messages (`chat` message type) so every client sees them.
- **Turn timer (requested, details TBD):** an optional per-player timer so nobody stalls the table. Open questions: per-turn countdown vs a total "chess clock" bank; what happens at zero (auto-play draw+discard, or a bot takes that turn).
- **Status:** steps 1-5 below are built. **Chat is built** (💬 button toggles a corner panel with log + input; speech bubbles sit over the sender's hand, tap to dismiss; unread badge). **Turn timer is built** (host picks Off/30s/60s/90s/2min/3min in the lobby, default 90s; applies to guests, not the host's own turns; countdown chip in the header for everyone; at zero the table pauses and the host chooses give-more-time (fresh timer) or replace-with-bot, same flow as a disconnect). `?timer=N` URL param overrides the default (testing). Untested by me: the real PeerJS public broker (sandbox blocks it) — Viper to try on two real devices. Online games are not autosaved over the solo save.
- **Connection notes:** ICE config includes Google/Open Relay STUN and PeerJS + Open Relay TURN (ports 80/443/3478) as relay fallback; hosts request a screen wake lock (phones pause background pages). First real-device test (phone host, laptop guest) failed on the first build with 'couldn't open a direct connection'; diagnostics + relay fallback added. If still failing, collect `[brummy-net]` console lines.
- **Build order:** (1) pure per-seat view redaction + tests, (2) renderer keyed by stable card keys so cards keep animating when they flip between hidden/known, (3) transport + host/guest controller, (4) lobby UI, (5) disconnect popups, (6) polish/testing.

## Wanted next
1. **Online multiplayer via WebRTC** (high priority to Viper). Host-authoritative; clients send actions, host runs `applyAction`. Sorting stays local.
2. **Global save area** for "Many Points" sessions.
3. Optional "Draw first!" nudge (offered, unconfirmed).
4. Tighten bot discard-pickup evaluation (offered).

## Bot Rummy behavior
- Calling: all levels call whenever legal. Easy is slow and misses ~35%; Normal/Hard are faster. Hard also picks the placement that leaves the best follow-up play for its hand.
- Discarding: Hard never discards a card that would be an instant Rummy for others if a safe card exists. Normal usually avoids it (soft penalty, ~70% aware). Easy ignores it.
- Note: a risky discard is usually a card the bot could have laid itself, so most Rummies come from melds laid *after* a discard. Predicting those (e.g. guessing opponents' next melds) is a possible future step for Hard.

## Known limits
- Live site could not be loaded from the sandbox; real-phone pinch is untested.
- Animation feel can't be judged from screenshots.

## Lessons from real-device testing (phone + laptop)
- Verified on real devices: online play works across networks (phone on mobile data ↔ laptop). Some home Wi-Fi (Spectrum Security Shield / router filtering) blocks WebRTC; the relay fallback can't beat that. Workaround: mobile data or disable the router's security filter.
- Room code chip (`.chip.room`) is always shown in the top bar. Guests store `{code,name}` in sessionStorage (`brummy.room`) and auto-rejoin on refresh; Leave/failed join clears it. Host refresh still loses the room (host is the server).
- Phone animation bug: the table's height changed whenever the status text wrapped, and the ResizeObserver redrew instantly (`noanim`), cancelling card flights. Fix: `#status` has a fixed height (own full-width row on phones) and the observer ignores tiny changes. Never let layout size depend on text length; `pauseAnim()` always self-clears.
- Host resume: while hosting, the game is autosaved to localStorage (`brummy.hostsave`: state, room code, guest tokens/seats, shuffle perm, replaced seats, timer; 24h expiry). On boot the host is offered "Resume game"; it reclaims the same PeerJS id (retries ~40s, else falls back to a new code and says so) and holds every human seat until they rejoin. Guests whose link drops (`onClosed(reason, lost=true)`) retry for 5 min (`reconnectGuest`); an explicit host `bye` does not retry. Same browser only.
- Save files (`src/saves.ts`): exported files are `{app:'brummy', format:2, kind:'solo'|'online', savedAt, state, online?:{hostName,timer,guests[{name,seat}]}}`. Solo menu import rejects online files and the host lobby rejects solo files ("Nah, dude. That's a solo save, not an online one."). Bare early-beta states still load as solo. Loading an online save in the lobby seats guests by name, then old human seats, then bot seats (`seatPlayers`); spare seats become bots; no re-deal. The lobby also offers "Continue my last game" from the host autosave.
- Splash/audio: the owner is building a splash screen with a tap-to-start button (iOS/Android audio unlock) for future sounds. Keep out of `index.html`/boot code unless asked; fetch before pushing.
- Splash screen is in (`#splash` in index.html, `public/splash.jpg`, `src/audio.ts`). Tap/click starts it and calls `unlockAudio()`; future sounds should use `audioContext()`. Phones show the art full-screen (cover); computers show it centered (contain). Skipped for automated browsers (`navigator.webdriver`) and `?nosplash`, so Playwright scripts still work.
- Connection check (Menu → Play online → Test my connection) found relay=0 on the owner's Spectrum Wi-Fi in Chrome: the free Open Relay servers no longer answer. Chrome (Android) on the same Wi-Fi as the host fails because it hides LAN addresses (mDNS) and the router can't hairpin; Firefox works. Plan: get a dependable relay — set `TURN_CREDENTIALS_URL` in `src/net/turnConfig.ts` (e.g. Metered free plan credentials endpoint); `iceConfig()` in transport.ts merges it with the built-ins.
- RESOLVED: Metered free relay credential is in `src/net/turnConfig.ts` (`RELAY_SERVERS`, merged first in `iceConfig()`). Owner's Chrome-on-Wi-Fi test shows Backup relay 6 and joining works. If the relay quota (500 MB/mo, never billed) is ever abused, rotate the credential in Metered and update the password constant.
- **Rummy-swap (Viper, Bitch Rummy rule):** a discarded card that could swap in for a wild standing in a play (`canSwap`) is a callable Rummy (`optionKey 'swap:<slot>'`). The card goes into the meld (the wild's owner keeps the credit, like any swap) and the caller takes the wild into hand. Same opening/lock rules as other Rummy calls; floaters can't (no wild into hand). `claimableCards`, `rummyOptions`, `callRummy` and the bots' `rummyRisk` all handle it. In a set, any rank-matching card of an unused suit counts (that's what `canSwap` allows).
- Bots and the fan (Viper: people make this mistake too, bots should sometimes): before laying down / adding to a play, a bot checks whether it would leave a fan card newly callable (including the exact card a wild stands in for). `fanCare(level)` is rolled once per turn: Hard looks 90% of the time, Normal 60%, Easy 15%; when it looks, a play that hands the table a Rummy is penalized at the plan level (or the bot just discards). Measured on the 6♣-onto-a-run / 7♣-in-fan case: Hard lays it ~11%, Normal ~40%, Easy ~63%. Covered by a statistical test in tests/bots.test.ts.

## Sound (started)
- `src/sounds.ts`: id -> file map (`FILES`), `play(id, 'voice'|'sfx', interrupt?)`, `preload()`; voice lines queue, sfx overlap. Uses the AudioContext unlocked by the splash button; silent if locked/missing.
- Files live in `public/audio/narration/` (`wild_<ace|2..10|jack|queen|king>.mp3`) and later `public/audio/sfx/`. Menu has narrator/SFX volume + mute (saved in `brummy.audio`).
- Wired: wild-rank narration at the dealer's last-card flip. All 13 wild files received. Owner sends batches of files; rename to the scheme above.
- Wired: `rummy_called` (any Rummy call: local/bot via doRummy, guest calls on host, and guests watching via log lines).
- Wired: `your_turn` (once per turn at the local player's seat, in `next()`, deduped by round:turn:discardCount).
- Wired: `opponent_out` (round ends with someone else out, once per round, in `next()` roundOver branch).
- Wired: `round_over` (spectators, when anyone goes out; replaces `opponent_out` for spectators).
- Wired: `out_leading` / `out_tied` / `out_catching_up` (≤200 behind, `CATCH_UP_GAP` in main.ts) / `out_behind` — played locally when YOU go out (not on the game-ending round), from post-round `totals`.
- Out Cold: engine sets `outCold` in `endRound` (winner had 0 cards on table at turn start via `turnTableStart`, and went out that turn). Wired `cold_you` / `cold_opponent` / `cold_spectator`; these replace the normal go-out lines.
- Wired: `float_you` / `float_opponent` / `float_spectator` when a player starts floating (detected in `narrateFloating`, first look at a round is silent baseline so refresh/resume doesn't re-announce).
- Wired: `gameover_you` / `gameover_opponent` / `gameover_spectator` when `gameWinner` is set; they replace all other round-end lines (cold, opponent_out, round_over, standings) on the final round.
- Rule decision: melds are NEVER merged, even when two runs sit end to end. Separate melds let a wild stand for a value already played elsewhere (e.g. a wild as a 4 in a run while a set of 4s exists). Don't propose merging again.
- Deal: wild gold skin only after the dealer's last card finishes flipping (`ui.wildShown`); skipping the deal before the reveal still plays the wild narration.
- Narration redesign (planned, owner is still listening/deciding): replace the "opponent" lines (`opponent_out`, `cold_opponent`, `float_opponent`, `gameover_opponent`; maybe `round_over`/`cold_spectator`/`float_spectator`) with composed sentences: "Player N" + action clip, played back-to-back seamlessly (schedule the 2nd clip at the 1st's end on the Web Audio clock; trim leading/trailing silence at load time from the decoded buffer, don't edit the files).
  - Numbering: seat k (k>=1) = Player k; the HOST (seat 0) = Player <number of players>. Same on every device. Your own plays are still "you" locally. Spectators hear the numbers for everyone. Needs `player_1`..`player_6` clips + action clips (owner records them). Don't remove existing lines until the owner says which to drop.
- Shuffle sounds: `public/audio/sfx/shuffle_1..4.mp3` (0.84s each, recorded ~15 dB quieter than narration, boosted x3.2 in `GAIN`); `playGroup('shuffle')` picks a random variant (never the same twice) at the start of each deal. Shuffle animation still to do: owner wants a simple riffle timed to the 0.84s clips (fallbacks: cards fanning down into one pile; wash shuffle).
- Shuffle animation built: after the cards gather at the dealer, a 0.84s riffle (split 220ms / bridge 420ms (top 8 cards of each half peel off alternately) / square 200ms, `RenderOpts.shuffle`, `durOverride` in main.ts) runs with the shuffle sound; skippable with the deal skip.
- Card select/unselect sound: `lift_1..3` (trimmed + peak-leveled to about -11 dBFS offline with ffmpeg; originals not kept), group `lift`, played on every hand-card tap toggle.
- `lift` sounds also play when a hand card is grabbed for dragging, and when released only if it landed in a different slot.
- `down_1..3` (trimmed + leveled ~ -10 dBFS): group `down` plays as each card lands during the deal (thinned to >=55ms apart) and after any meld/layoff/swap/Rummy/discard (`narrateActs`, up to 3 taps per action). `lift` also plays for card flips: the wild reveal and the top-card turn-up at deal end.
- `lift` also plays whenever anyone draws from the pile or takes from the discard fan (`narrateActs`).
- Swapping a wild plays the `lift` (pickup) sound, not `down`.
- Preload policy: `preload()` loads all sfx immediately; narration trickles in one file at a time after ~1.5s (your_turn and rummy_called first); anything not yet loaded loads on demand. Revisit if the narration set gets large (consider per-voice preload / lazy by category).
- Sound loading failsafe: 404 = remembered as missing (silent); network/decode failure is not cached, so `preload()` retries failed narration (up to 3 background passes, 8s/16s apart) and `play()` retries on demand.
- Narration queue gives up on a line that takes >4s to load (the download keeps going in the background and is cached for next time).
- Card-down timing: the card move uses cubic-bezier(.22,.75,.25,1), which looks finished at ~55% of --dur, so deal/play sounds fire at 0.55 x flight (was 0.8, felt late).
- Bug fixed: bots only called next() at the end of a whole turn, so per-move sounds (card pickups/placements, float narration) were missed for bot moves/spectating. `narrateFloating`/`narrateActs` now run from `refresh()`, which every state change goes through.
- Turn ding: `ding()` in sounds.ts is a synthesized bell (no file); `narrateTurn` in main.ts plays it when `state.turn` changes. Replace with a recorded file if the owner sends one.
- `playGroup('lift')` ignores a second pick-up sound within 140ms (safety net so several cards taken at once can never stack into overlapping sounds). Down sounds are deliberately NOT limited: melds cascade one tap per card.
- `player_1..6` name clips ("Player N") registered in sounds.ts (all six received). Each has 0.06-0.16s of leading and 0.14-0.35s of trailing silence, so the planned back-to-back playback must trim silence at load time (decoded buffer) to join cleanly with an action clip. Not wired to any event yet; waiting for the action lines.
- Each player panel shows a `PLAYER N` tag (`P N` on narrow screens) next to the name; `playerNo(count, seat)` in render.ts is the single source for the numbering (seat k = Player k, host seat 0 = Player <count>), reused by the narration.
- Narration decision: NO separate "You" clip. In composed sentences everyone, including the local player, is "Player N" (the panel shows the same tag). Full recorded sentences like "It's your turn" and the standings lines ("Nice work! ...") stay as they are. Action clips are recorded once and work for every player.
- Composed narration is live for Rummy calls: `sayPlayer(seat, 'has_called_rummy', 'rummy_called')` -> `playSentence([player_N, has_called_rummy])` (trims each clip's quiet ends in memory, schedules the 2nd at the 1st's end + 50ms; falls back to the old `rummy_called` line if a piece won't load). Add more actions by recording a clip and calling sayPlayer.
- Out Cold now narrates "Player N" + `went_out_cold` for everyone (you, opponents, spectators); `cold_you`/`cold_opponent`/`cold_spectator` remain only as fallbacks.
- "Player N has gone out" (`has_gone_out`) narrates every normal round end; when YOU go out it is followed by the standings line (Nice work...). `round_over`/`opponent_out` are now just fallbacks. Out Cold and game-over still take priority over it.
