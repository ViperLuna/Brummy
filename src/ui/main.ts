import '../styles.css';
import { botNextAction, botRummyAction } from '../engine/bot';
import { cardName, isWildCard, rankLabel } from '../engine/cards';
import { applyAction, canTakeDiscard, isYou, newGame, poss, rummyOptions, startRound, swapOptions } from '../engine/game';
import type { RummyOption } from '../engine/game';
import { layoffOptions, newMeldOptions } from '../engine/melds';
import { enumeratePlays } from '../engine/plays';
import { PLAYER_COLORS, defaultConfig } from '../engine/types';
import type { Action, Config, GameState, Level } from '../engine/types';
import { RULES_HTML } from './rules';
import { Scene, escapeHtml } from './render';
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

const prefs: Prefs = (() => {
  try { return { speed: 'normal', sort: 'suit', config: null, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; }
  catch { return { speed: 'normal', sort: 'suit', config: null }; }
})();
const savePrefs = () => localStorage.setItem(PREF_KEY, JSON.stringify(prefs));

const scene = new Scene(tableEl, $('cards'), $('world'), $('zones'), $('ghosts'));
const btnFit = $<HTMLButtonElement>('btnFit');
let state: GameState | null = null;
const ui: UIState = {
  selected: new Set(), sort: prefs.sort, customOrder: [], drag: null, human: 0, spectate: false, showHands: false, reveal: new Set(), dealing: false,
  hoverFrom: null, hoverBad: false, droppable: new Set(), swappable: new Set(), mustPlay: null, canDraw: false, rummy: new Set(),
  cam: { zoom: 1, px: 0, py: 0 },
};
let botToken = 0;
let pendingTake: number | null = null;
let paused = false;
let roundModalDismissed = false;
let lastPointerType = 'mouse';

let resizeTimer = 0;
const speedMul = () => (prefs.speed === 'fast' ? 0.55 : prefs.speed === 'slow' ? 1.6 : 1);
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
const isHumanTurn = () => !!state && !ui.spectate && state.phase === 'turn' && !state.lastCall && state.turn === ui.human && !ui.dealing;
const isBotSeat = (p: number) => state!.config.players[p].kind === 'bot';
const pname = (p: number) => state!.config.players[p].name;

// ---------------------------------------------------------------- persistence
function save(): void {
  if (!state) return;
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch { /* storage full or blocked */ }
}
function loadSave(): GameState | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as GameState;
    if (!(s && s.version === 1 && s.config && Array.isArray(s.hands))) return null;
    s.pickedTop ??= null; // saves from before these fields existed
    s.discardInfo ??= {};
    s.discardCount ??= 0;
    s.rummyOpen ??= [];
    s.lastCall ??= null;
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
function refresh(opts: Parameters<Scene['render']>[2] = {}): void {
  if (!state) return;
  const s = state;
  document.documentElement.style.setProperty('--dur', 0.6 * speedMul() + 's');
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
  scene.render(s, ui, opts);
  announceRummy(ro);
  scanBotRummy();
  scheduleLastCall();
  btnFit.hidden = ui.cam.zoom < 1.02;
  updateHud();
  updateStatus();
  updateButtons();
}

function updateHud(): void {
  const s = state!;
  const goal = s.config.goal === 0 ? 'Many Points (endless)' : `First to ${s.config.goal}`;
  hudEl.innerHTML =
    `<span class="chip rd">Round ${s.round}</span>` +
    `<span class="chip wildchip">Wild: ${ui.dealing && !ui.reveal.has(s.dealOrder[s.dealOrder.length - 1].card) ? '?' : rankLabel(s.wildRank) + 's'}</span>` +
    `<span class="chip">${escapeHtml(pname(s.dealer))} dealt</span>` +
    `<span class="chip">${goal}</span>`;
}

function updateStatus(msg?: string): void {
  updateStatusBase(msg);
  if (ui.rummy.size && state!.phase === 'turn') statusEl.innerHTML += ' <span class="rm"><b>Rummy available!</b></span>';
}

function updateStatusBase(msg?: string): void {
  const s = state!;
  if (msg) { statusEl.innerHTML = msg; return; }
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
    btnMeld.textContent = s.gameWinner !== null ? 'Results' : 'Next round';
    btnMeld.disabled = ui.dealing;
    btnDiscard.hidden = true;
    btnClear.hidden = true;
    btnRummy.hidden = true;
    return;
  }
  btnDiscard.hidden = false;
  btnClear.hidden = false;
  btnMeld.textContent = 'Lay down';
  btnMeld.disabled = !(mine && s.turnPhase === 'play' && ui.selected.size > 0);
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
  ui.selected.clear();
  const wildCard = s.dealOrder[s.dealOrder.length - 1].card;
  // Everyone's first card is dealt face-up; the dealer's last card stays hidden until the wild reveal.
  ui.reveal = new Set(s.firstCards.filter((c) => c !== wildCard));
  roundModalDismissed = false;
  refresh({ allOnPile: true, pileAt: s.dealer });
  btnSkip.hidden = false;
  await sleep(60);
  if (tok !== botToken) return;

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
  refresh({ delays, holdRest: true, pileAt: s.dealer });

  let skipped = await dealWait(revealAt);
  if (tok !== botToken) { btnSkip.hidden = true; return; }
  if (!skipped) {
    ui.reveal.add(wildCard); // flip the dealer's last card: its rank is wild
    refresh({ holdRest: true, pileAt: s.dealer });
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
    tableEl.classList.add('noanim');
    ui.reveal = new Set();
    ui.dealing = false;
    refresh();
    window.setTimeout(() => tableEl.classList.remove('noanim'), 80);
  } else {
    ui.reveal = new Set();
    ui.dealing = false;
    refresh();
  }
  await sleep((skipped ? 150 : 700) * mul);
  if (tok !== botToken) return;
  next();
}

// ---------------------------------------------------------------- turn driver
function next(): void {
  if (!state) return;
  if (state.lastCall) return; // the last-call timer decides what happens next
  if (state.phase === 'roundOver') {
    window.setTimeout(() => { if (state && state.phase === 'roundOver' && !roundModalDismissed) showRoundSummary(); }, 1200 * speedMul());
    return;
  }
  if (isBotSeat(state.turn)) void botLoop(++botToken);
}

async function botLoop(tok: number): Promise<void> {
  while (tok === botToken && state && state.phase === 'turn' && !state.lastCall && isBotSeat(state.turn) && !ui.dealing) {
    refresh();
    while (paused && tok === botToken) await sleep(120);
    await sleep(420 * speedMul());
    while (paused && tok === botToken) await sleep(120);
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

function act(a: Action): boolean {
  if (!state) return false;
  const res = applyAction(state, a);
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
  if (!s || !s.lastCall || s.phase !== 'turn' || ui.dealing) {
    if (lastCallTimer !== undefined && (!s || !s.lastCall)) { window.clearTimeout(lastCallTimer); lastCallTimer = undefined; }
    return;
  }
  if (lastCallTimer !== undefined) return;
  const fire = (): void => {
    lastCallTimer = undefined;
    if (!state || !state.lastCall) return;
    if (paused) { lastCallTimer = window.setTimeout(fire, 250); return; }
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
  const wasLastCall = !!state.lastCall;
  const res = applyAction(state, { type: 'rummy', player, cardId: o.cardId, meldId: o.meldId, optionKey: o.optionKey });
  if (!res.ok) { toast(res.error, true); refresh(); return false; }
  pauseUntil = Date.now() + 900 * speedMul();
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
      if (paused) { rummyTimers.set(i, window.setTimeout(fire, 250)); return; }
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
    tableEl.classList.add('noanim');
    scheduleCam();
    return;
  }
  if (dragCand && pts.size === 1) {
    if (!ui.drag && Math.hypot(p.x - dragCand.startX, p.y - dragCand.startY) > 8) {
      // first real movement: switch to "my own order", seeded from what's on screen right now
      if (ui.sort !== 'custom') ui.customOrder = scene.displayedHand(state!, ui);
      ui.sort = 'custom';
      ui.drag = { id: dragCand.id, x: p.x, y: p.y };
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
    tableEl.classList.add('noanim');
    scheduleCam();
  }
});
const endPtr = (e: PointerEvent) => {
  pts.delete(e.pointerId);
  if (ui.drag) {
    ui.drag = null;
    saveOrder();
    if (state) refresh();
  }
  dragCand = null;
  if (pts.size < 2) pinchDist = 0;
  if (pts.size === 0) {
    gesture = null;
    window.setTimeout(() => { suppressClick = false; tableEl.classList.remove('noanim'); }, 60);
  }
};
window.addEventListener('pointerup', endPtr);
window.addEventListener('pointercancel', endPtr);
tableEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  const p = localPt(e);
  zoomAt(Math.exp(-e.deltaY * 0.0016), p.x, p.y);
  tableEl.classList.add('noanim');
  scheduleCam();
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => tableEl.classList.remove('noanim'), 150);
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
  if (state.phase === 'roundOver') { if (state.gameWinner !== null) showRoundSummary(); else nextRound(); return; }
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

new ResizeObserver(() => {
  tableEl.classList.add('noanim');
  if (state) refresh();
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => tableEl.classList.remove('noanim'), 150);
}).observe(tableEl);

// ---------------------------------------------------------------- game flow
function nextRound(): void {
  if (!state) return;
  hideModal();
  startRound(state);
  save();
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
      ${gw !== null ? '<button id="mNew">New game</button><button id="mKeep" class="primary">Keep playing (Many Points)</button>' : '<button id="mNext" class="primary">Deal next round</button>'}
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
      <button id="mNew">New game…</button>
      <button id="mRules">How to play</button>
      <button id="mExport" ${hasGame ? '' : 'disabled'}>Export save file</button>
      <button id="mImport">Import save file</button>
    </div>
    <div class="row" style="margin-top:14px"><label>Animation speed</label>
      <select id="mSpeed"><option value="fast">Fast</option><option value="normal">Normal</option><option value="slow">Slow</option></select></div>
    <p class="sub">Your game saves automatically in this browser, including "Many Points" totals. Export a save file to move it to another device.</p>
    <input type="file" id="mFile" accept="application/json,.json" hidden>`);
  const speed = sh.querySelector<HTMLSelectElement>('#mSpeed')!;
  speed.value = prefs.speed;
  speed.onchange = () => { prefs.speed = speed.value as Prefs['speed']; savePrefs(); if (state) refresh(); };
  sh.querySelector<HTMLElement>('#mResume')?.addEventListener('click', () => { hideModal(); if (state?.phase === 'roundOver' && !roundModalDismissed) showRoundSummary(); });
  sh.querySelector<HTMLElement>('#mContinue')?.addEventListener('click', () => { const s = loadSave(); if (s) resume(s); });
  sh.querySelector<HTMLElement>('#mNew')!.onclick = () => showSettings();
  sh.querySelector<HTMLElement>('#mRules')!.onclick = () => showRules();
  sh.querySelector<HTMLElement>('#mExport')!.onclick = () => {
    if (!state) return;
    const blob = new Blob([JSON.stringify(state)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `beast-rummy-save-round${state.round}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const file = sh.querySelector<HTMLInputElement>('#mFile')!;
  sh.querySelector<HTMLElement>('#mImport')!.onclick = () => file.click();
  file.onchange = async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      const s = JSON.parse(await f.text()) as GameState;
      if (s.version !== 1 || !s.config || !Array.isArray(s.hands)) throw new Error('bad file');
      s.pickedTop ??= null;
      s.discardInfo ??= {};
      s.discardCount ??= 0;
      s.rummyOpen ??= [];
      s.lastCall ??= null;
      state = s;
      save();
      resume(s);
      toast('Save loaded.');
    } catch { toast("That doesn't look like a Beast Rummy save file.", true); }
  };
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

// ---------------------------------------------------------------- boot
window.requestAnimationFrame(() => {
  const saved = loadSave();
  if (saved) {
    resume(saved);
    showMenu();
  } else {
    // draw an empty table behind the first settings dialog
    showSettings();
  }
});

// handy for debugging from the console
(window as unknown as { brummy: unknown }).brummy = { get state() { return state; }, isWildCard, enumeratePlays, refresh: () => refresh() };
