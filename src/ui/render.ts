import { SUITS, cardRank, cardSuit, cyc, isRedSuit, isWildCard, rankLabel } from '../engine/cards';
import { isLockedWild, runSlotRank } from '../engine/melds';
import type { GameState, Meld } from '../engine/types';

export interface UIState {
  selected: Set<number>;
  sort: 'suit' | 'rank' | 'custom';
  /** the human's own card order (local only, never part of the game state) */
  customOrder: number[];
  /** card currently being dragged within the hand, at screen coords */
  drag: { id: number; x: number; y: number } | null;
  human: number;
  /** watching an all-bot game: nobody holds a hand */
  spectate: boolean;
  /** spectators can choose to see every hand */
  showHands: boolean;
  /** while dealing, cards in this set show face-up for everyone */
  reveal: Set<number>;
  dealing: boolean;
  /** false during a deal until the dealer's last card has fully flipped: only then do wild cards get the gold skin */
  wildShown: boolean;
  /** discard index being hovered (for the take-range highlight) */
  hoverFrom: number | null;
  hoverBad: boolean;
  /** melds the current selection could be added to */
  droppable: Set<number>;
  /** "meldId:slot" of wilds the human could swap right now */
  swappable: Set<string>;
  mustPlay: number | null;
  canDraw: boolean;
  /** discard-fan cards the human could call Rummy on right now */
  rummy: Set<number>;
  /** zoom is relative to the fitted view (1 = whole table visible) */
  cam: { zoom: number; px: number; py: number };
}

export interface ZoneInfo {
  zone: 'draw' | 'discard' | 'hand' | 'meld';
  owner?: number;
  index?: number;
  meldId?: number;
  slot?: number;
}

/**
 * The number the narrator (and the table) calls a seat: the seats after the host are Player 1, 2, 3 ... in
 * order, and the host (seat 0) is the last number, equal to how many players are in the game.
 * Every device uses the same numbers.
 */
export function playerNo(playerCount: number, seat: number): number { return seat === 0 ? playerCount : seat; }

export interface RenderOpts {
  delays?: Map<number, number>;
  /** put every card on the deck (start of a deal) */
  allOnPile?: boolean;
  /** the deck sits at this player's seat while dealing */
  pileAt?: number;
  /** online play: current card id (real or hidden alias) -> stable per-card key */
  keys?: Record<number, number>;
  /** online play: first key; real card ids are < keyBase, hidden aliases are >= keyBase */
  keyBase?: number;
  /** only the undealt cards (draw pile + the card that will be turned up) stay on the deck */
  holdRest?: boolean;
  /** the draw pile has slid to its spot; the future discard still sits on top of it */
  holdDiscard?: boolean;
  /** riffle shuffle pose for the deck at the start of a deal: halves apart, then bridging together */
  shuffle?: 'split' | 'bridge';
}

export interface Rect { x: number; y: number; w: number; h: number }
interface Pose { x: number; y: number; rot: number; scale: number; z: number; zone: string; info: ZoneInfo; opacity?: number; screen?: boolean }

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export class Scene {
  cardEls = new Map<number, HTMLElement>();
  zoneOf = new Map<number, ZoneInfo>();
  private prevZone = new Map<number, string>();
  private prevStamp = '';
  private shuffleDelay = new Map<number, number>();
  CW = 60;
  CH = 84;
  meldRects = new Map<number, Rect>();
  /** per-player bounding box of everything in their area (world units), used for tap-to-focus */
  areas = new Map<number, Rect>();
  discardX = 0;
  /** screen-space layout of the human's hand, for working out where a dragged card would land */
  handLayout = { x0: 0, step: 0, m: 0 };

  constructor(
    private table: HTMLElement,
    private cardsLayer: HTMLElement,
    private worldEl: HTMLElement,
    private zonesLayer: HTMLElement,
    private ghostLayer: HTMLElement,
  ) {}

  /** Last computed camera geometry, used by the input code for pan / zoom clamping. */
  view = { fit: 1, worldW: 1, worldH: 1, viewH: 1, W: 1 };

  /** One element per physical card, keyed by base..base+count-1 (solo: the card id itself). */
  private ensureCards(base: number, count: number): void {
    for (const [key, el] of this.cardEls) if (key < base || key >= base + count) { el.remove(); this.cardEls.delete(key); }
    for (let key = base; key < base + count; key++) {
      if (this.cardEls.has(key)) continue;
      const el = document.createElement('div');
      el.className = 'card';
      el.dataset.id = String(key);
      el.innerHTML = `<div class="flip"><div class="face"><span class="corner tl"></span><span class="pip"></span><span class="corner br"></span><span class="tag"></span></div><div class="back"></div></div>`;
      if (base === 0) this.setFace(el, key); // solo: the element is that card
      this.cardsLayer.appendChild(el);
      this.cardEls.set(key, el);
    }
  }

  /** Paint a card's face (ranks and suits) onto its element. */
  private setFace(el: HTMLElement, id: number): void {
    const r = cardRank(id);
    const s = cardSuit(id);
    const corner = `${rankLabel(r)}<br>${SUITS[s]}`;
    el.classList.toggle('red', isRedSuit(s));
    (el.querySelector('.tl') as HTMLElement).innerHTML = corner;
    (el.querySelector('.br') as HTMLElement).innerHTML = corner;
    (el.querySelector('.pip') as HTMLElement).textContent = SUITS[s];
    el.dataset.face = String(id);
  }

  private sortedHand(s: GameState, p: number, ui: UIState): number[] {
    const hand = s.hands[p].slice();
    const w = (id: number) => (isWildCard(id, s.wildRank) ? 0 : 1);
    if (ui.sort === 'custom') {
      // your own order; cards you've just drawn join at the right-hand end
      const pos = new Map(ui.customOrder.map((id, i) => [id, i] as const));
      const known = hand.filter((id) => pos.has(id)).sort((a, b) => pos.get(a)! - pos.get(b)!);
      const fresh = hand.filter((id) => !pos.has(id));
      return [...known, ...fresh];
    }
    if (ui.sort === 'suit') hand.sort((a, b) => w(a) - w(b) || cardSuit(a) - cardSuit(b) || cardRank(a) - cardRank(b) || a - b);
    else hand.sort((a, b) => w(a) - w(b) || cardRank(a) - cardRank(b) || cardSuit(a) - cardSuit(b) || a - b);
    return hand;
  }

  /** The human's hand in the order it is currently displayed. */
  displayedHand(s: GameState, ui: UIState): number[] {
    return this.sortedHand(s, ui.human, ui);
  }

  /** Lay out melds (plus ghost copies for contributors) inside a field rectangle. */
  private packField(items: { key: string; n: number }[], rect: Rect, maxScale: number, minScale: number) {
    const { CW, CH } = this;
    const gap = 10;
    let scale = maxScale;
    let result: Map<string, Rect & { step: number }> = new Map();
    for (; scale >= minScale - 1e-6; scale -= 0.03) {
      result = new Map();
      let x = rect.x;
      let y = rect.y;
      const rowH = CH * scale;
      let ok = true;
      for (const it of items) {
        const cw = CW * scale;
        let step = Math.max(cw * 0.34, 8);
        let w = cw + (it.n - 1) * step;
        if (w > rect.w) { step = it.n > 1 ? Math.max(5, (rect.w - cw) / (it.n - 1)) : step; w = cw + (it.n - 1) * step; }
        if (x + w > rect.x + rect.w + 0.5 && x > rect.x) { x = rect.x; y += rowH + gap; }
        result.set(it.key, { x, y, w, h: rowH, step });
        x += w + gap + 6;
      }
      if (y + rowH <= rect.y + rect.h + 0.5) ok = true; else ok = false;
      if (ok) break;
    }
    return { scale: Math.max(scale, minScale), map: result };
  }

  render(s: GameState, ui: UIState, opts: RenderOpts = {}): void {
    const SW = this.table.clientWidth;
    const SH = this.table.clientHeight;
    if (SW < 10 || SH < 10) return;
    const n = s.config.players.length;
    const nOpp = n - 1;
    // Screen-space card size (used for the hand, which never pans or zooms).
    const mobile = SW < 900;
    const CWs = clamp(Math.round(Math.min(SW / (mobile ? 7.2 : 11), (SH * 0.19) / 1.4)), 38, 88);
    const CHs = Math.round(CWs * 1.4);
    const handBand = Math.round(CHs * 1.12 + 10);
    // World-space layout: on narrow screens the table is a wider virtual surface you can pan and zoom.
    const W = mobile ? 900 : SW;
    const s0 = SW / W;
    const worldH = (SH - handBand) / s0;
    const CW = clamp(Math.round(Math.min(W / 11, (worldH * 0.23) / 1.4)), 38, 88);
    const CH = Math.round(CW * 1.4);
    const H = Math.round(worldH + CH * 1.12 + 10);
    this.CW = CW;
    this.CH = CH;
    this.table.style.setProperty('--cw', CWs + 'px');
    this.table.style.setProperty('--ch', CHs + 'px');
    const keyBase = opts.keyBase ?? 0;
    this.ensureCards(keyBase, 52 * s.decksUsed);

    // camera
    const cam = ui.cam;
    cam.zoom = clamp(cam.zoom, 1, 3.5);
    const S = s0 * cam.zoom;
    const viewH = SH - handBand;
    cam.px = clamp(cam.px, Math.min(0, SW - W * S), 0);
    cam.py = clamp(cam.py, Math.min(0, viewH - worldH * S), 0);
    this.view = { fit: s0, worldW: W, worldH, viewH, W: SW };
    const k = (CW / CWs) * S;
    this.worldEl.style.transform = `translate(${cam.px.toFixed(1)}px, ${cam.py.toFixed(1)}px) scale(${S.toFixed(4)})`;
    this.worldEl.style.setProperty('--inv', (1 / S).toFixed(3));

    const HDR = Math.round(Math.max(26, 26 / s0));
    const topH = nOpp > 0 ? Math.round(H * (W < 700 ? 0.36 : 0.35)) : 0;
    const midH = Math.round(Math.max(CH * 0.9, H * 0.16));
    const botTop = topH + midH;
    const handH = Math.round(CH * 1.12 + 10);
    const humanField: Rect = { x: 10, y: botTop + HDR - 2, w: W - 20, h: H - botTop - handH - HDR - 4 };
    const humanHand: Rect = { x: 10, y: SH - handBand, w: SW - 20, h: handBand };

    const poses = new Map<number, Pose>();
    const ghostSpecs: { rect: Rect; meld: Meld; step: number; scale: number; viewer: number }[] = [];
    this.meldRects.clear();
    this.areas.clear();

    // ---- draw pile & discard fan ----
    const pileScale = 0.78;
    const midY = topH + midH / 2;
    const drawX = W / 2 - CW * 1.35;
    s.draw.forEach((id, i) => {
      const depth = Math.min(i, 40) * 0.18;
      poses.set(id, { x: drawX - depth * 0.4, y: midY - depth, rot: 0, scale: pileScale, z: 1 + i, zone: 'draw', info: { zone: 'draw' } });
    });
    const discStart = W / 2 - CW * 0.4;
    const discAvail = Math.max(60, W / 2 + W * 0.42 - discStart - CW * pileScale);
    const dStep = clamp(discAvail / Math.max(1, s.discard.length - 1), 8, CW * 0.5);
    this.discardX = discStart;
    s.discard.forEach((id, i) => {
      poses.set(id, { x: discStart + CW * pileScale * 0.5 + i * dStep, y: midY, rot: 0, scale: pileScale, z: 150 + i, zone: 'discard', info: { zone: 'discard', index: i } });
    });

    // ---- seats ----
    const h = ui.human;
    const seatOf = (k: number) => (h + k) % n;
    const oppW = nOpp > 0 ? W / nOpp : W;
    const panels: { p: number; rect: Rect }[] = [];

    // opponents (top row, left to right = clockwise)
    for (let k = 1; k < n; k++) {
      const p = seatOf(k);
      const rect: Rect = { x: (k - 1) * oppW + 4, y: 4, w: oppW - 8, h: topH - 8 };
      panels.push({ p, rect });
      const sc = 0.4;
      const handN = s.hands[p].length;
      const hy = rect.y + HDR + (CH * sc) / 2;
      const avail = rect.w - CW * sc - 12;
      const step = handN > 1 ? Math.min(CW * sc * 0.5, avail / (handN - 1)) : 0;
      const x0 = rect.x + rect.w / 2 - (step * (handN - 1)) / 2;
      s.hands[p].forEach((id, i) => {
        poses.set(id, { x: x0 + i * step, y: hy, rot: (i - (handN - 1) / 2) * 0.8, scale: sc, z: 300 + i, zone: 'hand:' + p, info: { zone: 'hand', owner: p, index: i } });
      });
    }
    const fieldRects = new Map<number, Rect>();
    for (const pn of panels) {
      const topOff = HDR + CH * 0.4 + 6;
      fieldRects.set(pn.p, { x: pn.rect.x + 2, y: pn.rect.y + topOff, w: pn.rect.w - 4, h: pn.rect.h - topOff - 2 });
    }
    fieldRects.set(h, humanField);
    panels.push({ p: h, rect: { x: 10, y: botTop + 2, w: W - 20, h: HDR } });

    const box = new Map<number, Rect | null>();
    const grow = (p: number, r: Rect) => {
      const b = box.get(p);
      if (!b) { box.set(p, { ...r }); return; }
      const x2 = Math.max(b.x + b.w, r.x + r.w);
      const y2 = Math.max(b.y + b.h, r.y + r.h);
      b.x = Math.min(b.x, r.x);
      b.y = Math.min(b.y, r.y);
      b.w = x2 - b.x;
      b.h = y2 - b.y;
    };
    for (const pn of panels) {
      box.set(pn.p, null);
      grow(pn.p, pn.p === h ? { x: 10, y: botTop + 2, w: 300, h: HDR } : { x: pn.rect.x, y: pn.rect.y, w: Math.min(pn.rect.w, 300), h: HDR });
    }

    // ---- human hand (screen space: always full size at the bottom) ----
    const hh = this.sortedHand(s, h, ui);
    {
      const m = hh.length;
      const avail = humanHand.w - CWs - 20;
      const step = m > 1 ? Math.min(CWs * 0.72, avail / (m - 1)) : 0;
      const x0 = humanHand.x + humanHand.w / 2 - (step * (m - 1)) / 2;
      const baseY = humanHand.y + humanHand.h - CHs / 2 - 12;
      this.handLayout = { x0, step, m };
      hh.forEach((id, i) => {
        const mid = (m - 1) / 2;
        const sel = ui.selected.has(id);
        const arc = Math.pow((i - mid) / Math.max(1, mid), 2) * 6;
        poses.set(id, { x: x0 + i * step, y: baseY + arc - (sel ? 18 : 0), rot: ((i - mid) / Math.max(1, mid)) * 2.2, scale: 1, z: 400 + i + (sel ? 200 : 0), zone: 'hand:' + h, info: { zone: 'hand', owner: h, index: i }, screen: true });
      });
      if (ui.drag && hh.includes(ui.drag.id)) {
        poses.set(ui.drag.id, { x: ui.drag.x, y: ui.drag.y, rot: 0, scale: 1.06, z: 3000, zone: 'hand:' + h, info: { zone: 'hand', owner: h, index: hh.indexOf(ui.drag.id) }, screen: true });
      }
    }

    // ---- melds per field ----
    const fieldItems = new Map<number, { key: string; n: number; meld: Meld; ghost: boolean }[]>();
    for (let p = 0; p < n; p++) fieldItems.set(p, []);
    for (const m of s.melds) {
      fieldItems.get(m.home)!.push({ key: 'm' + m.id, n: m.cards.length, meld: m, ghost: false });
      const contributors = new Set(m.cards.map((c) => c.owner));
      for (const c of contributors) if (c !== m.home) fieldItems.get(c)!.push({ key: 'g' + m.id, n: m.cards.length, meld: m, ghost: true });
    }
    for (let p = 0; p < n; p++) {
      const rect = fieldRects.get(p)!;
      const items = fieldItems.get(p)!;
      const isHuman = p === h;
      const { scale, map } = this.packField(items, rect, isHuman ? 0.85 : 0.66, isHuman ? 0.34 : 0.27);
      for (const it of items) {
        const r = map.get(it.key)!;
        grow(p, r);
        const cw = CW * scale;
        if (it.ghost) {
          ghostSpecs.push({ rect: r, meld: it.meld, step: r.step, scale, viewer: p });
          continue;
        }
        this.meldRects.set(it.meld.id, r);
        it.meld.cards.forEach((mc, i) => {
          poses.set(mc.id, {
            x: r.x + cw / 2 + i * r.step,
            y: r.y + (CH * scale) / 2,
            rot: 0,
            scale,
            z: 200 + i,
            zone: 'meld:' + it.meld.id,
            info: { zone: 'meld', owner: mc.owner, meldId: it.meld.id, slot: i },
          });
        });
      }
    }

    for (const pn of panels) {
      const b = box.get(pn.p)!;
      const hasMelds = (fieldItems.get(pn.p) ?? []).length > 0;
      const base = hasMelds || pn.p === h ? b : pn.rect;
      const pad = 14;
      const w = Math.max(base.w + pad * 2, 260);
      const hh2 = Math.max(base.h + pad * 2, 170);
      this.areas.set(pn.p, { x: base.x + base.w / 2 - w / 2, y: base.y + base.h / 2 - hh2 / 2, w, h: hh2 });
    }

    // ---- everything on the pile at the very start of a deal ----
    if (opts.allOnPile || opts.holdRest || opts.holdDiscard) {
      let spot: { x: number; y: number; scale: number; screen: boolean } = { x: drawX, y: midY, scale: pileScale, screen: false };
      if (opts.pileAt !== undefined && !opts.holdDiscard) {
        if (opts.pileAt === h) {
          spot = { x: humanHand.x + humanHand.w / 2, y: humanHand.y + humanHand.h - CHs / 2 - 12 - CHs * 0.6, scale: 0.85, screen: true };
        } else {
          const a = this.areas.get(opts.pileAt);
          if (a) spot = { x: a.x + a.w / 2, y: a.y + a.h * 0.62, scale: pileScale, screen: false };
        }
      }
      const top = s.discard[s.discard.length - 1];
      const rest = new Set<number>([...s.draw, ...(top === undefined ? [] : [top])]);
      const half = Math.ceil(poses.size / 2);
      this.shuffleDelay.clear();
      const unit = (spot.screen ? CWs : CW) * spot.scale;
      let n = 0;
      const sizeL = half, sizeR = poses.size - half;
      for (const [id, pz] of poses) {
        if ((opts.holdRest || opts.holdDiscard) && !opts.allOnPile) {
          if (opts.holdDiscard ? id !== top : !rest.has(id)) continue;
        }
        let z = id === top ? 1 + s.draw.length : pz.z < 150 ? pz.z : 1;
        let dx = 0, dy = 0, rot = 0;
        if (opts.allOnPile && opts.shuffle) {
          const i = n++;
          const left = i < half;
          const j = left ? i : i - half;
          if (opts.shuffle === 'split') {
            dx = (left ? -1 : 1) * unit * 0.72; dy = (left ? 1 : -1) * unit * 0.05; rot = left ? -7 : 7;
            z = 1 + j;
          } else {
            // bridging: the halves slide together and the cards alternate, left, right, left, right
            dx = (left ? -1 : 1) * unit * 0.06; rot = left ? -1.5 : 1.5;
            z = 1 + j * 2 + (left ? 0 : 1);
            // the top few cards of each half peel off one at a time, left then right, so the riffle shows
            const r = (left ? sizeL : sizeR) - 1 - j; // 0 = topmost
            if (r < 8) this.shuffleDelay.set(id, (7 - r) * 28 + (left ? 0 : 14));
          }
        }
        poses.set(id, { ...pz, x: spot.x + dx, y: spot.y + dy, rot, scale: spot.scale, z, zone: 'draw', info: { zone: 'draw' }, opacity: 1, screen: spot.screen });
      }
    }

    // ---- apply to DOM ----
    const stamp = `${s.round}:${s.dealOrder.length}`;
    const roundChanged = stamp !== this.prevStamp;
    this.prevStamp = stamp;
    const over = s.phase === 'roundOver';
    this.zoneOf.clear();
    const wild = s.wildRank;
    const keyOf = (cid: number) => opts.keys?.[cid] ?? cid;
    const curByKey = new Map<number, number>();
    for (const cid of poses.keys()) curByKey.set(keyOf(cid), cid);
    for (const [key, el] of this.cardEls) {
      const id = curByKey.get(key);
      const p = id === undefined ? undefined : poses.get(id);
      if (id === undefined || !p) { el.style.opacity = '0'; continue; }
      el.dataset.id = String(id);
      if (id < (keyBase || Infinity) && el.dataset.face !== String(id)) this.setFace(el, id); // a card we can see now
      this.zoneOf.set(id, p.info);
      const z = p.zone;
      const prev = this.prevZone.get(key);
      if (prev !== undefined && prev !== z && !roundChanged) {
        // fly above everything. Into a hand (a draw) it stays on top a beat after landing so you can see the card;
        // everywhere else it settles into its real layer before landing so nothing pops at the end
        const dur = (parseFloat(document.documentElement.style.getPropertyValue('--dur')) || 0.6) * 1000;
        el.classList.add('moving');
        window.setTimeout(() => { el.classList.remove('moving'); el.style.zIndex = el.dataset.z ?? ''; }, Math.max(120, dur * (z.startsWith('hand:') ? 1.5 : 0.5)));
      }
      this.prevZone.set(key, z);
      const info = p.info;
      let up = false;
      if (info.zone === 'discard' || info.zone === 'meld') up = true;
      else if (info.zone === 'hand') up = (info.owner === h && !ui.spectate) || ui.showHands || over || ui.reveal.has(id);
      if (ui.reveal.has(id)) up = true;
      if (opts.allOnPile) up = false;
      el.style.transitionDelay = (opts.delays?.get(id) ?? this.shuffleDelay.get(id) ?? 0) + 'ms';
      el.style.setProperty('--fdelay', (opts.delays?.get(id) ?? this.shuffleDelay.get(id) ?? 0) + 'ms');
      const cx = p.screen ? p.x : cam.px + p.x * S;
      const cy = p.screen ? p.y : cam.py + p.y * S;
      const sc = p.screen ? p.scale : p.scale * k;
      el.style.transform = `translate(${(cx - CWs / 2).toFixed(1)}px, ${(cy - CHs / 2).toFixed(1)}px) rotate(${p.rot.toFixed(2)}deg) scale(${sc.toFixed(3)})`;
      // lifted cards keep their true order among themselves (a run laid down at once must not shuffle on landing)
      el.dataset.z = String(Math.round(p.z));
      el.style.zIndex = String(Math.round(p.z) + (el.classList.contains('moving') ? 5000 : 0));
      el.style.opacity = '1';
      el.classList.toggle('up', up);
      el.classList.toggle('sel', ui.selected.has(id));
      el.classList.toggle('dragging', ui.drag?.id === id);
      const isWild = isWildCard(id, wild);
      el.classList.toggle('wildc', isWild && up && (!ui.dealing || ui.wildShown));
      // ownership ring for cards on someone else's meld
      let own = '';
      let tag = '';
      let swappable = false;
      let locked = false;
      if (info.zone === 'meld') {
        const m = s.melds.find((x) => x.id === info.meldId)!;
        const mc = m.cards[info.slot!];
        if (mc.owner !== m.home) own = s.config.players[mc.owner].color;
        if (mc.wild) {
          if (m.kind === 'run') tag = rankLabel(runSlotRank(m, info.slot!)) + SUITS[m.suit];
          else tag = rankLabel(m.rank);
          locked = isLockedWild(m, info.slot!, wild);
          swappable = ui.swappable.has(`${m.id}:${info.slot}`);
        }
      }
      el.style.setProperty('--own', own || 'transparent');
      el.classList.toggle('foreign', !!own);
      el.classList.toggle('swappable', swappable);
      el.classList.toggle('locked', locked);
      (el.querySelector('.tag') as HTMLElement).textContent = tag ? (locked ? '🔒' : '=') + tag : '';
      const hovered = ui.hoverFrom !== null && info.zone === 'discard' && info.index! >= ui.hoverFrom;
      el.classList.toggle('hl', hovered && !ui.hoverBad);
      el.classList.toggle('nope', hovered && ui.hoverBad);
      el.classList.toggle('must', ui.mustPlay === id);
      el.classList.toggle('rummy', info.zone === 'discard' && ui.rummy.has(id));
      el.classList.toggle('pile-live', info.zone === 'draw' && ui.canDraw && id === s.draw[s.draw.length - 1]);
      el.classList.toggle('dimmed', info.zone === 'draw' && id !== s.draw[s.draw.length - 1]);
    }

    // ---- ghost mirrors (a player's view of melds they contributed to) ----
    this.ghostLayer.innerHTML = '';
    for (const g of ghostSpecs) {
      const cw = CW * g.scale;
      const box = document.createElement('div');
      box.className = 'ghostmeld';
      box.style.cssText = `left:${g.rect.x}px;top:${g.rect.y}px;width:${g.rect.w}px;height:${g.rect.h}px;`;
      g.meld.cards.forEach((mc, i) => {
        const r = cardRank(mc.id);
        const su = cardSuit(mc.id);
        const mine = mc.owner === g.viewer;
        const d = document.createElement('div');
        d.className = 'gcard' + (isRedSuit(su) ? ' red' : '') + (mine ? ' mine' : ' theirs');
        d.style.cssText = `left:${i * g.step}px;width:${cw}px;height:${CH * g.scale}px;font-size:${Math.max(9, cw * 0.3)}px`;
        d.innerHTML = `${rankLabel(r)}<br>${SUITS[su]}`;
        box.appendChild(d);
      });
      this.ghostLayer.appendChild(box);
    }

    // ---- HTML overlays: panels + meld drop zones ----
    this.zonesLayer.innerHTML = '';
    for (const pn of panels) {
      const p = pn.p;
      const pc = s.config.players[p];
      const d = document.createElement('div');
      d.className = 'panel' + (s.turn === p && s.phase === 'turn' ? ' active' : '') + (p === h ? ' me' : '');
      d.dataset.p = String(p);
      d.style.cssText = `left:${pn.rect.x}px;top:${pn.rect.y}px;width:${pn.rect.w}px;height:${pn.rect.h}px;--pc:${pc.color}`;
      const badges: string[] = [];
      if (s.dealer === p) badges.push('<b class="b dealer">Dealer</b>');
      if (s.floating[p]) badges.push('<b class="b float">Floating</b>');
      if (s.phase === 'roundOver' && s.winner === p) badges.push('<b class="b win">Out!</b>');
      const total = s.totals[p];
      d.innerHTML = `<div class="ph"><span class="dot"></span><span class="nm">${escapeHtml(pc.name)}</span><span class="pn" title="The narrator calls this seat Player ${playerNo(s.config.players.length, p)}"><span class="long">PLAYER </span>${playerNo(s.config.players.length, p)}</span>${badges.join('')}<span class="sc ${total < 0 ? 'neg' : ''}">${total} pts</span><span class="cnt">${s.hands[p].length} 🂠</span></div>`;
      if (p !== h) d.classList.add('opp');
      this.zonesLayer.appendChild(d);
    }
    for (const [id, r] of this.meldRects) {
      const m = s.melds.find((x) => x.id === id)!;
      const z = document.createElement('div');
      z.className = 'mzone' + (ui.droppable.has(id) ? ' drop' : '');
      z.dataset.meld = String(id);
      z.style.cssText = `left:${r.x - 4}px;top:${r.y - 4}px;width:${r.w + 8}px;height:${r.h + 8}px;--pc:${s.config.players[m.home].color}`;
      this.zonesLayer.appendChild(z);
    }
    // draw / discard labels (draw label above its pile, discard label below its fan so they never collide)
    const lab = (x: number, y: number, tx: string, align: 'c' | 'l') => {
      const d = document.createElement('div');
      d.className = 'pilelabel' + (align === 'c' ? ' c' : '');
      d.style.cssText = `left:${x}px;top:${y}px`;
      d.textContent = tx;
      this.zonesLayer.appendChild(d);
    };
    const labH = 15 / S;
    if (opts.pileAt === undefined || opts.holdDiscard) lab(drawX, midY - (CH * pileScale) / 2 - labH - 2, `Draw ${s.draw.length}`, 'c');
    lab(discStart, midY + (CH * pileScale) / 2 + 3, `Discards ${s.discard.length}`, 'l');
    void cyc;
  }
}

export function escapeHtml(t: string): string {
  return t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
