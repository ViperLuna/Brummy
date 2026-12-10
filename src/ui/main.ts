import '../styles.css';
import { botNextAction, botRummyAction } from '../engine/bot';
import { cardName, isWildCard, rankLabel } from '../engine/cards';
import { applyAction, canTakeDiscard, isYou, newGame, poss, rummyOptions, startRound, swapOptions } from '../engine/game';
import type { RummyOption } from '../engine/game';
import { layoffOptions, newMeldOptions } from '../engine/melds';
import { enumeratePlays } from '../engine/plays';
import { PLAYER_COLORS, defaultConfig } from '../engine/types';
import type { Action, Config, GameState, Level, Result } from '../engine/types';
import { GuestSession, HostSession, cleanName } from '../net/session';
import type { GuestHooks, HostHooks, LobbyInfo } from '../net/session';
import { checkConnection, hostEndpoint, normalizeCode } from '../net/transport';
import type { TransportKind } from '../net/transport';
import { makePerm, viewFor } from '../net/view';
import type { PlayerView } from '../net/view';
import { unlockAudio } from '../audio';
import { ding, play, playGroup, playSentence, stopSfx, preload, wildSound, audioPrefs, saveAudioPrefs } from '../sounds';
import { makeSaveFile, normalizeState, parseSaveFile, seatPlayers } from '../saves';
import type { SaveFile } from '../saves';
import { RULES_HTML } from './rules';
import { Scene, playerNo, escapeHtml } from './render';
import type { UIState } from './render';

const SAVE_KEY = 'brummy.save.v1';
const PREF_KEY = 'brummy.prefs.v1';

interface Prefs { speed: 'fast' | 'normal' | 'slow'; sort: 'suit' | 'rank'; config: Config | null }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tableEl = $('table');
const modal = $('modal');
const statusEl = $('status');
const hudEl = $('hud');
const btnMeld = $<HTMLButtonElement>('btnMeld');
const btnDiscard = $<HTMLButtonElement>('btnDiscard');
const btnClear = $<HTMLButtonElement>('btnClear');
const btnSort = $<HTMLButtonElement>('btnSort');
const btnRummy = $<HTMLButtonElement>('btnRummy');
const btnPause = $<HTMLButtonElement>('btnPause');
const btnShow = $<HTMLButtonElement>('btnShow');
const btnSkip = $<HTMLButtonElement>('btnSkip');
const btnChat = $<HTMLButtonElement>('btnChat');
const chatPanel = $('chatPanel');
const chatLogEl = $('chatLog');
const chatInput = $<HTMLInputElement>('chatInput');
const bubblesEl = $('bubbles');
const chatBadge = $('chatBadge');

const prefs: Prefs = (() => {
  try { return { speed: 'normal', sort: 'suit', config: null, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; }
  catch { return { speed: 'normal', sort: 'suit', config: null }; }
})();
const savePrefs = () => localStorage.setItem(PREF_KEY, JSON.stringify(prefs));

const scene = new Scene(tableEl, $('cards'), $('world'), $('zones'), $('ghosts'));
const btnFit = $<HTMLButtonElement>('btnFit');
let state: GameState | null = null;
const ui: UIState = {
  selected: new Set(), sort: prefs.sort, customOrder: [], drag: null, human: 0, spectate: false, showHands: false, reveal: new Set(), dealing: false, wildShown: true,
  hoverFrom: null, hoverBad: false, droppable: new Set(), swappable: new Set(), mustPlay: null, canDraw: false, rummy: new Set(),
  cam: { zoom: 1, px: 0, py: 0 },
};
let botToken = 0;
let pendingTake: number | null = null;
let paused = false;

// online play state
type Role = 'solo' | 'host' | 'guest';
let role: Role = 'solo';
let hostSes: HostSession | null = null;
let guestSes: GuestSession | null = null;
let viewKeys: { keys: Record<number, number>; keyBase: number } | null = null;
let heldView: { v: PlayerView; deal: boolean } | null = null;
const holdSeats = new Set<number>(); // host: seats whose player dropped
const replacedSeats = new Set<number>(); // host: seats a bot has taken over
let guestHold: string | null = null; // guest: the host's "waiting…" message
const remoteQueue: [number, Action][] = [];
const holdNow = () => paused || holdSeats.size > 0;
const holdReason = new Map<number, 'disconnected' | 'timeout'>();
let turnClock: { seat: number; end: number } | null = null; // the running turn timer, for the HUD
let clockTimer: number | undefined;
let clockKey = '';
let roundModalDismissed = false;
let lastPointerType = 'mouse';

const speedMul = () => (prefs.speed === 'fast' ? 0.55 : prefs.speed === 'slow' ? 1.6 : 1);
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
const isHumanTurn = () => !!state && !ui.spectate && state.phase === 'turn' && !state.lastCall && state.turn === ui.human && !ui.dealing && holdSeats.size === 0 && guestHold === null;
const isBotSeat = (p: number) => state!.config.players[p].kind === 'bot';
const pname = (p: number) => state!.config.players[p].name;

// ---------------------------------------------------------------- persistence
function broadcast(deal: boolean): void {
  const h = hostSes;
  const s = state;
  if (!h || !s || !h.started) return;
  if (deal) h.perm = makePerm(52 * s.decksUsed);
  h.sendViews((seat) => viewFor(s, seat, h.perm), deal);
}
const HOST_KEY = 'brummy.hostsave';
interface HostSave {
  v: 1; at: number; code: string; hostName: string; timer: number;
  guests: { token: string; name: string; seat: number }[];
  perm: number[]; replaced: number[]; state: GameState;
}
/** Lets the host pick the game back up after a refresh or crash (same browser only). */
function persistHost(): void {
  const h = hostSes;
  if (!h || !state || !h.started) return;
  const data: HostSave = {
    v: 1, at: Date.now(), code: h.code, hostName: h.hostName, timer: lobbySettings.timer,
    guests: h.guests.map((g) => ({ token: g.token, name: g.name, seat: g.seat })),
    perm: h.perm, replaced: [...replacedSeats], state,
  };
  try { localStorage.setItem(HOST_KEY, JSON.stringify(data)); } catch { /* storage full or blocked */ }
}
function forgetHostSave(): void { try { localStorage.removeItem(HOST_KEY); } catch { /* ignore */ } }
function loadHostSave(): HostSave | null {
  try {
    const d = JSON.parse(localStorage.getItem(HOST_KEY) || 'null') as HostSave | null;
    if (!d || d.v !== 1 || !d.state || !Array.isArray(d.guests) || !d.state.config || Date.now() - d.at > 24 * 3600 * 1000) return null;
    return d;
  } catch { return null; }
}

function save(opts: { deal?: boolean } = {}): void {
  if (!state) return;
  if (role === 'guest') return;
  if (role === 'host') { broadcast(!!opts.deal); syncClock(); persistHost(); return; } // online games are saved separately from your solo game
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch { /* storage full or blocked */ }
}
function loadSave(): GameState | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as GameState;
    if (!(s && s.version === 1 && s.config && Array.isArray(s.hands))) return null;
    normalizeState(s); // saves from before some fields existed
    return s;
  } catch { return null; }
}

// ---------------------------------------------------------------- toasts
function toast(msg: string, err = false): void {
  const host = $('toast');
  const d = document.createElement('div');
  d.className = 'toastmsg' + (err ? ' err' : '');
  d.textContent = msg;
  host.appendChild(d);
  window.setTimeout(() => d.remove(), err ? 3200 : 2200);
}

// ---------------------------------------------------------------- rendering
let noanimTimer = 0;
/** Switch card animations off briefly (zooming, dragging, resizing). It always switches itself back on. */
function pauseAnim(ms = 150): void {
  tableEl.classList.add('noanim');
  window.clearTimeout(noanimTimer);
  noanimTimer = window.setTimeout(() => tableEl.classList.remove('noanim'), ms);
}

/** seconds for card moves while a shuffle phase runs (null = the normal animation speed) */
let durOverride: number | null = null;

function refresh(opts: Parameters<Scene['render']>[2] = {}): void {
  if (!state) return;
  const s = state;
  // every table update passes through here (human, bot, remote or guest), so sounds never miss a move
  narrateFloating(s);
  narrateActs(s);
  narrateTurn(s);
  document.documentElement.style.setProperty('--dur', (durOverride ?? 0.6 * speedMul()) + 's');
  document.documentElement.style.setProperty('--flip', 0.45 * speedMul() + 's');
  for (const id of [...ui.selected]) if (!s.hands[ui.human].includes(id)) ui.selected.delete(id);
  const mine = isHumanTurn();
  ui.canDraw = mine && s.turnPhase === 'start';
  ui.mustPlay = mine && s.turnPhase === 'play' ? s.mustPlay : null;
  ui.swappable = new Set();
  if (ui.canDraw) for (const w of swapOptions(s, ui.human)) ui.swappable.add(`${w.meldId}:${w.slot}`);
  ui.droppable = new Set();
  if (mine && s.turnPhase === 'play' && ui.selected.size) {
    for (const m of s.melds) if (layoffOptions(m, [...ui.selected], s.wildRank, s.config).length) ui.droppable.add(m.id);
  }
  const ro = ui.dealing || ui.spectate ? [] : rummyOptions(s, ui.human);
  ui.rummy = new Set(ro.map((o) => o.cardId));
  scene.render(s, ui, { ...opts, keys: viewKeys?.keys, keyBase: viewKeys?.keyBase });
  btnChat.hidden = role === 'solo';
  renderBubbles();
  announceRummy(ro);
  scanBotRummy();
  scheduleLastCall();
  btnFit.hidden = ui.cam.zoom < 1.02;
  updateHud();
  updateStatus();
  updateButtons();
}

const ROOM_KEY = 'brummy.room';
let guestRoom = '';
function roomCodeNow(): string { return role === 'host' && hostSes ? hostSes.code : role === 'guest' ? guestRoom : ''; }
function forgetRoom(): void { try { sessionStorage.removeItem(ROOM_KEY); } catch { /* ignore */ } }

function updateHud(): void {
  const s = state!;
  const goal = s.config.goal === 0 ? 'Many Points (endless)' : `First to ${s.config.goal}`;
  hudEl.innerHTML =
    `<span class="chip rd">Round ${s.round}</span>` +
    `<span class="chip wildchip">Wild: ${ui.dealing && !ui.reveal.has(s.dealOrder[s.dealOrder.length - 1].card) ? '?' : rankLabel(s.wildRank) + 's'}</span>` +
    `<span class="chip">${escapeHtml(pname(s.dealer))} dealt</span>` +
    `<span class="chip">${goal}</span>` +
    (roomCodeNow() ? `<span class="chip room" title="Room code — friends join with this">Room ${roomCodeNow()}</span>` : '') +
    (turnClock ? (() => { const left = Math.max(0, Math.ceil((turnClock.end - Date.now()) / 1000)); return `<span class="chip timer${left <= 10 ? ' low' : ''}">⏱ ${escapeHtml(pname(turnClock.seat))} ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span>`; })() : '');
}

function updateStatus(msg?: string): void {
  updateStatusBase(msg);
  if (ui.rummy.size && state!.phase === 'turn') statusEl.innerHTML += ' <span class="rm"><b>Rummy available!</b></span>';
}

function updateStatusBase(msg?: string): void {
  const s = state!;
  if (msg) { statusEl.innerHTML = msg; return; }
  if (holdSeats.size && s.phase === 'turn') {
    statusEl.innerHTML = `<b>Paused</b> — waiting for ${escapeHtml([...holdSeats].map(pname).join(' and '))} to reconnect. (Menu → Online game to replace them with a bot.)`;
    return;
  }
  if (guestHold) { statusEl.innerHTML = `<b>Paused.</b> ${escapeHtml(guestHold)}`; return; }
  if (s.lastCall && s.phase === 'turn') {
    statusEl.innerHTML = `<b>Last call!</b> ${escapeHtml(pname(s.lastCall.player))} discarded a wild as ${!ui.spectate && s.lastCall.player === ui.human ? 'your' : 'their'} last card — anyone can still call Rummy on it.`;
    return;
  }
  if (s.phase === 'roundOver') {
    statusEl.innerHTML = !ui.spectate && s.winner === ui.human ? '<b>You went out!</b> Nice.' : `<b>${escapeHtml(pname(s.winner!))}</b> went out.`;
    return;
  }
  if (ui.dealing) { statusEl.innerHTML = `<b>${escapeHtml(pname(s.dealer))}</b> ${!ui.spectate && s.dealer === ui.human ? 'are' : 'is'} dealing…`; return; }
  if (ui.spectate || s.turn !== ui.human) { statusEl.innerHTML = paused ? '<b>Paused.</b> Press Resume to keep watching.' : `<b>${escapeHtml(pname(s.turn))}</b> is thinking…`; return; }
  if (s.turnPhase === 'start') {
    const sw = ui.swappable.size ? ' <b>Glowing wilds</b> can be swapped.' : '';
    statusEl.innerHTML = `<b>Your turn.</b> Draw, or tap a discard to take it and all cards above it.${sw}`;
  } else if (s.mustPlay !== null) {
    statusEl.innerHTML = `<b>Your first play must use the ${cardName(s.mustPlay)}</b> (the bottom card you picked up).`;
  } else if (s.pickedTop !== null && s.hands[ui.human].length > 1) {
    statusEl.innerHTML = `You took the <b>${cardName(s.pickedTop)}</b> — play it or keep it, you can't discard it back. Lay down melds, then discard another card.`;
  } else if (s.hands[ui.human].length === 0) {
    statusEl.innerHTML = 'Hand empty!';
  } else {
    statusEl.innerHTML = 'Select cards to <b>lay down</b> a run or set, or tap a glowing meld to add to it. Then <b>discard</b> one.';
  }
}

function updateButtons(): void {
  const s = state!;
  const mine = isHumanTurn();
  btnPause.hidden = true;
  btnShow.hidden = true;
  btnSort.hidden = false;
  btnMeld.hidden = false;
  if (ui.spectate) {
    btnSort.hidden = true;
    btnRummy.hidden = true;
    btnClear.hidden = true;
    btnDiscard.hidden = true;
    btnShow.hidden = false;
    btnShow.textContent = ui.showHands ? 'Hide hands' : 'Show hands';
    if (s.phase === 'roundOver') {
      btnMeld.textContent = s.gameWinner !== null ? 'Results' : 'Next round';
      btnMeld.disabled = ui.dealing;
    } else {
      btnMeld.hidden = true;
      btnPause.hidden = false;
      btnPause.textContent = paused ? 'Resume' : 'Pause';
    }
    return;
  }
  btnSort.textContent = 'Sort: ' + (ui.sort === 'custom' ? 'mine' : ui.sort);
  if (s.phase === 'roundOver') {
    btnMeld.textContent = role === 'guest' ? 'Round over' : s.gameWinner !== null ? 'Results' : 'Next round';
    btnMeld.disabled = ui.dealing || (role === 'guest' && s.gameWinner === null);
    btnDiscard.hidden = true;
    btnClear.hidden = true;
    btnRummy.hidden = true;
    return;
  }
  btnDiscard.hidden = false;
  btnClear.hidden = false;
  btnMeld.textContent = 'Lay down';
  btnMeld.disabled = !(mine && s.turnPhase === 'play' && ui.selected.size >= s.config.minMeld);
  btnDiscard.disabled = !(mine && s.turnPhase === 'play' && ui.selected.size === 1 && s.mustPlay === null);
  btnClear.disabled = ui.selected.size === 0;
  btnRummy.hidden = false;
  btnRummy.disabled = ui.rummy.size === 0;
  btnRummy.classList.toggle('live', ui.rummy.size > 0);
}

// ---------------------------------------------------------------- dealing animation
/** Waits `ms`, or until the viewer skips the deal. Resolves true if skipped. */
let skipDeal: (() => void) | null = null;
function dealWait(ms: number): Promise<boolean> {
  return new Promise<boolean>((res) => {
    const t = window.setTimeout(() => { skipDeal = null; res(false); }, ms);
    skipDeal = () => { window.clearTimeout(t); skipDeal = null; res(true); };
  });
}

async function playDeal(): Promise<void> {
  const s = state!;
  clearRummyTimers();
  resetOrder();
  const tok = ++botToken;
  ui.dealing = true;
  ui.wildShown = false;
  let announced = false;
  sayPlayer(s.dealer, 'is_dealing');
  ui.selected.clear();
  const wildCard = s.dealOrder[s.dealOrder.length - 1].card;
  // Everyone's first card is dealt face-up; the dealer's last card stays hidden until the wild reveal.
  ui.reveal = new Set(s.firstCards.filter((c) => c !== wildCard));
  roundModalDismissed = false;
  refresh({ allOnPile: true, pileAt: s.dealer });
  btnSkip.hidden = false;
  // let every card finish gathering into the dealer's deck before any card is dealt out
  let skipped = await dealWait(680 * speedMul());
  if (tok !== botToken) { btnSkip.hidden = true; return; }
  if (!skipped) {
    // riffle shuffle, exactly as long as the shuffle sound (0.84s): split, bridge, square up
    playGroup('shuffle');
    try {
      durOverride = 0.22;
      refresh({ allOnPile: true, pileAt: s.dealer, shuffle: 'split' });
      skipped = await dealWait(220);
      if (tok !== botToken) { btnSkip.hidden = true; return; }
      if (!skipped) {
        durOverride = 0.2;
        refresh({ allOnPile: true, pileAt: s.dealer, shuffle: 'bridge' });
        skipped = await dealWait(420);
        if (tok !== botToken) { btnSkip.hidden = true; return; }
      }
      if (!skipped) {
        durOverride = 0.2;
        refresh({ allOnPile: true, pileAt: s.dealer });
        skipped = await dealWait(200);
        if (tok !== botToken) { btnSkip.hidden = true; return; }
      }
    } finally { durOverride = null; }
    if (skipped) stopSfx(); // skipping the deal skips its sounds too
  }

  // Timeline: for each player, lay their face-up card, pause (the dealer "counts"),
  // then deal that many cards, then move on to the next player.
  const mul = speedMul();
  const flight = 600 * mul;
  const hold = 420 * mul;
  const gap = 150 * mul;
  const extras = s.dealOrder.filter((d) => !d.faceUp || d.card === wildCard).length;
  const step = Math.min(110, 2200 / Math.max(1, extras)) * mul;
  const delays = new Map<number, number>();
  let t = 0;
  let i = 0;
  const order = s.dealOrder;
  while (i < order.length) {
    const to = order[i].to;
    delays.set(order[i].card, Math.round(t)); // the face-up card
    i++;
    t += flight + hold;
    let k = 0;
    while (i < order.length && order[i].to === to && order[i].card !== s.firstCards[to]) {
      delays.set(order[i].card, Math.round(t + k * step));
      k++; i++;
    }
    t += (k > 0 ? (k - 1) * step + flight * 0.6 : 0) + gap;
  }
  const revealAt = t + flight * 0.4;
  if (!skipped) {
    refresh({ delays, holdRest: true, pileAt: s.dealer });
    // a card-down sound as each card lands (thinned so a quick deal doesn't turn into a buzz)
    let lastKept = -1e9;
    for (const at of [...delays.values()].map((d) => d + flight * 0.55).sort((a, b) => a - b)) {
      if (at - lastKept < 55) continue;
      lastKept = at;
      window.setTimeout(() => { if (tok === botToken && ui.dealing && !skipped) playGroup('down'); }, at);
    }
    skipped = await dealWait(revealAt);
    if (tok !== botToken) { btnSkip.hidden = true; return; }
  }
  if (!skipped) {
    ui.reveal.add(wildCard); // flip the dealer's last card: its rank is wild
    playGroup('lift'); // card flipped over
    play(wildSound(s.wildRank), 'voice', true);
    announced = true;
    refresh({ holdRest: true, pileAt: s.dealer });
    // the gold wild skin appears only once the card has completely turned over
    window.setTimeout(() => {
      if (tok !== botToken || !ui.dealing) return;
      ui.wildShown = true;
      refresh({ holdRest: true, pileAt: s.dealer });
    }, 0.45 * mul * 1000 + 60);
    skipped = await dealWait(1700 * mul);
    if (tok !== botToken) { btnSkip.hidden = true; return; }
  }
  if (!skipped) {
    // the deck slides to its spot, then the top card is drawn and turned up
    refresh({ holdDiscard: true });
    skipped = await dealWait(850 * mul);
    if (tok !== botToken) { btnSkip.hidden = true; return; }
  }
  btnSkip.hidden = true;
  if (skipped) {
    stopSfx();
    pauseAnim(80);
    if (!announced) play(wildSound(s.wildRank), 'voice'); // skipped before the reveal: still tell them what's wild (after any line already speaking)
  }
  if (!skipped) playGroup('lift'); // the top card of the deck is turned up to start the discard pile
  ui.reveal = new Set();
  ui.dealing = false;
  ui.wildShown = true;
  refresh();
  await sleep((skipped ? 150 : 700) * mul);
  if (tok !== botToken) return;
  if (role === 'guest' && heldView) { const h = heldView; heldView = null; applyView(h.v, h.deal); return; }
  flushRemote();
  syncClock();
  next();
}

// ---------------------------------------------------------------- turn driver
let lastTurnSig = '';
let lastOutRound = -1;
/** "Player N" + an action clip, as one sentence. Everyone (including you) is called by their player number. */
function sayPlayer(seat: number, action: string, fallback?: string): void {
  if (!state) return;
  playSentence([`player_${playerNo(state.config.players.length, seat)}`, action], { fallback });
}
let turnSeen: { round: number; turn: number } | null = null;
/** a little ding whenever the turn passes to the next player (the first look at a round is a silent baseline) */
function narrateTurn(s: GameState): void {
  if (ui.dealing || s.phase !== 'turn') return;
  const prev = turnSeen && turnSeen.round === s.round ? turnSeen.turn : null;
  turnSeen = { round: s.round, turn: s.turn };
  if (prev !== null && prev !== s.turn) ding();
}
let actSeen: { round: number; log: number } | null = null;
/** a card-down sound whenever cards land on the table (a play, a layoff, a swap, a Rummy or a discard); one tap per card, up to three */
function narrateActs(s: GameState): void {
  const prev = actSeen && actSeen.round === s.round ? actSeen.log : null;
  actSeen = { round: s.round, log: s.log.length };
  if (prev === null || s.log.length === prev || ui.dealing || !s.last) return;
  if (s.last.type === 'draw' || s.last.type === 'take' || s.last.type === 'swap') { playGroup('lift'); return; } // picking a card up: the pile, the fan, or a wild swapped into your hand
  if (!['meld', 'layoff', 'swap', 'discard', 'rummy'].includes(s.last.type)) return;
  const n = Math.min(3, Math.max(1, s.last.cardIds.length));
  for (let i = 0; i < n; i++) window.setTimeout(() => playGroup('down'), 330 * speedMul() + i * 70); // when the cards visibly land (the move eases in, so ~55% of its time)
}
let floatSeen: { round: number; floating: boolean[] } | null = null;
/** narrate a player who has just started floating (laid down their whole hand); the first look at a round is only a baseline */
function narrateFloating(s: GameState): void {
  const prev = floatSeen && floatSeen.round === s.round ? floatSeen.floating : null;
  floatSeen = { round: s.round, floating: [...s.floating] };
  if (!prev) return;
  const p = s.floating.findIndex((f, i) => f && !prev[i]);
  if (p >= 0) sayPlayer(p, 'is_floating', ui.spectate ? 'float_spectator' : p === ui.human ? 'float_you' : 'float_opponent');
}
/** going out while trailing the leader by up to this many points = "catching up"; more = "keep pushing" */
const CATCH_UP_GAP = 200;
function next(): void {
  if (!state) return;
  if (state.lastCall) return; // the last-call timer decides what happens next
  if (state.phase === 'roundOver') {
    if (state.winner !== null && lastOutRound !== state.round) {
      lastOutRound = state.round;
      if (state.gameWinner !== null) sayPlayer(state.gameWinner, 'has_won_the_game', ui.spectate ? 'gameover_spectator' : state.gameWinner === ui.human ? 'gameover_you' : 'gameover_opponent');
      else if (state.outCold) sayPlayer(state.winner, 'went_out_cold', ui.spectate ? 'cold_spectator' : state.winner === ui.human ? 'cold_you' : 'cold_opponent');
      else if (ui.spectate) sayPlayer(state.winner, 'has_gone_out', 'round_over');
      else if (state.winner !== ui.human) sayPlayer(state.winner, 'has_gone_out', 'opponent_out');
      else {
        // you went out ("Player N has gone out", then how you stand): the round's scores are already in `totals`, so compare where you stand now
        sayPlayer(state.winner, 'has_gone_out');
        const mine = state.totals[ui.human];
        const best = Math.max(...state.totals);
        const tied = state.totals.filter((x) => x === best).length > 1;
        play(mine < best ? (best - mine <= CATCH_UP_GAP ? 'out_catching_up' : 'out_behind') : tied ? 'out_tied' : 'out_leading');
      }
    }
    window.setTimeout(() => { if (state && state.phase === 'roundOver' && !roundModalDismissed && modal.hidden) showRoundSummary(); }, 1200 * speedMul());
    return;
  }
  // narrate "It's your turn." once per turn, for the player at this device only
  if (!ui.spectate && !ui.dealing && state.turn === ui.human && state.turnPhase === 'start') {
    const sig = `${state.round}:${state.turn}:${state.discardCount}`;
    if (sig !== lastTurnSig) { lastTurnSig = sig; play('your_turn'); }
  }
  if (role === 'guest') return; // the host drives bots and timers
  if (isBotSeat(state.turn)) void botLoop(++botToken);
}

async function botLoop(tok: number): Promise<void> {
  while (tok === botToken && state && state.phase === 'turn' && !state.lastCall && isBotSeat(state.turn) && !ui.dealing) {
    refresh();
    while (holdNow() && tok === botToken) await sleep(120);
    await sleep(420 * speedMul());
    while (holdNow() && tok === botToken) await sleep(120);
    while (Date.now() < pauseUntil && tok === botToken) await sleep(60);
    if (tok !== botToken || !state) return;
    const a = botNextAction(state);
    if (!a) break;
    const res = applyAction(state, a);
    if (!res.ok) { console.error('Bot made an illegal move', a, res.error); break; }
    save();
    refresh();
    const base = a.type === 'draw' || a.type === 'take' ? 650 : a.type === 'swap' ? 800 : a.type === 'discard' ? 750 : 1000;
    await sleep(base * speedMul());
  }
  if (tok !== botToken) return;
  refresh();
  next();
}

function perform(a: Action): Result {
  if (role === 'guest') { guestSes?.sendAction(a); return { ok: true }; }
  return applyAction(state!, a);
}

function act(a: Action): boolean {
  if (!state) return false;
  const res = perform(a);
  if (!res.ok) { toast(res.error, true); return false; }
  ui.selected.clear();
  pendingTake = null;
  ui.hoverFrom = null;
  save();
  refresh();
  next();
  return true;
}

// ---------------------------------------------------------------- tap an area to zoom in on it
let focusHinted = false;
let focused: { p: number; zoom: number; px: number; py: number } | null = null;
function focusArea(p: number): void {
  if (!state) return;
  const r = scene.areas.get(p);
  if (!r) return;
  const v = scene.view;
  const Sfit = Math.min(v.W / r.w, v.viewH / r.h) * 0.96;
  const zoom = Math.max(1, Math.min(3.5, Sfit / v.fit));
  const S = v.fit * zoom;
  const px = v.W / 2 - (r.x + r.w / 2) * S;
  const py = v.viewH / 2 - (r.y + r.h / 2) * S;
  const c = ui.cam;
  // tapping the area you're already focused on (and haven't moved away from) zooms back out
  const f = focused;
  if (f && f.p === p && Math.abs(c.zoom - f.zoom) < 0.06 && Math.abs(c.px - f.px) < 14 && Math.abs(c.py - f.py) < 14) { focused = null; fitView(); return; }
  if (zoom <= 1.02 && c.zoom <= 1.02) { toast('That area is already fully in view — pinch to zoom in closer.'); return; }
  ui.cam = { zoom, px, py };
  refresh();
  focused = { p, zoom: ui.cam.zoom, px: ui.cam.px, py: ui.cam.py }; // as clamped by the renderer
  if (!focusHinted) { focusHinted = true; toast(`Showing ${poss(state!, p).replace(/^Your$/, "your")} area. Tap it again, or the round button in the corner, to zoom back out.`); }
}

// ---------------------------------------------------------------- Rummy calls
let pauseUntil = 0;
let lastRummySig = '';
const rummyTimers = new Map<number, number>();
const rummySeen = new Map<number, string>();

let lastCallTimer: number | undefined;
/** The final-discard wild gives everyone a few seconds to call Rummy before the round ends. */
function scheduleLastCall(): void {
  const s = state;
  if (role === 'guest') return;
  if (!s || !s.lastCall || s.phase !== 'turn' || ui.dealing) {
    if (lastCallTimer !== undefined && (!s || !s.lastCall)) { window.clearTimeout(lastCallTimer); lastCallTimer = undefined; }
    return;
  }
  if (lastCallTimer !== undefined) return;
  const fire = (): void => {
    lastCallTimer = undefined;
    if (!state || !state.lastCall) return;
    if (holdNow()) { lastCallTimer = window.setTimeout(fire, 250); return; }
    applyAction(state, { type: 'endLastCall' });
    save();
    refresh();
    next();
  };
  lastCallTimer = window.setTimeout(fire, 4500 * speedMul());
}

function clearRummyTimers(): void {
  if (lastCallTimer !== undefined) { window.clearTimeout(lastCallTimer); lastCallTimer = undefined; }
  for (const id of rummyTimers.values()) window.clearTimeout(id);
  rummyTimers.clear();
  rummySeen.clear();
  lastRummySig = '';
}

function doRummy(player: number, o: RummyOption): boolean {
  if (!state) return false;
  if (role === 'guest') {
    guestSes?.sendAction({ type: 'rummy', player: ui.human, cardId: o.cardId, meldId: o.meldId, optionKey: o.optionKey });
    toast('Rummy! …');
    return true;
  }
  const wasLastCall = !!state.lastCall;
  const res = applyAction(state, { type: 'rummy', player, cardId: o.cardId, meldId: o.meldId, optionKey: o.optionKey });
  if (!res.ok) { toast(res.error, true); refresh(); return false; }
  pauseUntil = Date.now() + 900 * speedMul();
  sayPlayer(player, 'has_called_rummy', 'rummy_called');
  toast(!ui.spectate && player === ui.human ? `Rummy! You took the ${cardName(o.cardId)}.` : `${pname(player)} called Rummy! (${cardName(o.cardId)})`);
  save();
  refresh();
  if (wasLastCall && !state.lastCall) next(); // the wild was called: play carries on
  return true;
}

function callRummyHuman(): void {
  if (!state) return;
  closeChooser();
  const opts = rummyOptions(state, ui.human);
  if (!opts.length) { toast('Nothing to call right now.'); return; }
  if (opts.length === 1) { doRummy(ui.human, opts[0]); return; }
  const shown = opts.slice(0, 8);
  chooser('Rummy! Which one?', shown.map((o) => ({ label: o.label, run: () => void doRummy(ui.human, o) })));
}

/** Tell the player (once per new situation) that a Rummy is up for grabs. */
function announceRummy(ro: RummyOption[]): void {
  const sig = ro.length ? ro.map((o) => o.cardId + ':' + o.meldId).join('|') + '#' + state!.discardCount : '';
  if (sig && sig !== lastRummySig) toast(`Rummy! The ${cardName(ro[0].cardId)} can be played — tap Rummy!`);
  lastRummySig = sig;
}

/** Give each bot a randomised reaction time (and, on Easy, a chance to miss it entirely). */
function scanBotRummy(): void {
  const s = state;
  if (role === 'guest') return;
  if (!s || s.phase !== 'turn' || ui.dealing) { clearRummyTimers(); return; }
  s.config.players.forEach((pc, i) => {
    if (pc.kind !== 'bot') return;
    const opts = rummyOptions(s, i);
    if (!opts.length) {
      const t = rummyTimers.get(i);
      if (t !== undefined) { window.clearTimeout(t); rummyTimers.delete(i); }
      rummySeen.delete(i);
      return;
    }
    const sig = opts.map((o) => `${o.cardId}:${o.meldId}:${o.optionKey}`).join('|') + '#' + s.discardCount;
    if (rummyTimers.has(i) || rummySeen.get(i) === sig) return;
    rummySeen.set(i, sig);
    if (pc.level === 'easy' && Math.random() < 0.35) return; // didn't notice this one
    const [lo, hi] = pc.level === 'easy' ? [3500, 8000] : pc.level === 'normal' ? [1500, 4000] : [700, 2200];
    const delay = (lo + Math.random() * (hi - lo)) * speedMul();
    const fire = (): void => {
      rummyTimers.delete(i);
      if (holdNow()) { rummyTimers.set(i, window.setTimeout(fire, 250)); return; }
      if (!state || state.phase !== 'turn' || ui.dealing) return;
      const a = botRummyAction(state, i);
      if (!a || a.type !== 'rummy') return;
      const o = rummyOptions(state, i).find((x) => x.cardId === a.cardId && x.meldId === a.meldId && x.optionKey === a.optionKey);
      if (o) doRummy(i, o);
    };
    rummyTimers.set(i, window.setTimeout(fire, delay));
  });
}

btnRummy.onclick = callRummyHuman;

// ---------------------------------------------------------------- human input
function chooser(question: string, options: { label: string; run: () => void }[]): void {
  closeChooser();
  const d = document.createElement('div');
  d.className = 'chooser';
  d.id = 'chooser';
  d.innerHTML = `<div class="q">${escapeHtml(question)}</div>`;
  for (const o of options) {
    const b = document.createElement('button');
    b.textContent = o.label;
    b.onclick = () => { closeChooser(); o.run(); };
    d.appendChild(b);
  }
  const c = document.createElement('button');
  c.textContent = 'Cancel';
  c.className = 'ghostbtn';
  c.onclick = closeChooser;
  d.appendChild(c);
  tableEl.appendChild(d);
}
function closeChooser(): void { document.getElementById('chooser')?.remove(); }

function layDown(): void {
  if (!state || !isHumanTurn()) return;
  const ids = [...ui.selected];
  const opts = newMeldOptions(ids, state.wildRank, state.config);
  if (opts.length <= 1) { act({ type: 'meld', player: ui.human, cardIds: ids, optionKey: opts[0]?.key }); return; }
  chooser('Which way should the wild cards go?', opts.map((o) => ({ label: o.label, run: () => void act({ type: 'meld', player: ui.human, cardIds: ids, optionKey: o.key }) })));
}

function addToMeld(meldId: number): void {
  if (!state) return;
  const m = state.melds.find((x) => x.id === meldId);
  if (!m) return;
  const ids = [...ui.selected];
  if (!ids.length) { toast('Select cards from your hand first, then tap the run or set to add them.'); return; }
  const opts = layoffOptions(m, ids, state.wildRank, state.config);
  if (opts.length <= 1) { act({ type: 'layoff', player: ui.human, meldId, cardIds: ids, optionKey: opts[0]?.key }); return; }
  chooser('Front or back of the run?', opts.map((o) => ({ label: o.label, run: () => void act({ type: 'layoff', player: ui.human, meldId, cardIds: ids, optionKey: o.key }) })));
}

function discardSelected(): void {
  if (!state || !isHumanTurn()) return;
  if (ui.selected.size !== 1) { toast('Select exactly one card to discard.', true); return; }
  act({ type: 'discard', player: ui.human, cardId: [...ui.selected][0] });
}

function onCardClick(id: number): void {
  if (!state) return;
  const info = scene.zoneOf.get(id);
  if (!info) return;
  if (ui.dealing) return;
  if (ui.spectate) {
    // watchers just look: tapping anything zooms to that player's area
    if (info.zone === 'hand') focusArea(info.owner!);
    else if (info.zone === 'meld') { const mm = state.melds.find((x) => x.id === info.meldId); if (mm) focusArea(mm.home); }
    return;
  }
  if (info.zone === 'hand' && info.owner !== ui.human) { focusArea(info.owner!); return; }
  if (info.zone === 'meld') {
    const mm = state.melds.find((x) => x.id === info.meldId);
    const actionable = isHumanTurn() && state.phase === 'turn' && (state.turnPhase === 'start' || ui.selected.size > 0);
    if (mm && !actionable) { focusArea(mm.home); return; }
  }
  if (state.phase === 'roundOver') return;
  if (!isHumanTurn()) { toast(`Hang on — it's ${poss(state, state.turn)} turn.`); return; }
  closeChooser();
  const s = state;
  switch (info.zone) {
    case 'draw':
      if (s.turnPhase !== 'start') { toast("You've already drawn this turn.", true); return; }
      act({ type: 'draw', player: ui.human });
      break;
    case 'discard': {
      if (s.turnPhase !== 'start') {
        if (ui.selected.size === 1) discardSelected();
        else toast("You've already drawn — select one card from your hand to discard.", true);
        return;
      }
      const idx = info.index!;
      const chk = canTakeDiscard(s, ui.human, idx);
      if (!chk.ok) { toast(chk.error, true); return; }
      const k = s.discard.length - idx;
      if (lastPointerType === 'touch' && k > 1 && pendingTake !== idx) {
        pendingTake = idx;
        ui.hoverFrom = idx;
        ui.hoverBad = false;
        refresh();
        toast(`Tap again to take ${k} cards.`);
        return;
      }
      act({ type: 'take', player: ui.human, index: idx });
      break;
    }
    case 'hand':
      if (info.owner !== ui.human) return;
      if (ui.selected.has(id)) ui.selected.delete(id); else ui.selected.add(id);
      playGroup('lift');
      refresh();
      break;
    case 'meld': {
      const m = s.melds.find((x) => x.id === info.meldId)!;
      if (s.turnPhase === 'start') {
        const w = swapOptions(s, ui.human).find((x) => x.meldId === m.id && x.slot === info.slot);
        if (w) act({ type: 'swap', player: ui.human, meldId: w.meldId, slot: w.slot, cardId: w.cardId });
        else if (m.cards[info.slot!].wild) toast("You don't hold the card that wild is standing in for.");
        else toast('Draw first, then you can play on this.');
        return;
      }
      addToMeld(m.id);
      break;
    }
  }
}


const ORDER_KEY = 'brummy.order.v1';
function saveOrder(): void {
  if (!state) return;
  try { localStorage.setItem(ORDER_KEY, JSON.stringify({ round: state.round, dealer: state.dealer, ids: ui.customOrder })); } catch { /* ignore */ }
}
/** Your own card order only lasts for the round it was made in. */
function resetOrder(restore = false): void {
  ui.customOrder = [];
  ui.sort = prefs.sort;
  if (!restore || !state) return;
  try {
    const o = JSON.parse(localStorage.getItem(ORDER_KEY) || 'null') as { round: number; dealer: number; ids: number[] } | null;
    if (o && o.round === state.round && o.dealer === state.dealer && Array.isArray(o.ids)) {
      ui.customOrder = o.ids.filter((id) => state!.hands[ui.human].includes(id));
      if (ui.customOrder.length) ui.sort = 'custom';
    }
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- camera: drag to pan, pinch / wheel to zoom
const pts = new Map<number, { x: number; y: number }>();
let gesture: { startX: number; startY: number; px: number; py: number; fromHand: boolean; moved: boolean } | null = null;
let pinchDist = 0;
let dragCand: { id: number; startX: number; startY: number } | null = null;
let suppressClick = false;
let camFrame = 0;
const scheduleCam = () => {
  if (camFrame) return;
  camFrame = window.requestAnimationFrame(() => { camFrame = 0; if (state) refresh(); });
};
function zoomAt(factor: number, cx: number, cy: number): void {
  const c = ui.cam;
  const old = c.zoom;
  c.zoom = Math.max(1, Math.min(3.5, old * factor));
  const r = c.zoom / old;
  // keep the world point under (cx, cy) fixed
  c.px = cx - (cx - c.px) * r;
  c.py = cy - (cy - c.py) * r;
}
const localPt = (e: PointerEvent | WheelEvent) => { const b = tableEl.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
tableEl.addEventListener('pointerdown', (e) => {
  lastPointerType = e.pointerType;
  const p = localPt(e);
  pts.set(e.pointerId, p);
  const card = (e.target as HTMLElement).closest('.card') as HTMLElement | null;
  const info = card ? scene.zoneOf.get(Number(card.dataset.id)) : undefined;
  if (pts.size === 1) gesture = { startX: p.x, startY: p.y, px: ui.cam.px, py: ui.cam.py, fromHand: info?.zone === 'hand', moved: false };
  else { const [a, b] = [...pts.values()]; pinchDist = Math.hypot(a.x - b.x, a.y - b.y); if (gesture) gesture.moved = true; }
  dragCand = pts.size === 1 && card && info?.zone === 'hand' && info.owner === ui.human && !ui.dealing && !ui.spectate ? { id: Number(card.dataset.id), startX: p.x, startY: p.y } : null;
});
window.addEventListener('pointermove', (e) => {
  if (!pts.has(e.pointerId)) return;
  const p = localPt(e);
  pts.set(e.pointerId, p);
  if (pts.size >= 2) {
    const [a, b] = [...pts.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist > 0) zoomAt(d / pinchDist, (a.x + b.x) / 2, (a.y + b.y) / 2);
    pinchDist = d;
    suppressClick = true;
    pauseAnim();
    scheduleCam();
    return;
  }
  if (dragCand && pts.size === 1) {
    if (!ui.drag && Math.hypot(p.x - dragCand.startX, p.y - dragCand.startY) > 8) {
      // first real movement: switch to "my own order", seeded from what's on screen right now
      if (ui.sort !== 'custom') ui.customOrder = scene.displayedHand(state!, ui);
      ui.sort = 'custom';
      ui.drag = { id: dragCand.id, x: p.x, y: p.y };
      playGroup('lift'); // picked up
      dragStartSlot = ui.customOrder.indexOf(dragCand.id);
      suppressClick = true;
      closeChooser();
    }
    if (ui.drag) {
      ui.drag = { id: dragCand.id, x: p.x, y: p.y };
      const L = scene.handLayout;
      const idx = L.step > 0 ? Math.max(0, Math.min(L.m - 1, Math.round((p.x - L.x0) / L.step))) : 0;
      const cur = ui.customOrder.filter((id) => state!.hands[ui.human].includes(id));
      const rest = cur.filter((id) => id !== ui.drag!.id);
      rest.splice(Math.min(idx, rest.length), 0, ui.drag.id);
      ui.customOrder = rest;
      scheduleCam();
    }
    return;
  }
  if (!gesture || gesture.fromHand) return;
  const dx = p.x - gesture.startX;
  const dy = p.y - gesture.startY;
  if (!gesture.moved && Math.hypot(dx, dy) > 8) gesture.moved = true;
  if (gesture.moved && ui.cam.zoom > 1.001) {
    ui.cam.px = gesture.px + dx;
    ui.cam.py = gesture.py + dy;
    suppressClick = true;
    pauseAnim();
    scheduleCam();
  }
});
let dragStartSlot = -1;
const endPtr = (e: PointerEvent) => {
  pts.delete(e.pointerId);
  if (ui.drag) {
    // set back down: only a sound if it actually landed in a different slot
    if (ui.customOrder.indexOf(ui.drag.id) !== dragStartSlot) playGroup('lift');
    ui.drag = null;
    saveOrder();
    if (state) refresh();
  }
  dragCand = null;
  if (pts.size < 2) pinchDist = 0;
  if (pts.size === 0) {
    gesture = null;
    window.setTimeout(() => { suppressClick = false; }, 60);
  }
};
window.addEventListener('pointerup', endPtr);
window.addEventListener('pointercancel', endPtr);
// a missed finger-lift must never leave a phantom touch behind
window.addEventListener('touchend', (e) => { if (e.touches.length === 0) { pts.clear(); pinchDist = 0; } });
window.addEventListener('blur', () => { pts.clear(); pinchDist = 0; });
tableEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  const p = localPt(e);
  zoomAt(Math.exp(-e.deltaY * 0.0016), p.x, p.y);
  pauseAnim();
  scheduleCam();
}, { passive: false });
function fitView(): void { focused = null; ui.cam = { zoom: 1, px: 0, py: 0 }; refresh(); }
btnFit.onclick = fitView;
tableEl.addEventListener('dblclick', (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest('.card') && ui.cam.zoom > 1.02) fitView();
});
tableEl.addEventListener('click', (e) => {
  if (suppressClick) { suppressClick = false; return; }
  const t = e.target as HTMLElement;
  const card = t.closest('.card') as HTMLElement | null;
  if (card) { onCardClick(Number(card.dataset.id)); return; }
  const pn = t.closest('.panel') as HTMLElement | null;
  const z0 = t.closest('.mzone') as HTMLElement | null;
  if (pn && !z0) {
    // on a phone any tap on an area focuses it; on a big screen only its name bar does (so stray clicks don't zoom)
    if (scene.view.fit < 0.999 || t.closest('.ph')) { focusArea(Number(pn.dataset.p)); return; }
  }
  const z = t.closest('.mzone') as HTMLElement | null;
  if (z && state && isHumanTurn() && state.turnPhase === 'play') { addToMeld(Number(z.dataset.meld)); return; }
  if (!t.closest('.chooser')) closeChooser();
});
tableEl.addEventListener('pointermove', (e) => {
  if (!state || e.pointerType === 'touch' || !isHumanTurn() || state.turnPhase !== 'start') return;
  const card = (e.target as HTMLElement).closest('.card') as HTMLElement | null;
  const info = card ? scene.zoneOf.get(Number(card.dataset.id)) : undefined;
  const from = info && info.zone === 'discard' ? info.index! : null;
  if (from !== ui.hoverFrom) {
    ui.hoverFrom = from;
    ui.hoverBad = from !== null && !canTakeDiscard(state, ui.human, from).ok;
    refresh();
  }
});
tableEl.addEventListener('pointerleave', () => { if (ui.hoverFrom !== null) { ui.hoverFrom = null; if (state) refresh(); } });

btnMeld.onclick = () => {
  if (!state) return;
  if (state.phase === 'roundOver') { if (state.gameWinner !== null || role === 'guest') showRoundSummary(); else nextRound(); return; }
  layDown();
};
btnDiscard.onclick = discardSelected;
btnSkip.onclick = () => skipDeal?.();
window.addEventListener('keydown', (e) => { if (skipDeal && (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); skipDeal(); } });
btnPause.onclick = () => { paused = !paused; refresh(); };
btnShow.onclick = () => { ui.showHands = !ui.showHands; refresh(); };
btnClear.onclick = () => { ui.selected.clear(); closeChooser(); refresh(); };
btnSort.onclick = () => {
  // suit -> rank -> mine (only once you've dragged cards into your own order) -> suit
  const order: UIState['sort'][] = ui.customOrder.length ? ['suit', 'rank', 'custom'] : ['suit', 'rank'];
  ui.sort = order[(order.indexOf(ui.sort) + 1) % order.length];
  if (ui.sort !== 'custom') { prefs.sort = ui.sort; savePrefs(); }
  refresh();
};
$('btnMenu').onclick = () => showMenu();
window.addEventListener('keydown', (e) => {
  if (!modal.hidden) return;
  if (e.key === 'Escape') { ui.selected.clear(); closeChooser(); refresh(); }
  else if (e.key === 'Enter' && !btnMeld.disabled) btnMeld.click();
  else if ((e.key === 'd' || e.key === 'D') && !btnDiscard.disabled) discardSelected();
  else if ((e.key === 'r' || e.key === 'R') && !btnRummy.disabled) callRummyHuman();
});

let lastTableSize = '';
new ResizeObserver(() => {
  // only a real size change needs a re-layout; ignore tiny jitters so cards in flight aren't cut short
  const r = tableEl.getBoundingClientRect();
  const k = `${Math.round(r.width / 4)}x${Math.round(r.height / 4)}`;
  if (k === lastTableSize) return;
  lastTableSize = k;
  pauseAnim();
  if (state) refresh();
}).observe(tableEl);

// ---------------------------------------------------------------- game flow
function nextRound(): void {
  if (!state || role === 'guest') return;
  hideModal();
  startRound(state);
  save({ deal: true });
  void playDeal();
}

function startNewGame(cfg: Config): void {
  hideModal();
  botToken++;
  prefs.config = cfg;
  savePrefs();
  state = newGame(cfg, (Date.now() ^ (Math.random() * 0x7fffffff)) | 0);
  ui.human = Math.max(0, cfg.players.findIndex((p) => p.kind === 'human'));
  ui.spectate = !cfg.players.some((p) => p.kind === 'human');
  ui.showHands = false;
  paused = false;
  save();
  void playDeal();
}

function resume(s: GameState): void {
  hideModal();
  { // a saved online game becomes a solo game: only the first human stays human
    const first = s.config.players.findIndex((p) => p.kind === 'human');
    s.config.players.forEach((p, i) => { if (p.kind === 'human' && i !== first) p.kind = 'bot'; });
  }
  clearRummyTimers();
  botToken++;
  state = s;
  ui.human = Math.max(0, s.config.players.findIndex((p) => p.kind === 'human'));
  ui.spectate = !s.config.players.some((p) => p.kind === 'human');
  ui.showHands = false;
  paused = false;
  resetOrder(true);
  ui.selected.clear();
  ui.dealing = false;
  ui.reveal = new Set();
  refresh();
  next();
}

// ---------------------------------------------------------------- modals
function showModal(html: string): HTMLElement {
  modal.innerHTML = `<div class="sheet">${html}</div>`;
  modal.hidden = false;
  return modal.firstElementChild as HTMLElement;
}
function hideModal(): void { modal.hidden = true; modal.innerHTML = ''; }

function showRoundSummary(): void {
  if (!state || state.phase !== 'roundOver') return;
  const s = state;
  const rows = s.roundRows
    .map((r) => {
      const pc = s.config.players[r.player];
      return `<tr class="${r.player === s.winner ? 'winner' : ''}"><td><span style="color:${pc.color}">●</span> ${escapeHtml(pc.name)}${r.player === s.winner ? ' 🏁' : ''}</td><td>+${r.table}</td><td>−${r.hand}</td><td class="${r.delta < 0 ? 'neg' : ''}">${r.delta >= 0 ? '+' : ''}${r.delta}</td><td class="${r.total < 0 ? 'neg' : ''}"><b>${r.total}</b></td></tr>`;
    })
    .join('');
  const gw = s.gameWinner;
  const head = gw !== null
    ? `<h2>🏆 ${escapeHtml(pname(gw))} ${isYou(s, gw) ? 'win' : 'wins'} the game!</h2><p>Reached ${s.config.goal} points.</p>`
    : `<h2>${!ui.spectate && s.winner === ui.human ? 'You went out!' : escapeHtml(pname(s.winner!)) + ' went out'}</h2>`;
  const sh = showModal(`${head}
    <table class="scores"><tr><th>Player</th><th>On table</th><th>In hand</th><th>Round</th><th>Total</th></tr>${rows}</table>
    <p class="sub">Dealer next: ${escapeHtml(pname((s.dealer + 1) % s.config.players.length))}${s.config.goal === 0 ? ' · Many Points mode: your totals are saved automatically.' : ''}</p>
    <div class="foot">
      <button id="mPeek" class="ghostbtn">Look at the table</button>
      ${role === 'guest' ? '<span class="sub">Waiting for the host to continue…</span>' : gw !== null ? '<button id="mNew">New game</button><button id="mKeep" class="primary">Keep playing (Many Points)</button>' : '<button id="mNext" class="primary">Deal next round</button>'}
    </div>`);
  sh.querySelector<HTMLElement>('#mPeek')!.onclick = () => { roundModalDismissed = true; hideModal(); refresh(); };
  sh.querySelector<HTMLElement>('#mNext')?.addEventListener('click', nextRound);
  sh.querySelector<HTMLElement>('#mNew')?.addEventListener('click', () => showSettings());
  sh.querySelector<HTMLElement>('#mKeep')?.addEventListener('click', () => { s.config.goal = 0; s.gameWinner = null; nextRound(); });
}

function showMenu(): void {
  const hasGame = !!state;
  const sh = showModal(`<h2>BEAST RUMMY</h2><p class="sub">“Brummy” — the rummy that fights back.</p>
    <div class="menu">
      ${hasGame ? '<button id="mResume" class="primary">Back to the game</button>' : ''}
      ${!hasGame && loadSave() ? '<button id="mContinue" class="primary">Continue saved game</button>' : ''}
      ${role === 'solo' ? '<button id="mNew">New game…</button>' : ''}
      <button id="mOnline">${role === 'solo' ? 'Play online…' : 'Online game…'}</button>
      <button id="mRules">How to play</button>
      ${installPrompt ? '<button id="mInstall">Install app</button>' : ''}
      <button id="mExport" ${hasGame ? '' : 'disabled'}>Export save file</button>
      ${role === 'solo' ? '<button id="mImport">Import save file</button>' : ''}
    </div>
    <div class="row" style="margin-top:14px"><label>Animation speed</label>
      <select id="mSpeed"><option value="fast">Fast</option><option value="normal">Normal</option><option value="slow">Slow</option></select></div>
    <div class="row"><label>Narrator volume</label><input type="range" id="mVoice" min="0" max="100"></div>
    <div class="row"><label>Sound effects volume</label><input type="range" id="mSfx" min="0" max="100"></div>
    <div class="row"><label>Mute all sound</label><input type="checkbox" id="mMute"></div>
    <p class="sub">Your game saves automatically in this browser, including "Many Points" totals. Export a save file to move it to another device.</p>
    <input type="file" id="mFile" accept="application/json,.json" hidden>`);
  const speed = sh.querySelector<HTMLSelectElement>('#mSpeed')!;
  speed.value = prefs.speed;
  speed.onchange = () => { prefs.speed = speed.value as Prefs['speed']; savePrefs(); if (state) refresh(); };
  const vVoice = sh.querySelector<HTMLInputElement>('#mVoice')!, vSfx = sh.querySelector<HTMLInputElement>('#mSfx')!, vMute = sh.querySelector<HTMLInputElement>('#mMute')!;
  vVoice.value = String(Math.round(audioPrefs.voice * 100));
  vSfx.value = String(Math.round(audioPrefs.sfx * 100));
  vMute.checked = audioPrefs.muted;
  vVoice.oninput = () => { audioPrefs.voice = +vVoice.value / 100; saveAudioPrefs(); };
  vSfx.oninput = () => { audioPrefs.sfx = +vSfx.value / 100; saveAudioPrefs(); };
  vMute.onchange = () => { audioPrefs.muted = vMute.checked; saveAudioPrefs(); };
  sh.querySelector<HTMLElement>('#mResume')?.addEventListener('click', () => { hideModal(); if (state?.phase === 'roundOver' && !roundModalDismissed) showRoundSummary(); });
  sh.querySelector<HTMLElement>('#mContinue')?.addEventListener('click', () => { const s = loadSave(); if (s) resume(s); });
  const mNew = sh.querySelector<HTMLElement>('#mNew');
  if (mNew) mNew.onclick = () => showSettings();
  sh.querySelector<HTMLElement>('#mOnline')!.onclick = () => (role === 'solo' ? showOnline() : showOnlineStatus());
  sh.querySelector<HTMLElement>('#mRules')!.onclick = () => showRules();
  const mInstall = sh.querySelector<HTMLElement>('#mInstall');
  if (mInstall) mInstall.onclick = () => { const e = installPrompt; installPrompt = null; void e?.prompt(); hideModal(); };
  sh.querySelector<HTMLElement>('#mExport')!.onclick = () => {
    if (!state) return;
    if (role === 'guest') { toast("Only the host can export an online game.", true); return; }
    const sf = role === 'host' ? makeSaveFile('online', state, onlineMeta()) : makeSaveFile('solo', state);
    downloadJson(sf, `beast-rummy-${sf.kind}-round${state.round}.json`);
  };
  const file = sh.querySelector<HTMLInputElement>('#mFile')!;
  const mImport = sh.querySelector<HTMLElement>('#mImport');
  if (mImport) mImport.onclick = () => file.click();
  file.onchange = async () => {
    const f = file.files?.[0];
    if (!f) return;
    const res = parseSaveFile(await f.text(), 'solo');
    if (!res.ok) { toast(res.error, true); return; }
    state = res.file.state;
    save();
    resume(res.file.state);
    toast('Save loaded.');
  };
}

function downloadJson(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function showRules(): void {
  const sh = showModal(`${RULES_HTML}<div class="foot"><button id="mBack" class="primary">Got it</button></div>`);
  sh.querySelector<HTMLElement>('#mBack')!.onclick = () => (state ? hideModal() : showMenu());
}

const BOT_NAMES = ['Ruby', 'Jax', 'Mo', 'Pixie', 'Gus', 'Nova'];

function showSettings(): void {
  const base = prefs.config ?? defaultConfig();
  const watching = base.players.every((p) => p.kind === 'bot');
  const bots = Math.min(5, Math.max(1, watching ? 2 : base.players.length - 1));
  const watchN = Math.min(6, Math.max(2, watching ? base.players.length : 3));
  const lvl = (watching ? base.players[0] : base.players[1])?.level ?? 'normal';
  const sh = showModal(`<h2>New game</h2>
    <div class="row"><label>Just watch <span class="sub">(spectator: all seats are bots)</span></label><input id="sSpec" type="checkbox" style="width:auto" ${watching ? 'checked' : ''}></div>
    <div class="row" id="rowName"><label>Your name</label><input id="sName" maxlength="14" value="${escapeHtml(base.players[0].name)}"></div>
    <div class="row" id="rowWatchN"><label>Bots playing</label><select id="sWatchN">${[2, 3, 4, 5, 6].map((n) => `<option value="${n}" ${n === watchN ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <div class="row" id="rowBots"><label>Computer opponents</label><select id="sBots">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${n === bots ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <div class="row"><label>Opponent skill</label><select id="sLevel">${(['easy', 'normal', 'hard'] as Level[]).map((l) => `<option value="${l}" ${l === lvl ? 'selected' : ''}>${l[0].toUpperCase() + l.slice(1)}</option>`).join('')}<option value="mixed">Mixed (random)</option></select></div>
    <div class="row"><label>Goal score <span class="sub">(0 = Many Points, play forever)</span></label><input id="sGoal" type="number" min="0" step="50" value="${base.goal}"></div>
    <details><summary>Advanced rules</summary>
      <div class="row"><label>Decks <span class="sub">(auto adds a second for 5+ players)</span></label><select id="sDecks"><option value="0">Auto</option><option value="1">1</option><option value="2">2</option><option value="3">3</option></select></div>
      <div class="row"><label>Card value: 2–9</label><input id="pLow" type="number" value="${base.points.low}"></div>
      <div class="row"><label>Card value: 10, J, Q, K</label><input id="pHigh" type="number" value="${base.points.high}"></div>
      <div class="row"><label>Card value: Ace</label><input id="pAce" type="number" value="${base.points.ace}"></div>
      <div class="row"><label>Card value: Wild</label><input id="pWild" type="number" value="${base.points.wild}"></div>
      <div class="row"><label>Real cards needed in a run</label><select id="sMinNat">${[1, 2, 3].map((n) => `<option value="${n}" ${n === base.minRunNaturals ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="row"><label>Max cards in a set</label><select id="sMaxSet">${[3, 4].map((n) => `<option value="${n}" ${n === base.maxSet ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    </details>
    <div class="foot"><button id="sCancel" class="ghostbtn">Cancel</button><button id="sRules" class="ghostbtn">How to play</button><button id="sGo" class="primary">Deal me in</button></div>`);
  sh.querySelector<HTMLSelectElement>('#sDecks')!.value = String(base.decks);
  const spec = sh.querySelector<HTMLInputElement>('#sSpec')!;
  const syncSpec = () => {
    sh.querySelector<HTMLElement>('#rowName')!.hidden = spec.checked;
    sh.querySelector<HTMLElement>('#rowBots')!.hidden = spec.checked;
    sh.querySelector<HTMLElement>('#rowWatchN')!.hidden = !spec.checked;
  };
  spec.onchange = syncSpec;
  syncSpec();
  sh.querySelector<HTMLElement>('#sCancel')!.onclick = () => (state ? hideModal() : showMenu());
  sh.querySelector<HTMLElement>('#sRules')!.onclick = () => showRules();
  sh.querySelector<HTMLElement>('#sGo')!.onclick = () => {
    const val = (id: string) => sh.querySelector<HTMLInputElement>(id)!.value;
    const num = (id: string, d: number) => { const n = Number(val(id)); return Number.isFinite(n) ? Math.round(n) : d; };
    const levelSel = val('#sLevel');
    const pick = (): Level => (levelSel === 'mixed' ? (['easy', 'normal', 'hard'] as Level[])[Math.floor(Math.random() * 3)] : (levelSel as Level));
    const cfg = defaultConfig();
    if (spec.checked) {
      const nw = Math.max(2, Math.min(6, num('#sWatchN', 3)));
      cfg.players = Array.from({ length: nw }, (_, i) => ({ name: BOT_NAMES[i], kind: 'bot' as const, level: pick(), color: PLAYER_COLORS[i] }));
    } else {
      const nb = Math.max(1, Math.min(5, num('#sBots', 2)));
      cfg.players = [{ name: val('#sName').trim() || 'You', kind: 'human', level: 'normal', color: PLAYER_COLORS[0] }];
      for (let i = 0; i < nb; i++) cfg.players.push({ name: BOT_NAMES[i], kind: 'bot', level: pick(), color: PLAYER_COLORS[i + 1] });
    }
    cfg.goal = Math.max(0, num('#sGoal', 500));
    cfg.decks = num('#sDecks', 0);
    cfg.points = { low: num('#pLow', 5), high: num('#pHigh', 10), ace: num('#pAce', 15), wild: num('#pWild', 100) };
    cfg.minRunNaturals = num('#sMinNat', 2);
    cfg.maxSet = num('#sMaxSet', 4);
    startNewGame(cfg);
  };
}



// ---------------------------------------------------------------- chat (online games)
const chatLog: { seat: number; name: string; text: string }[] = [];
const bubbles = new Map<number, { name: string; text: string }>();
let chatUnread = 0;
const bubbleAnimated = new Map<number, string>(); // bubbles only pop in the first time they're drawn

function resetChat(): void {
  chatLog.length = 0;
  bubbles.clear();
  bubbleAnimated.clear();
  chatUnread = 0;
  chatPanel.hidden = true;
  renderChat();
}

function addChat(seat: number, name: string, text: string): void {
  chatLog.push({ seat, name, text });
  if (chatLog.length > 100) chatLog.shift();
  bubbles.set(seat, { name, text }); // a newer message replaces that player's bubble
  if (chatPanel.hidden && seat !== ui.human) chatUnread++;
  renderChat();
  renderBubbles();
}

function renderChat(): void {
  const color = (seat: number) => state?.config.players[seat]?.color ?? '#fff';
  chatLogEl.innerHTML = chatLog.length
    ? chatLog.map((m) => `<div class="cm"><b style="color:${color(m.seat)}">${escapeHtml(m.name)}</b> ${escapeHtml(m.text)}</div>`).join('')
    : '<div class="cm empty">No messages yet.</div>';
  chatLogEl.scrollTop = chatLogEl.scrollHeight;
  chatBadge.hidden = chatUnread === 0 || !chatPanel.hidden;
  chatBadge.textContent = String(chatUnread);
}

/** Speech bubbles sit over the sender's hand so their play area stays visible; tap one to clear it. */
function renderBubbles(): void {
  bubblesEl.innerHTML = '';
  if (!state || role === 'solo') return;
  const v = scene.view;
  const S = v.fit * ui.cam.zoom;
  for (const [seat, b] of bubbles) {
    let x: number;
    let y: number;
    if (seat === ui.human) { x = tableEl.clientWidth / 2; y = tableEl.clientHeight - 150; }
    else {
      const a = scene.areas.get(seat);
      if (!a) continue;
      x = ui.cam.px + (a.x + a.w / 2) * S;
      y = ui.cam.py + (a.y + 62) * S;
    }
    x = Math.max(70, Math.min(tableEl.clientWidth - 70, x));
    y = Math.max(40, Math.min(tableEl.clientHeight - 20, y));
    const d = document.createElement('div');
    d.className = 'bubble';
    if (bubbleAnimated.get(seat) === b.text) d.style.animation = 'none';
    else bubbleAnimated.set(seat, b.text);
    d.style.left = x + 'px';
    d.style.top = y + 'px';
    d.innerHTML = `<b>${escapeHtml(b.name)}</b>${escapeHtml(b.text)}`;
    d.title = 'Tap to dismiss';
    const dismiss = (e: Event) => { e.stopPropagation(); bubbles.delete(seat); renderBubbles(); };
    d.addEventListener('pointerdown', (e) => e.stopPropagation());
    d.addEventListener('click', dismiss);
    bubblesEl.appendChild(d);
  }
}

function sendChat(text: string): void {
  const t = text.trim().slice(0, 200);
  if (!t || !state) return;
  if (role === 'guest') guestSes?.sendChat(t); // the host echoes it back to everyone
  else if (role === 'host' && hostSes) { const name = state.config.players[0].name; addChat(0, name, t); hostSes.sendChat(0, name, t); }
}

btnChat.onclick = () => {
  chatPanel.hidden = !chatPanel.hidden;
  if (!chatPanel.hidden) { chatUnread = 0; renderChat(); chatInput.focus(); }
  else renderChat();
};
$<HTMLFormElement>('chatForm').onsubmit = (e) => { e.preventDefault(); sendChat(chatInput.value); chatInput.value = ''; };
chatInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { chatPanel.hidden = true; renderChat(); } });

// ---------------------------------------------------------------- online play
const transportKind = (): TransportKind => (new URLSearchParams(location.search).get('net') === 'local' ? 'local' : 'peer');
function lsGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string): void { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } }
/** Identifies this tab so a dropped player can reclaim their seat. */
function myToken(): string {
  try {
    let t = sessionStorage.getItem('brummy.token');
    if (!t) { t = Math.random().toString(36).slice(2) + Date.now().toString(36); sessionStorage.setItem('brummy.token', t); }
    return t;
  } catch { return Math.random().toString(36).slice(2); }
}
const savedName = (): string => lsGet('brummy.name') ?? '';

/** Phones pause pages when the screen sleeps; ask to keep it on while hosting or playing online. */
let wakeLock: { release(): Promise<void> } | null = null;
async function keepAwake(): Promise<void> {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
    if (!nav.wakeLock || wakeLock) return;
    wakeLock = await nav.wakeLock.request('screen');
  } catch { /* not supported or denied */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (hostSes || guestSes)) { wakeLock = null; void keepAwake(); }
});

function showOnline(): void {
  const sh = showModal(`<h2>Play online</h2>
    <p class="sub">Friends join with a short room code. The host's browser runs the game, so the host needs to stay connected.</p>
    <div class="menu"><button id="oHost" class="primary">Host a game</button><button id="oJoin">Join a game</button><button id="oCheck" class="ghostbtn">Test my connection</button><button id="oBack" class="ghostbtn">Back</button></div>`);
  sh.querySelector<HTMLElement>('#oCheck')!.onclick = () => showConnectionCheck();
  sh.querySelector<HTMLElement>('#oHost')!.onclick = () => showHostForm();
  sh.querySelector<HTMLElement>('#oJoin')!.onclick = () => showJoinForm();
  sh.querySelector<HTMLElement>('#oBack')!.onclick = () => showMenu();
}

function showConnectionCheck(): void {
  const sh = showModal('<h2>Testing your connection…</h2><p class="sub">This takes a few seconds.</p>');
  void checkConnection().then((r) => {
    let verdict: string;
    if (r.srflx === 0 && r.relay === 0) verdict = "<b>This network looks blocked.</b> This device couldn't reach the internet-facing helpers WebRTC needs. Try another Wi-Fi or mobile data, or a different browser.";
    else if (r.relay > 0) verdict = '<b>Looks good.</b> You can connect directly, and the backup relay works too, so even tricky networks should be fine.';
    else verdict = "<b>Mostly good, but the backup relay can't be reached.</b> Connecting from far away should work. Two devices on the <i>same</i> Wi-Fi might not, especially in Chrome, which hides local addresses. If that happens, put one device on mobile data or use Firefox.";
    const hidden = r.mdns > 0 && r.host === r.mdns ? '<li>This browser hides its local-network address (normal for Chrome). Same-Wi-Fi connections then depend on your router.</li>' : '';
    sh.innerHTML = `<h2>Connection test</h2><p>${verdict}</p>
      <ul class="plist"><li>Direct (local network): ${r.host}</li><li>Direct (internet): ${r.srflx}</li><li>Backup relay: ${r.relay}</li>${hidden}</ul>
      ${r.errors.length ? `<details><summary>Technical details</summary><p class="sub">${r.errors.map(escapeHtml).join('<br>')}</p></details>` : ''}
      <div class="foot"><button id="oBack" class="primary">Back</button></div>`;
    sh.querySelector<HTMLElement>('#oBack')!.onclick = () => showOnline();
  });
}

function showHostForm(error = ''): void {
  const sh = showModal(`<h2>Host a game</h2>
    ${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
    <div class="row"><label>Your name</label><input id="oName" maxlength="14" value="${escapeHtml(savedName())}" placeholder="Your name"></div>
    <div class="foot"><button id="oBack" class="ghostbtn">Back</button><button id="oCreate" class="primary">Create room</button></div>`);
  sh.querySelector<HTMLElement>('#oBack')!.onclick = () => showOnline();
  sh.querySelector<HTMLElement>('#oCreate')!.onclick = async () => {
    const name = cleanName(sh.querySelector<HTMLInputElement>('#oName')!.value, []);
    lsSet('brummy.name', name);
    showModal('<h2>Creating your room…</h2><p class="sub">Contacting the matchmaking server.</p>');
    try {
      const ep = await hostEndpoint(transportKind());
      hostSes = new HostSession(ep, name, hostHooks());
      void keepAwake();
      ep.onIncoming?.((info) => toast(info));
      renderHostLobby();
    } catch (e) { showHostForm((e as Error).message); }
  };
}

/** names and seats of the people in the online game that's running, for saving */
function onlineMeta() {
  const h = hostSes;
  return { hostName: h?.hostName ?? 'Host', timer: lobbySettings.timer, guests: (h?.guests ?? []).map((g) => ({ name: g.name, seat: g.seat })) };
}
/** an online save the host chose to continue instead of starting fresh */
let loadedSave: SaveFile | null = null;

const lobbySettings = { seats: 0, level: 'normal', goal: 500, timer: Number(new URLSearchParams(location.search).get('timer')) || 90 };

function renderHostLobby(): void {
  const h = hostSes;
  if (!h || h.started) return;
  const humans = 1 + h.guests.length;
  const seats = Math.min(6, Math.max(lobbySettings.seats || 3, humans, 2));
  const lastOnline = loadHostSave();
  const rows = [`<li><b>${escapeHtml(h.hostName)}</b> <span class="sub">(host)</span></li>`]
    .concat(h.guests.map((g) => `<li>${escapeHtml(g.name)}${g.connected ? '' : ' <span class="sub">(reconnecting…)</span>'}</li>`))
    .join('');
  const sh = showModal(`<h2>Your room</h2>
    <div class="roomcode" id="oCode">${h.code}</div>
    <p class="sub" style="text-align:center">Friends choose “Join a game” and type this code.<br>Keep this screen open and in front — phones pause pages in the background.</p>
    <ul class="plist">${rows}</ul>
    ${loadedSave
      ? `<p class="loadedbox">Continuing a saved game: round ${loadedSave.state.round}, ${loadedSave.state.config.players.length} seats. Players take their old seats by name; open seats go to bots. <button id="oUnload" class="ghostbtn">Start fresh instead</button></p>`
      : `<div class="row"><label>Saved game</label><span><button id="oLoad">Load a file…</button>${lastOnline ? ' <button id="oLast">Continue my last game</button>' : ''}</span></div>`}
    <input type="file" id="oFile" accept="application/json,.json" hidden>
    <div class="row" ${loadedSave ? 'hidden' : ''}><label>Table size</label><select id="oSeats">${[2, 3, 4, 5, 6].map((n) => `<option value="${n}" ${n === seats ? 'selected' : ''} ${n < humans ? 'disabled' : ''}>${n} players</option>`).join('')}</select></div>
    <div class="row" ${loadedSave ? 'hidden' : ''}><label>Bots fill empty seats</label><select id="oLevel">${['easy', 'normal', 'hard', 'mixed'].map((l) => `<option value="${l}" ${l === lobbySettings.level ? 'selected' : ''}>${l[0].toUpperCase() + l.slice(1)}</option>`).join('')}</select></div>
    <div class="row" ${loadedSave ? 'hidden' : ''}><label>Goal points <span class="sub">(0 = endless)</span></label><input id="oGoal" type="number" min="0" step="50" value="${lobbySettings.goal}" style="width:90px"></div>
    <div class="row"><label>Turn timer <span class="sub">(guests)</span></label><select id="oTimer">${[[0, 'Off'], [30, '30 seconds'], [60, '60 seconds'], [90, '90 seconds'], [120, '2 minutes'], [180, '3 minutes']].map(([n, l]) => `<option value="${n}" ${n === lobbySettings.timer ? 'selected' : ''}>${l}</option>`).join('')}${[0, 30, 60, 90, 120, 180].includes(lobbySettings.timer) ? '' : `<option value="${lobbySettings.timer}" selected>${lobbySettings.timer} seconds</option>`}</select></div>
    <div class="foot"><button id="oClose" class="ghostbtn">Close room</button><button id="oStart" class="primary" ${h.guests.length ? '' : 'disabled'}>${h.guests.length ? 'Start game' : 'Waiting for friends…'}</button></div>`);
  const sync = () => {
    if (loadedSave) { lobbySettings.timer = Number(sh.querySelector<HTMLSelectElement>('#oTimer')!.value) || 0; return; }
    lobbySettings.seats = Number(sh.querySelector<HTMLSelectElement>('#oSeats')!.value);
    lobbySettings.level = sh.querySelector<HTMLSelectElement>('#oLevel')!.value;
    lobbySettings.goal = Math.max(0, Number(sh.querySelector<HTMLInputElement>('#oGoal')!.value) || 0);
    lobbySettings.timer = Number(sh.querySelector<HTMLSelectElement>('#oTimer')!.value) || 0;
  };
  for (const id of ['#oSeats', '#oLevel', '#oGoal', '#oTimer']) { const el = sh.querySelector<HTMLElement>(id); if (el) el.onchange = sync; }
  sh.querySelector<HTMLElement>('#oClose')!.onclick = () => { h.close(); hostSes = null; loadedSave = null; showOnline(); };
  const adopt = (sf: SaveFile) => { loadedSave = sf; lobbySettings.timer = sf.online?.timer ?? lobbySettings.timer; renderHostLobby(); };
  sh.querySelector<HTMLElement>('#oUnload')?.addEventListener('click', () => { loadedSave = null; renderHostLobby(); });
  const oFile = sh.querySelector<HTMLInputElement>('#oFile')!;
  sh.querySelector<HTMLElement>('#oLoad')?.addEventListener('click', () => oFile.click());
  oFile.onchange = async () => {
    const f = oFile.files?.[0];
    if (!f) return;
    const res = parseSaveFile(await f.text(), 'online');
    if (!res.ok) { toast(res.error, true); return; }
    adopt(res.file);
  };
  sh.querySelector<HTMLElement>('#oLast')?.addEventListener('click', () => {
    if (!lastOnline) return;
    adopt(makeSaveFile('online', normalizeState(lastOnline.state), { hostName: lastOnline.hostName, timer: lastOnline.timer, guests: lastOnline.guests.map((g) => ({ name: g.name, seat: g.seat })) }));
  });
  sh.querySelector<HTMLElement>('#oStart')!.onclick = () => {
    sync();
    if (loadedSave) { startOnlineGame(null, loadedSave); return; }
    startOnlineGame(buildOnlineConfig(h, Math.min(6, Math.max(lobbySettings.seats, humans, 2))));
  };
}

function buildOnlineConfig(h: HostSession, seats: number): Config {
  const cfg = defaultConfig();
  cfg.goal = lobbySettings.goal;
  const names = [h.hostName, ...h.guests.map((g) => g.name)];
  cfg.players = names.map((name, i) => ({ name, kind: 'human' as const, level: 'normal' as Level, color: PLAYER_COLORS[i] }));
  const pick = (): Level => (lobbySettings.level === 'mixed' ? (['easy', 'normal', 'hard'] as Level[])[Math.floor(Math.random() * 3)] : (lobbySettings.level as Level));
  let b = 0;
  while (cfg.players.length < seats) {
    const name = cleanName(BOT_NAMES[b++ % BOT_NAMES.length], cfg.players.map((p) => p.name));
    cfg.players.push({ name, kind: 'bot', level: pick(), color: PLAYER_COLORS[cfg.players.length] });
  }
  return cfg;
}

function startOnlineGame(cfg: Config | null, loaded?: SaveFile): void {
  const h = hostSes;
  if (!h) return;
  let seated: { state: GameState; seats: number[] } | null = null;
  if (loaded) {
    const r = seatPlayers(loaded, h.hostName, h.guests.map((g) => g.name));
    if (!r.ok) { toast(r.error, true); return; }
    seated = r;
  }
  h.start();
  if (seated) h.guests.forEach((g, i) => { g.seat = seated!.seats[i]; });
  role = 'host';
  hideModal();
  botToken++;
  clearRummyTimers();
  state = seated ? seated.state : newGame(cfg!, (Date.now() ^ (Math.random() * 0x7fffffff)) | 0);
  ui.human = 0;
  ui.spectate = false;
  ui.showHands = false;
  paused = false;
  viewKeys = null;
  holdSeats.clear();
  holdReason.clear();
  replacedSeats.clear();
  remoteQueue.length = 0;
  turnClock = null;
  clockKey = '';
  resetChat();
  if (seated) {
    // a loaded game picks up where it was saved: no deal, same hands
    loadedSave = null;
    h.perm = makePerm(52 * state.decksUsed);
    ui.dealing = false;
    ui.reveal = new Set();
    resetOrder(true);
    save();
    refresh();
    next();
    return;
  }
  save({ deal: true });
  void playDeal();
}

// ---- host: guests come and go
function hostHooks(): HostHooks {
  return {
    onLobby: () => renderHostLobby(),
    onAction: (seat, a) => onRemoteAction(seat, a),
    onDisconnect: (g) => {
      if (role !== 'host' || !state) return;
      holdSeats.add(g.seat);
      holdReason.set(g.seat, 'disconnected');
      hostSes?.sendHold(holdText());
      syncClock();
      refresh();
      showHostHold();
    },
    onRejoin: (g) => {
      if (role !== 'host' || !state || !hostSes) return;
      if (replacedSeats.has(g.seat)) { replacedSeats.delete(g.seat); state.config.players[g.seat].kind = 'human'; }
      holdSeats.delete(g.seat);
      holdReason.delete(g.seat);
      hostSes.sendView(g, viewFor(state, g.seat, hostSes.perm));
      hostSes.sendHold(holdSeats.size ? holdText() : null);
      if (!holdSeats.size && holdModalOpen) { holdModalOpen = false; hideModal(); }
      toast(`${g.name} reconnected.`);
      syncClock();
      broadcastClock();
      refresh();
      next();
    },
    onChat: (seat, name, text) => { addChat(seat, name, text); hostSes?.sendChat(seat, name, text); },
  };
}

let holdModalOpen = false;
const holdText = (): string =>
  [...holdSeats].map((s) => `${pname(s)} ${holdReason.get(s) === 'timeout' ? 'ran out of time' : 'disconnected'}`).join(' · ') + '. Waiting for the host to decide…';

function replaceWithBot(seat: number): void {
  if (!state || role !== 'host') return;
  const pc = state.config.players[seat];
  pc.kind = 'bot';
  pc.level = 'normal';
  replacedSeats.add(seat);
  holdSeats.delete(seat);
  holdReason.delete(seat);
  hostSes?.sendHold(holdSeats.size ? holdText() : null);
  toast(`${pc.name} is now a bot.`);
  if (!holdSeats.size && holdModalOpen) { holdModalOpen = false; hideModal(); }
  syncClock();
  refresh();
  next();
}

function showHostHold(): void {
  if (!holdSeats.size || !state) return;
  const rows = [...holdSeats].map((s) => {
    const late = holdReason.get(s) === 'timeout';
    return `${late ? `<button data-wait="${s}">Give ${escapeHtml(pname(s))} more time</button>` : ''}<button data-bot="${s}">Replace ${escapeHtml(pname(s))} with a bot</button>`;
  }).join('');
  const timedOut = [...holdSeats].some((s) => holdReason.get(s) === 'timeout');
  const sh = showModal(`<h2>${timedOut ? 'Out of time' : 'Player disconnected'}</h2>
    <p>${escapeHtml(holdText().replace('. Waiting for the host to decide…', ''))}. The table is paused.</p>
    <p class="sub">${timedOut ? 'Give them a fresh turn timer, or let a bot take over their seat.' : "If they come back with the same browser tab they'll get their seat back. Or let a bot take over now."}</p>
    <div class="menu">${rows}<button id="hWait" class="ghostbtn">Decide later</button></div>`);
  holdModalOpen = true;
  sh.querySelectorAll<HTMLElement>('[data-bot]').forEach((b) => { b.onclick = () => replaceWithBot(Number(b.dataset.bot)); });
  sh.querySelectorAll<HTMLElement>('[data-wait]').forEach((b) => { b.onclick = () => giveMoreTime(Number(b.dataset.wait)); });
  sh.querySelector<HTMLElement>('#hWait')!.onclick = () => { holdModalOpen = false; hideModal(); };
}

// ---- turn timer (host runs it for remote players; everyone sees the countdown)
function broadcastClock(): void {
  hostSes?.sendTimer(turnClock ? turnClock.seat : null, turnClock ? Math.max(0, turnClock.end - Date.now()) : 0);
}

function syncClock(): void {
  if (role !== 'host') return; // guests just display what the host tells them
  if (!state || !hostSes?.started || !lobbySettings.timer) { stopClock(); return; }
  const s = state;
  const seat = s.turn;
  if (s.phase !== 'turn' || s.lastCall || holdSeats.size || seat === 0 || s.config.players[seat].kind !== 'human') { stopClock(); return; }
  if (ui.dealing) return; // the clock starts once the deal animation is over
  const key = `${s.round}:${seat}:${s.discardCount}`;
  if (key === clockKey && turnClock) return; // same turn: keep the clock running
  window.clearTimeout(clockTimer);
  clockKey = key;
  const ms = lobbySettings.timer * 1000;
  turnClock = { seat, end: Date.now() + ms };
  broadcastClock();
  clockTimer = window.setTimeout(() => onTimeout(seat, key), ms);
  updateHud();
}

function stopClock(): void {
  window.clearTimeout(clockTimer);
  clockKey = '';
  if (turnClock) { turnClock = null; broadcastClock(); updateHud(); }
}

function onTimeout(seat: number, key: string): void {
  if (role !== 'host' || !state || key !== clockKey || holdSeats.has(seat)) return;
  holdSeats.add(seat);
  holdReason.set(seat, 'timeout');
  hostSes?.sendHold(holdText());
  stopClock();
  refresh();
  showHostHold();
}

function giveMoreTime(seat: number): void {
  holdSeats.delete(seat);
  holdReason.delete(seat);
  hostSes?.sendHold(holdSeats.size ? holdText() : null);
  if (!holdSeats.size && holdModalOpen) { holdModalOpen = false; hideModal(); }
  clockKey = '';
  syncClock();
  refresh();
  next();
}

window.setInterval(() => { if (turnClock && state) updateHud(); }, 1000);

function onRemoteAction(seat: number, a: Action): void {
  if (role !== 'host' || !state) return;
  if (a.type === 'endLastCall') return; // only the host's timer ends a last call
  if (holdSeats.size) { hostSes?.sendError(seat, 'The table is paused while a player reconnects.'); return; }
  if ('player' in a) (a as { player: number }).player = seat; // the connection decides who is acting
  if (ui.dealing) { remoteQueue.push([seat, a]); return; }
  applyRemote(seat, a);
}

function applyRemote(seat: number, a: Action): void {
  if (!state) return;
  const res = applyAction(state, a);
  if (!res.ok) { hostSes?.sendError(seat, res.error); return; }
  if (a.type === 'rummy') { pauseUntil = Date.now() + 900 * speedMul(); sayPlayer(seat, 'has_called_rummy', 'rummy_called'); toast(`${pname(seat)} called Rummy!`); }
  save();
  refresh();
  next();
}

function flushRemote(): void {
  while (remoteQueue.length) { const [s, a] = remoteQueue.shift()!; applyRemote(s, a); }
}

// ---- host: pick a saved online game back up after a refresh
function showResumeHost(hs: HostSave): void {
  const names = hs.state.config.players.map((p) => p.name).join(', ');
  const sh = showModal(`<h2>Resume your online game?</h2>
    <p>You were hosting room <b>${escapeHtml(hs.code)}</b> (round ${hs.state.round}) with ${escapeHtml(names)}.</p>
    <p class="sub">Friends who still have the game open will drop back into their seats on their own.</p>
    <div class="foot"><button id="rhDel" class="ghostbtn">Discard it</button><button id="rhNo" class="ghostbtn">Not now</button><button id="rhGo" class="primary">Resume game</button></div>`);
  sh.querySelector<HTMLElement>('#rhDel')!.onclick = () => { forgetHostSave(); const sv = loadSave(); if (sv) { resume(sv); showMenu(); } else showSettings(); };
  sh.querySelector<HTMLElement>('#rhNo')!.onclick = () => {
    const saved = loadSave();
    if (saved) { resume(saved); showMenu(); } else showSettings();
  };
  sh.querySelector<HTMLElement>('#rhGo')!.onclick = () => { void resumeHost(hs); };
}

async function resumeHost(hs: HostSave): Promise<void> {
  showModal('<h2>Reopening your room…</h2><p class="sub">Reclaiming your room code. This can take up to 40 seconds.</p>');
  try {
    const ep = await hostEndpoint(transportKind(), hs.code);
    const h = new HostSession(ep, hs.hostName, hostHooks());
    h.restore(hs.guests, hs.perm);
    hostSes = h;
    ep.onIncoming?.((info) => toast(info));
    void keepAwake();
    lobbySettings.timer = hs.timer;
    role = 'host';
    botToken++;
    clearRummyTimers();
    state = hs.state;
    ui.human = 0;
    ui.spectate = false;
    ui.showHands = false;
    ui.dealing = false;
    ui.reveal = new Set();
    ui.selected.clear();
    paused = false;
    viewKeys = null;
    remoteQueue.length = 0;
    turnClock = null;
    clockKey = '';
    resetChat();
    replacedSeats.clear();
    hs.replaced.forEach((s) => replacedSeats.add(s));
    holdSeats.clear();
    holdReason.clear();
    for (const g of h.guests) {
      if (state.config.players[g.seat]?.kind === 'human') { holdSeats.add(g.seat); holdReason.set(g.seat, 'disconnected'); }
    }
    resetOrder(true);
    persistHost();
    hideModal();
    refresh();
    next();
    if (ep.code !== hs.code) {
      showModal(`<h2>New room code</h2><p>The old code <b>${escapeHtml(hs.code)}</b> was still taken, so your room is now <b>${escapeHtml(ep.code)}</b>.</p><p class="sub">Tell your friends the new code — they'll need to join again with it.</p><div class="foot"><button class="primary" id="ncOk">OK</button></div>`)
        .querySelector<HTMLElement>('#ncOk')!.onclick = () => { hideModal(); showHostHold(); };
    } else showHostHold();
  } catch (e) {
    const sh = showModal(`<h2>Couldn't reopen the room</h2><p class="err">${escapeHtml((e as Error).message)}</p><div class="foot"><button id="rhDrop" class="ghostbtn">Forget this game</button><button id="rhTry" class="primary">Try again</button></div>`);
    sh.querySelector<HTMLElement>('#rhTry')!.onclick = () => { void resumeHost(hs); };
    sh.querySelector<HTMLElement>('#rhDrop')!.onclick = () => { forgetHostSave(); showMenu(); };
  }
}

// ---- guest: joining and following the host's views
function showJoinForm(error = '', code = '', name = savedName()): void {
  const sh = showModal(`<h2>Join a game</h2>
    ${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
    <div class="row"><label>Room code</label><input id="oCodeIn" maxlength="8" value="${escapeHtml(code)}" placeholder="ABCDE" style="text-transform:uppercase;width:120px"></div>
    <div class="row"><label>Your name</label><input id="oName" maxlength="14" value="${escapeHtml(name)}" placeholder="Your name"></div>
    <div class="foot"><button id="oBack" class="ghostbtn">Back</button><button id="oGo" class="primary">Join</button></div>`);
  sh.querySelector<HTMLElement>('#oBack')!.onclick = () => showOnline();
  sh.querySelector<HTMLElement>('#oGo')!.onclick = () => {
    const c = normalizeCode(sh.querySelector<HTMLInputElement>('#oCodeIn')!.value);
    const n = sh.querySelector<HTMLInputElement>('#oName')!.value.trim();
    if (c.length < 4) { showJoinForm('Type the room code the host gave you.', c, n); return; }
    lsSet('brummy.name', n);
    void joinGame(c, n);
  };
}

function guestHooks(code: string, name: string): GuestHooks {
  return {
    onLobby: (l) => renderGuestLobby(l),
    onView: (v, deal) => applyView(v, deal),
    onError: (m) => toast(m, true),
    onHold: (text) => {
      guestHold = text;
      if (text) { showModal(`<h2>Please wait</h2><p>${escapeHtml(text)}</p>`); holdModalOpen = true; }
      else if (holdModalOpen) { holdModalOpen = false; hideModal(); }
      refresh();
    },
    onChat: (seat, who, text) => addChat(seat, who, text),
    onTimer: (seat, ms) => { turnClock = seat === null ? null : { seat, end: Date.now() + ms }; if (state) updateHud(); },
    onClosed: (reason, lost) => {
      if (lost) { void reconnectGuest(code, name); return; }
      const sh = showModal(`<h2>Disconnected</h2><p>${escapeHtml(reason)}</p><div class="foot"><button class="primary" id="dOk">OK</button></div>`);
      sh.querySelector<HTMLElement>('#dOk')!.onclick = () => { forgetRoom(); location.reload(); };
    },
  };
}

/** The link to the host dropped (maybe the host refreshed): keep knocking so the seat is waiting when they're back. */
let reconnecting = false;
async function reconnectGuest(startCode: string, name: string): Promise<void> {
  if (reconnecting) return;
  let code = startCode;
  reconnecting = true;
  guestHold = null;
  holdModalOpen = false;
  const stop = () => { reconnecting = false; forgetRoom(); location.reload(); };
  const sh = showModal(`<h2>Reconnecting…</h2><p class="sub" id="rcStatus">Lost the link to the host. If they refreshed or their phone woke up, you'll drop straight back in.</p>
    <p class="sub">Did the host get a new room code? Type it here — you'll keep your seat.</p>
    <div class="row"><input id="rcCode" maxlength="8" placeholder="NEW CODE" style="text-transform:uppercase;width:120px"><button id="rcSet">Use this code</button></div>
    <div class="foot"><button id="rcLeave" class="ghostbtn">Give up</button></div>`);
  sh.querySelector<HTMLElement>('#rcLeave')!.onclick = stop;
  sh.querySelector<HTMLElement>('#rcSet')!.onclick = () => {
    const c = normalizeCode(sh.querySelector<HTMLInputElement>('#rcCode')!.value);
    if (c.length < 4) return;
    code = c;
    guestRoom = c;
    try { sessionStorage.setItem(ROOM_KEY, JSON.stringify({ code: c, name })); } catch { /* ignore */ }
    const el = modal.querySelector('#rcStatus'); if (el) el.textContent = `Trying room ${c}…`;
  };
  const say = (s: string) => { const el = modal.querySelector('#rcStatus'); if (el) el.textContent = s; };
  const until = Date.now() + 5 * 60 * 1000;
  while (reconnecting && Date.now() < until) {
    try {
      joinWaitOpen = true;
      guestSes = await GuestSession.connect(transportKind(), code, name, myToken(), guestHooks(code, name), say);
      reconnecting = false;
      return; // the host sends our view next, which closes this popup
    } catch (e) {
      joinWaitOpen = false;
      const msg = (e as Error).message;
      if (/already started|full/i.test(msg)) break; // the host started over: our seat is gone
      say('Still looking for the host… ' + msg);
      await new Promise((r) => setTimeout(r, 3500));
    }
  }
  if (!reconnecting) return;
  reconnecting = false;
  const sh2 = showModal('<h2>Disconnected</h2><p>Could not get back into that game.</p><div class="foot"><button class="primary" id="dOk">OK</button></div>');
  sh2.querySelector<HTMLElement>('#dOk')!.onclick = () => { forgetRoom(); location.reload(); };
}

let guestLobbyOpen = false;
let joinWaitOpen = false;
async function joinGame(code: string, name: string): Promise<void> {
  joinWaitOpen = true;
  const wait = showModal('<h2>Connecting…</h2><p class="sub" id="cStatus">Looking for that room.</p>');
  const setStatus = (s: string) => { const el = wait.querySelector('#cStatus'); if (el) el.textContent = s; };
  try {
    guestSes = await GuestSession.connect(transportKind(), code, name, myToken(), guestHooks(code, name), setStatus);
  } catch (e) { joinWaitOpen = false; forgetRoom(); showJoinForm((e as Error).message, code, name); return; }
  botToken++;
  clearRummyTimers();
  resetChat();
  turnClock = null;
  void keepAwake();
  role = 'guest';
  guestRoom = code;
  try { sessionStorage.setItem(ROOM_KEY, JSON.stringify({ code, name })); } catch { /* ignore */ }
}

function renderGuestLobby(l: LobbyInfo): void {
  if (state && role === 'guest' && viewKeys) return; // already in the game
  guestLobbyOpen = true;
  const rows = [`<li><b>${escapeHtml(l.hostName)}</b> <span class="sub">(host)</span></li>`]
    .concat(l.players.map((p, i) => `<li>${escapeHtml(p.name)}${i === l.you ? ' <span class="sub">(you)</span>' : ''}</li>`)).join('');
  const sh = showModal(`<h2>${l.started ? 'Starting…' : 'Waiting for the host'}</h2><ul class="plist">${rows}</ul>
    <p class="sub">The game begins when the host presses Start.</p>
    <div class="foot"><button id="oLeave" class="ghostbtn">Leave</button></div>`);
  sh.querySelector<HTMLElement>('#oLeave')!.onclick = () => { guestSes?.leave(); forgetRoom(); location.reload(); };
}

function applyView(v: PlayerView, deal: boolean): void {
  if (ui.dealing) { heldView = { v, deal }; return; } // let the deal animation finish first
  const prev = state;
  const sameRound = !!prev && viewKeys !== null && prev.round === v.state.round && !deal;
  state = v.state;
  viewKeys = { keys: v.keys, keyBase: v.keyBase };
  ui.human = v.seat;
  ui.spectate = false;
  ui.showHands = false;
  if (guestLobbyOpen || joinWaitOpen) { guestLobbyOpen = false; joinWaitOpen = false; hideModal(); }
  if (sameRound && prev) {
    if (state.log.slice(prev.log.length).some((l) => /called Rummy/.test(l)) && state.last?.type === 'rummy') sayPlayer(state.last.player, 'has_called_rummy', 'rummy_called');
    for (const line of state.log.slice(prev.log.length).filter((l) => /Rummy|floating|Last call|swapped/.test(l)).slice(-2)) toast(line);
  }
  if (deal) { roundModalDismissed = false; hideModal(); void playDeal(); return; }
  if (!sameRound) { resetOrder(true); ui.dealing = false; ui.reveal = new Set(); }
  refresh();
  next();
}

// ---- status / leaving
function showOnlineStatus(): void {
  if (role === 'guest') {
    const sh = showModal(`<h2>Online game</h2><p class="sub">You are connected to the host's table.</p>
      <div class="foot"><button id="oBack" class="ghostbtn">Back</button><button id="oLeave">Leave game</button></div>`);
    sh.querySelector<HTMLElement>('#oBack')!.onclick = () => showMenu();
    sh.querySelector<HTMLElement>('#oLeave')!.onclick = () => { guestSes?.leave(); forgetRoom(); location.reload(); };
    return;
  }
  const h = hostSes;
  if (!h || !state) return;
  const rows = state.config.players.map((p, i) => {
    const g = h.guestAt(i);
    const status = i === 0 ? 'host' : p.kind === 'bot' ? (replacedSeats.has(i) ? 'bot (replaced a player)' : 'bot') : g?.connected ? 'connected' : 'disconnected';
    return `<li>${escapeHtml(p.name)} <span class="sub">— ${status}</span>${holdSeats.has(i) ? ` <button data-bot="${i}">Replace with bot</button>` : ''}</li>`;
  }).join('');
  const sh = showModal(`<h2>Online game</h2><div class="roomcode">${h.code}</div><ul class="plist">${rows}</ul>
    <div class="foot"><button id="oBack" class="ghostbtn">Back</button><button id="oEnd">End online game</button></div>`);
  sh.querySelectorAll<HTMLElement>('[data-bot]').forEach((b) => { b.onclick = () => { replaceWithBot(Number(b.dataset.bot)); showOnlineStatus(); }; });
  sh.querySelector<HTMLElement>('#oBack')!.onclick = () => showMenu();
  sh.querySelector<HTMLElement>('#oEnd')!.onclick = () => endOnline();
}

/** The host ends the online session; everyone else is disconnected and bots take the other seats. */
function endOnline(): void {
  if (role !== 'host' || !state) return;
  hostSes?.close();
  hostSes = null;
  forgetHostSave();
  role = 'solo';
  resetChat();
  stopClock();
  holdReason.clear();
  state.config.players.forEach((p, i) => { if (i !== 0 && p.kind === 'human') p.kind = 'bot'; });
  holdSeats.clear();
  replacedSeats.clear();
  remoteQueue.length = 0;
  hideModal();
  save();
  refresh();
  next();
}

// ---------------------------------------------------------------- splash
{
  const splash = document.getElementById('splash');
  const params = new URLSearchParams(location.search);
  if (splash) {
    const close = () => { splash.classList.add('gone'); window.setTimeout(() => splash.remove(), 500); };
    // automated tests (and ?nosplash) go straight to the game
    if (params.has('nosplash') || navigator.webdriver) splash.remove();
    else {
      const go = document.getElementById('splashGo')!;
      if (window.matchMedia('(pointer: fine)').matches) go.textContent = 'Click to play';
      go.addEventListener('click', () => { unlockAudio(); preload(); close(); });
    }
  }
}

// ---------------------------------------------------------------- install as an app (PWA)
interface InstallPromptEvent extends Event { prompt(): Promise<void> }
let installPrompt: InstallPromptEvent | null = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e as InstallPromptEvent; });
window.addEventListener('appinstalled', () => { installPrompt = null; });
// the service worker lets the installed app start (and play solo) with no connection after the first visit
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => { /* not available here: the app works without it */ }); });
}

// ---------------------------------------------------------------- boot
window.requestAnimationFrame(() => {
  const saved = loadSave();
  let room: { code: string; name: string } | null = null;
  try { room = JSON.parse(sessionStorage.getItem(ROOM_KEY) || 'null'); } catch { /* ignore */ }
  if (room && room.code) {
    // this tab was in someone else's room: go straight back to it
    void joinGame(room.code, room.name || savedName());
  } else if (loadHostSave()) {
    showResumeHost(loadHostSave()!);
  } else if (saved) {
    resume(saved);
    showMenu();
  } else {
    // draw an empty table behind the first settings dialog
    showSettings();
  }
});

// handy for debugging from the console
(window as unknown as { brummy: unknown }).brummy = { get state() { return state; }, get role() { return role; }, get hold() { return [...holdSeats]; }, isWildCard, enumeratePlays, refresh: () => refresh(), say: sayPlayer };
