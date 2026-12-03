// "Packed" one-tarp layout: every shown person on one 6x8 ft panel, all card text 14 units, as large as the panel
// allows. Pure: no DOM, no Angular; text widths come from an injected measurer.
//
// Cards have variable size (the name wraps onto 1-3 lines), a "stack" is a person with their partners stacked
// below them, and a shape-function dynamic program picks, for every subtree, children side by side (H), stacked
// under an indented trunk (V) or wrapped into 2-4 columns joined by a bus (M). A spacing ladder then takes the
// loosest spacing that keeps the text at 16 pt or more and passes the cramp check.

import { Individual, Union, UUID } from '../core/model/types';
import { generations } from '../core/relate/relate';
import { fitTarp } from '../export/chart-export';

// Calibration knobs (tree units), tuned on the reference prints.
export const FONT = 14;
export const LH = 15; // line height
export const PADX = 6;
export const PADT = 5;
export const PADB = 5;
export const AV = 32; // photo diameter
export const PHOTO_GAP = 7;
export const MAX_RATIO = 3.6; // card width / height
export const MAX_LINES = 3;
const WIDTH_STEP = 3;
export const CAP = 600; // shapes kept per subtree
export const MAX_VARIANTS = 8; // per stack
export const TARGET_PT = 16;
export const MIN_CARD_GAP = 6;
export const MIN_LINE_GAP = 5;
const CELL = 128; // spatial hash cell
const REACH = 12; // card extent added in the hash, >= both minimum gaps

export interface Spacing {
  GAP: number; // between stacked partner cards (>= 22: room for the union circle, r 11)
  HG: number; // between side-by-side blocks
  VG: number; // parent -> row of children
  VGV: number; // between stacked children (and parent -> first stacked child)
  VIND: number; // indent of stacked children
  TR: number; // trunk offset from the block's left; VIND - TR >= 12 keeps the trunk off the child cards
}

const step = (GAP: number, HG: number, VG: number, VGV: number, VIND: number, TR: number): Spacing => ({
  GAP, HG, VG, VGV, VIND, TR,
});
/** Loosest first. */
export const LADDER: Spacing[] = [
  step(26, 12, 26, 12, 38, 18),
  step(24, 10, 24, 10, 34, 16),
  step(22, 9, 22, 9, 32, 15),
  step(22, 8, 20, 8, 30, 14),
  step(22, 7, 18, 7, 28, 14),
  step(22, 6, 18, 6, 26, 13),
];

export type Measure = (text: string, font: 'serif' | 'sans') => number;

// ── Cards ────────────────────────────────────────────────────────────────────

export interface CardText {
  name: string;
  years: string;
  gen: string; // "Gen n"
  photo: boolean;
}

export interface CardOption {
  w: number;
  h: number;
  lines: string[];
  inline: boolean; // "Gen n" shares the last name line
  photo: boolean;
}

function wrap(words: string[], width: number, m: (s: string) => number): string[] {
  const lines = [words[0]];
  for (const w of words.slice(1)) {
    const cand = `${lines[lines.length - 1]} ${w}`;
    if (m(cand) <= width) lines[lines.length - 1] = cand;
    else lines.push(w);
  }
  return lines;
}

/** Card sizes for one person, narrowest first, each strictly shorter than every narrower one (Pareto). */
export function cardOptions(c: CardText, measure: Measure): CardOption[] {
  const serif = (s: string) => measure(s, 'serif');
  const words = c.name.split(/\s+/).filter(Boolean);
  if (!words.length) words.push('Unknown');
  const full = serif(words.join(' '));
  const gen = measure(c.gen, 'sans');
  const row = c.years ? measure(c.years, 'sans') + 10 + gen : gen;
  const all: CardOption[] = [];
  for (let width = Math.max(...words.map(serif)); width < full + WIDTH_STEP; width += WIDTH_STEP) {
    const lines = wrap(words, width, serif);
    if (lines.length > MAX_LINES) continue;
    const lw = lines.map(serif);
    const mw = Math.max(...lw);
    const inline = !c.years && lw[lw.length - 1] + 9 + gen <= mw;
    const content = Math.max(mw, inline ? 0 : row);
    let h = PADT + lines.length * LH + (inline ? 0 : LH) + PADB;
    const w = PADX + (c.photo ? AV + PHOTO_GAP : 0) + content + PADX;
    if (c.photo) h = Math.max(h, AV + 12);
    all.push({ w: Math.ceil(w), h: Math.ceil(h), lines, inline, photo: c.photo });
  }
  // Never drop a person: a name too long for MAX_RATIO keeps its least elongated card.
  const ok = all.filter((o) => o.w / o.h <= MAX_RATIO);
  const pool = ok.length ? ok : [all.reduce((a, b) => (b.w / b.h < a.w / a.h ? b : a))];
  return pareto(pool);
}

function pareto<T extends { w: number; h: number }>(list: T[]): T[] {
  const out: T[] = [];
  for (const o of [...list].sort((a, b) => a.w - b.w || a.h - b.h)) {
    if (!out.length || o.h < out[out.length - 1].h) out.push(o);
  }
  return out;
}

/** At most `k` items spread evenly, keeping the first and the last. */
function thin<T>(list: T[], k: number): T[] {
  if (list.length <= k) return list;
  const idx = new Set(Array.from({ length: k }, (_, i) => Math.round((i * (list.length - 1)) / (k - 1))));
  return [...idx].map((i) => list[i]);
}

// ── Stacks ───────────────────────────────────────────────────────────────────

export interface Stack {
  id: string;
  cards: UUID[]; // top to bottom: the person, then partners without parents in the tree
  kids: Stack[];
  spouseLink: boolean[]; // per kid: the link is a marriage (drawn with a union marker), not a parent link
}

/**
 * The placement tree. A person with parents in the tree heads a stack under the stack holding their parents
 * (the first family that lists them as a child; further parent links are dropped and counted). A partner without
 * parents in the tree is stacked under that partner. When both partners have parents in the tree, the stack of the
 * one with fewer ancestors in the tree hangs under the other's stack with a union marker on the link (the
 * reference's v1), and its own parent link is dropped and counted; the couple's children hang under the other's
 * stack. Several roots go under one invisible root. Every person is on exactly one card; a cycle in bad data is
 * broken where it repeats.
 */
export function buildStacks(
  individuals: Map<UUID, Individual>,
  unions: Map<UUID, Union>,
): { root: Stack; dropped: number } {
  const inTree = (id: UUID) => individuals.has(id);
  const spousesIn = (u: Union) => [...new Set(u.spouseIds.filter(inTree))];
  const ownUnions = (id: UUID) =>
    (individuals.get(id)?.unions ?? []).map((r) => unions.get(r.unionId)).filter((u): u is Union => !!u);
  let dropped = 0;

  const parentUnion = new Map<UUID, Union>();
  for (const u of unions.values()) {
    if (!spousesIn(u).length) continue;
    for (const { childId } of u.childLinks) {
      if (!inTree(childId) || spousesIn(u).includes(childId)) continue;
      if (parentUnion.has(childId)) {
        if (parentUnion.get(childId) !== u) dropped++;
      } else parentUnion.set(childId, u);
    }
  }

  const people = [...individuals.keys()];
  const headOf = new Map<UUID, UUID>();
  for (const id of people) if (parentUnion.has(id)) headOf.set(id, id);
  for (const id of people) {
    if (headOf.has(id)) continue;
    const partners = ownUnions(id).flatMap(spousesIn).filter((q) => q !== id);
    const anchor = partners.find((q) => parentUnion.has(q)) ?? partners.find((q) => headOf.get(q) === q);
    headOf.set(id, anchor ?? id);
  }
  const stackOf = (id: UUID) => headOf.get(id)!;
  const stacks = new Map<UUID, Stack>();
  for (const id of people) {
    const h = stackOf(id);
    if (!stacks.has(h)) stacks.set(h, { id: h, cards: [h], kids: [], spouseLink: [] });
    if (id !== h) stacks.get(h)!.cards.push(id);
  }

  // Ancestors in the tree, to decide which partner's stack a split couple hangs under.
  const depth = new Map<UUID, number>();
  const ancestors = (id: UUID): number => {
    if (depth.has(id)) return depth.get(id)!;
    depth.set(id, 0); // cycle guard
    const pu = parentUnion.get(id);
    const d = pu ? 1 + Math.max(...spousesIn(pu).map(ancestors)) : 0;
    depth.set(id, d);
    return d;
  };
  const homeOf = (u: Union): UUID => {
    const homes = spousesIn(u).map(stackOf);
    return homes.reduce((a, b) => (ancestors(b) > ancestors(a) ? b : a));
  };

  const parent = new Map<UUID, { home: UUID; spouse: boolean }>();
  for (const h of stacks.keys()) {
    const pu = parentUnion.get(h);
    if (pu) parent.set(h, { home: homeOf(pu), spouse: false });
  }
  for (const u of unions.values()) {
    const sp = spousesIn(u);
    if (sp.length < 2) continue;
    const home = homeOf(u);
    for (const q of sp.map(stackOf)) {
      if (q === home || parent.get(q)?.spouse) continue;
      if (parent.has(q)) dropped++;
      parent.set(q, { home, spouse: true });
    }
  }

  // Children in family order: per card of the stack, per family, the married-in partner then the children.
  const ordered = new Map<UUID, UUID[]>();
  const add = (home: UUID, q: UUID) => {
    if (parent.get(q)?.home !== home) return;
    const list = ordered.get(home) ?? [];
    if (!list.includes(q)) ordered.set(home, [...list, q]);
  };
  for (const s of stacks.values()) {
    for (const id of s.cards) {
      for (const u of ownUnions(id)) {
        for (const q of spousesIn(u).map(stackOf)) if (parent.get(q)?.spouse) add(s.id, q);
        for (const { childId } of u.childLinks) if (inTree(childId) && stacks.has(childId)) add(s.id, childId);
      }
    }
  }
  for (const [q, { home }] of parent) add(home, q); // anything the walk above missed

  const seen = new Set<UUID>();
  const grow = (id: UUID): Stack => {
    const s = stacks.get(id)!;
    seen.add(id);
    const todo = [s];
    while (todo.length) {
      const cur = todo.pop()!;
      for (const k of ordered.get(cur.id) ?? []) {
        if (seen.has(k)) continue;
        seen.add(k);
        const kid = stacks.get(k)!;
        cur.kids.push(kid);
        cur.spouseLink.push(parent.get(k)!.spouse);
        todo.push(kid);
      }
    }
    return s;
  };
  const roots = [...stacks.keys()].filter((h) => !parent.has(h)).map(grow);
  for (const h of stacks.keys()) if (!seen.has(h)) roots.push(grow(h)); // a cycle: break it here
  const root =
    roots.length === 1 ? roots[0] : { id: '', cards: [], kids: roots, spouseLink: roots.map(() => false) };
  return { root, dropped };
}

// ── Stack variants ───────────────────────────────────────────────────────────

export interface Variant {
  ws: number; // widest card
  hs: number; // stack height
  wt: number; // top card width
  picks: number[]; // option index per card
}

/** Ways to size a stack's cards together: per target width, each card's shortest option that fits. */
export function stackVariants(opts: CardOption[][], GAP: number): Variant[] {
  if (!opts.length) return [{ ws: 0, hs: 0, wt: 0, picks: [] }];
  const widths = [...new Set(opts.flatMap((o) => o.map((x) => x.w)))].sort((a, b) => a - b);
  const byKey = new Map<string, Variant>();
  for (const Wt of widths) {
    const picks = opts.map((o) => {
      let best = -1;
      o.forEach((x, i) => {
        if (x.w <= Wt && (best < 0 || x.h < o[best].h)) best = i;
      });
      return Math.max(best, 0);
    });
    const cards = picks.map((p, i) => opts[i][p]);
    const v: Variant = {
      ws: Math.max(...cards.map((c) => c.w)),
      hs: cards.reduce((n, c) => n + c.h, 0) + GAP * (cards.length - 1),
      wt: cards[0].w,
      picks,
    };
    const key = `${v.ws},${v.hs},${v.wt}`;
    if (!byKey.has(key)) byKey.set(key, v);
  }
  const all = [...byKey.values()];
  const kept = all.filter(
    (v) =>
      !all.some(
        (u) => u.ws <= v.ws && u.hs <= v.hs && u.wt <= v.wt + 40 && (u.ws !== v.ws || u.hs !== v.hs),
      ),
  );
  return thin(
    kept.sort((a, b) => a.ws - b.ws || a.hs - b.hs),
    MAX_VARIANTS,
  );
}

// ── Shape-function DP ────────────────────────────────────────────────────────

export interface Shape {
  w: number;
  h: number;
  rx: number; // centre of the stack's top card, from the block's left
  mode: 'L' | 'H' | 'V' | 'M';
  v: number; // variant index
  ch: number[]; // shape index per child
  off?: number; // H: where the children start
  cols?: number[]; // M: children per column, in order
}

/** Children in order into at most `k` contiguous columns, the tallest as short as possible. Returns column sizes. */
export function splitColumns(heights: number[], k: number, gap: number): number[] {
  const fill = (cap: number): number[] => {
    const sizes: number[] = [];
    let col = -1;
    for (const h of heights) {
      if (col >= 0 && col + gap + h <= cap) {
        col += gap + h;
        sizes[sizes.length - 1]++;
      } else {
        sizes.push(1);
        col = h;
      }
    }
    return sizes;
  };
  let lo = Math.max(...heights);
  let hi = heights.reduce((n, h) => n + h, 0) + gap * (heights.length - 1);
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (fill(mid).length <= k) hi = mid;
    else lo = mid;
  }
  return fill(hi);
}

const firstAtMost = (desc: number[], x: number) => {
  // first index whose value <= x in a strictly decreasing list
  let lo = 0;
  let hi = desc.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (desc[mid] <= x) hi = mid;
    else lo = mid + 1;
  }
  return lo;
};
const lastAtMost = (asc: number[], x: number) => {
  let lo = 0;
  let hi = asc.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (asc[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

/** Pareto shapes (narrowest first) of every subtree, children before parents. */
export function solveShapes(
  root: Stack,
  variants: Map<Stack, Variant[]>,
  p: Spacing,
): Map<Stack, Shape[]> {
  const order: Stack[] = [];
  for (const todo = [root]; todo.length; ) {
    const s = todo.pop()!;
    order.push(s);
    todo.push(...s.kids);
  }
  const cands = new Map<Stack, Shape[]>();
  for (const s of order.reverse()) {
    const vars = variants.get(s)!;
    const n = s.kids.length;
    if (!n) {
      cands.set(
        s,
        pareto(vars.map((v, i) => ({ w: v.ws, h: v.hs, rx: v.wt / 2, mode: 'L' as const, v: i, ch: [] }))),
      );
      continue;
    }
    const virtual = !s.cards.length; // the invisible root: no lines, no gaps above or beside its children
    const vg = virtual ? 0 : p.VG;
    const vgv = virtual ? 0 : p.VGV;
    const ind = virtual ? 0 : p.VIND;
    const kids = s.kids.map((k) => {
      const sh = cands.get(k)!;
      return { sh, w: sh.map((x) => x.w), h: sh.map((x) => x.h) };
    });
    const out: Shape[] = [];

    // H: children side by side, each the narrowest shape no taller than T.
    const minH = Math.max(...kids.map((k) => k.h[k.h.length - 1]));
    const Ts = [...new Set(kids.flatMap((k) => k.h))].filter((t) => t >= minH);
    for (const T of Ts) {
      const ch = kids.map((k) => firstAtMost(k.h, T));
      let x = 0;
      let maxH = 0;
      let rxFirst = 0;
      let rxLast = 0;
      ch.forEach((c, i) => {
        const sh = kids[i].sh[c];
        if (i === 0) rxFirst = sh.rx;
        rxLast = x + sh.rx;
        x += sh.w + p.HG;
        maxH = Math.max(maxH, sh.h);
      });
      const total = x - p.HG;
      const rc = (rxFirst + rxLast) / 2;
      vars.forEach((v, vi) => {
        const left = Math.min(0, rc - v.wt / 2);
        const right = Math.max(total, rc - v.wt / 2 + v.ws);
        out.push({ w: right - left, h: v.hs + vg + maxH, rx: rc - left, mode: 'H', v: vi, ch, off: -left });
      });
    }

    // V and M: each child the shortest shape no wider than Wt; stacked, or wrapped into 2-4 columns.
    const minW = Math.max(...kids.map((k) => k.w[0]));
    const Ws = [...new Set(kids.flatMap((k) => k.w))].filter((w) => w >= minW);
    for (const Wt of Ws) {
      const ch = kids.map((k) => lastAtMost(k.w, Wt));
      const sh = ch.map((c, i) => kids[i].sh[c]);
      const maxW = Math.max(...sh.map((x) => x.w));
      const sumH = sh.reduce((a, x) => a + x.h, 0) + p.VGV * (n - 1);
      vars.forEach((v, vi) =>
        out.push({ w: Math.max(v.ws, ind + maxW), h: v.hs + vgv + sumH, rx: v.wt / 2, mode: 'V', v: vi, ch }),
      );
      for (let k = 2; k <= Math.min(4, n); k++) {
        const cols = splitColumns(
          sh.map((x) => x.h),
          k,
          p.VGV,
        );
        if (cols.length < 2) continue;
        let at = 0;
        let width = p.HG * (cols.length - 1);
        let tallest = 0;
        for (const size of cols) {
          const group = sh.slice(at, at + size);
          width += ind + Math.max(...group.map((x) => x.w));
          tallest = Math.max(tallest, group.reduce((a, x) => a + x.h, 0) + p.VGV * (size - 1));
          at += size;
        }
        vars.forEach((v, vi) =>
          out.push({ w: Math.max(v.ws, width), h: v.hs + vg + tallest, rx: v.wt / 2, mode: 'M', v: vi, ch, cols }),
        );
      }
    }
    cands.set(s, thin(pareto(out), CAP));
  }
  return cands;
}

/** Index of the shape that prints largest, `unitsPerInch(w, h)` being the panel's fit. */
export function bestShape(shapes: Shape[], unitsPerInch: (w: number, h: number) => number): number {
  let best = 0;
  shapes.forEach((s, i) => {
    if (unitsPerInch(s.w, s.h) < unitsPerInch(shapes[best].w, shapes[best].h)) best = i;
  });
  return best;
}

// ── Placement and geometry ───────────────────────────────────────────────────

export interface PlacedCard {
  id: UUID;
  x: number;
  y: number;
  w: number;
  h: number;
  opt: CardOption;
}

export type Line =
  | { kind: 'V'; x: number; y1: number; y2: number }
  | { kind: 'H'; y: number; x1: number; x2: number }
  // H link: down from the parent, across at mid-gap, down into the child
  | { kind: 'E'; x0: number; y0: number; ym: number; x1: number; y1: number };

export interface Marker {
  x: number;
  y: number;
  r: number;
}

export interface Geometry {
  cards: PlacedCard[];
  lines: Line[];
  markers: Marker[];
}

/** Lay the root's shape `rootShape` out from (0, 0): cards, connecting lines and union markers. */
export function place(
  root: Stack,
  cands: Map<Stack, Shape[]>,
  variants: Map<Stack, Variant[]>,
  opts: Map<UUID, CardOption[]>,
  p: Spacing,
  rootShape: number,
): Geometry {
  const g: Geometry = { cards: [], lines: [], markers: [] };
  const visit = (s: Stack, si: number, X: number, Y: number): PlacedCard | undefined => {
    const sh = cands.get(s)![si];
    const v = variants.get(s)![sh.v];
    const px = X + sh.rx - v.wt / 2;
    const own: PlacedCard[] = [];
    let y = Y;
    s.cards.forEach((id, i) => {
      const opt = opts.get(id)![v.picks[i]];
      const card = { id, x: px, y, w: opt.w, h: opt.h, opt };
      if (i > 0) {
        // partners: a short line through the gap with the union marker on it
        const up = own[i - 1];
        const xc = px + Math.min(up.w, card.w) / 2;
        g.lines.push({ kind: 'V', x: xc, y1: up.y + up.h, y2: card.y });
        g.markers.push({ x: xc, y: card.y - p.GAP / 2, r: 11 });
      }
      own.push(card);
      y += opt.h + p.GAP;
    });
    g.cards.push(...own);

    // children blocks: [top card, column]
    const tops: { kt: PlacedCard; col: number; spouse: boolean }[] = [];
    const colX: number[] = [0];
    const kid = (i: number, x: number, yy: number, col: number) => {
      const kt = visit(s.kids[i], sh.ch[i], x, yy)!;
      tops.push({ kt, col, spouse: s.spouseLink[i] });
      return cands.get(s.kids[i])![sh.ch[i]];
    };
    const virtual = !s.cards.length;
    if (sh.mode === 'H') {
      let x = X + sh.off!;
      s.kids.forEach((_, i) => (x += kid(i, x, Y + v.hs + (virtual ? 0 : p.VG), 0).w + p.HG));
    } else if (sh.mode === 'V') {
      let yy = Y + v.hs + (virtual ? 0 : p.VGV);
      s.kids.forEach((_, i) => (yy += kid(i, X + (virtual ? 0 : p.VIND), yy, 0).h + p.VGV));
    } else if (sh.mode === 'M') {
      let i = 0;
      let colx = 0;
      sh.cols!.forEach((size, c) => {
        colX[c] = colx;
        let yy = Y + v.hs + (virtual ? 0 : p.VG);
        let cw = 0;
        for (const end = i + size; i < end; i++) {
          const k = kid(i, X + colx + (virtual ? 0 : p.VIND), yy, c);
          yy += k.h + p.VGV;
          cw = Math.max(cw, k.w);
        }
        colx += (virtual ? 0 : p.VIND) + cw + p.HG;
      });
    }

    if (!virtual && tops.length) {
      const kb = own[own.length - 1];
      const y0 = kb.y + kb.h;
      if (sh.mode === 'H') {
        for (const { kt, spouse } of tops) {
          const x0 = kb.x + kb.w / 2;
          const x1 = kt.x + kt.w / 2;
          // An elbow, not the reference's Bezier: a curve spanning ~2000 units across a ~20-unit gap runs
          // nearly flat and grazed the next child's card; the elbow's run stays VG/2 from both rows.
          const ym = (y0 + kt.y) / 2;
          g.lines.push({ kind: 'E', x0, y0, ym, x1, y1: kt.y });
          // a married-in partner: the marker where the line turns down to their card
          if (spouse) g.markers.push({ x: x1, y: ym, r: Math.min(11, p.VG / 2 - 1) });
        }
      } else {
        const yb = y0 + p.VG / 2; // M: the bus between the parent and the columns
        const trunks = colX.map((cx, c) => (c === 0 ? px + Math.min(p.TR, kb.w / 2) : px + cx + p.TR));
        trunks.forEach((xt, c) => {
          const col = tops.filter((t) => t.col === c);
          const yts = col.map(({ kt }) => kt.y + kt.h / 2);
          for (const { kt, spouse } of col) {
            const yt = kt.y + kt.h / 2;
            g.lines.push({ kind: 'H', y: yt, x1: xt, x2: kt.x });
            if (spouse) g.markers.push({ x: (xt + kt.x) / 2, y: yt, r: Math.min(11, (kt.x - xt) / 2) });
          }
          g.lines.push({ kind: 'V', x: xt, y1: c === 0 ? y0 : yb, y2: Math.max(...yts) });
        });
        if (trunks.length > 1) g.lines.push({ kind: 'H', y: yb, x1: trunks[0], x2: trunks[trunks.length - 1] });
      }
    }
    return own[0];
  };
  visit(root, rootShape, 0, 0);
  return g;
}

// ── Cramp check ──────────────────────────────────────────────────────────────

export interface Cramp {
  cardGap: number; // closest two cards (capped at REACH: nothing closer was found)
  lineGap: number; // closest a line comes to a card it does not end at
  cardViolations: number;
  lineViolations: number;
  outside: number; // cards outside the root shape
}

type Rect = { x: number; y: number; w: number; h: number };
const rectGap = (a: Rect, b: Rect) => {
  const dx = Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w));
  const dy = Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h));
  return Math.hypot(dx, dy);
};
const pointGap = (x: number, y: number, r: Rect) =>
  Math.hypot(Math.max(0, r.x - x, x - (r.x + r.w)), Math.max(0, r.y - y, y - (r.y + r.h)));

/** Sample points along a line, every 3 units. */
export function samples(l: Line): [number, number][] {
  if (l.kind === 'E') {
    return [
      ...samples({ kind: 'V', x: l.x0, y1: l.y0, y2: l.ym }),
      ...samples({ kind: 'H', y: l.ym, x1: l.x0, x2: l.x1 }),
      ...samples({ kind: 'V', x: l.x1, y1: l.ym, y2: l.y1 }),
    ];
  }
  const [a, b] = l.kind === 'V' ? [l.y1, l.y2] : [l.x1, l.x2];
  const n = Math.max(1, Math.ceil(Math.abs(b - a) / 3));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = a + ((b - a) * i) / n;
    return l.kind === 'V' ? [l.x, t] : [t, l.y];
  });
}

export function crampCheck(cards: Rect[], lines: Line[], w: number, h: number): Cramp {
  const grid = new Map<number, number[]>();
  const key = (cx: number, cy: number) => cx * 1_000_003 + cy;
  cards.forEach((c, i) => {
    for (let cx = Math.floor((c.x - REACH) / CELL); cx <= Math.floor((c.x + c.w + REACH) / CELL); cx++) {
      for (let cy = Math.floor((c.y - REACH) / CELL); cy <= Math.floor((c.y + c.h + REACH) / CELL); cy++) {
        const k = key(cx, cy);
        const list = grid.get(k);
        if (list) list.push(i);
        else grid.set(k, [i]);
      }
    }
  });
  const near = (x: number, y: number) => grid.get(key(Math.floor(x / CELL), Math.floor(y / CELL))) ?? [];

  let cardGap = REACH;
  let cardViolations = 0;
  const pairs = new Set<number>();
  for (const list of grid.values()) {
    for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const [i, j] = list[a] < list[b] ? [list[a], list[b]] : [list[b], list[a]];
        const pk = i * cards.length + j;
        if (pairs.has(pk)) continue;
        pairs.add(pk);
        const d = rectGap(cards[i], cards[j]);
        if (d < REACH) cardGap = Math.min(cardGap, d);
        if (d < MIN_CARD_GAP) cardViolations++;
      }
    }
  }

  let lineGap = REACH;
  let lineViolations = 0;
  for (const l of lines) {
    const pts = samples(l);
    const ends = [pts[0], pts[pts.length - 1]];
    const touched = new Set(ends.flatMap(([x, y]) => near(x, y).filter((i) => pointGap(x, y, cards[i]) <= 1.5)));
    let worst = REACH;
    for (const [x, y] of pts) {
      for (const i of near(x, y)) if (!touched.has(i)) worst = Math.min(worst, pointGap(x, y, cards[i]));
    }
    lineGap = Math.min(lineGap, worst);
    if (worst < MIN_LINE_GAP) lineViolations++;
  }

  const eps = 0.01;
  const outside = cards.filter(
    (c) => c.x < -eps || c.y < -eps || c.x + c.w > w + eps || c.y + c.h > h + eps,
  ).length;
  return { cardGap, lineGap, cardViolations, lineViolations, outside };
}

// ── The ladder and the entry point ───────────────────────────────────────────

export interface StepResult<T> {
  textPt: number;
  ok: boolean;
  value: T;
}

/**
 * Run ladder steps loosest first and take the first that passes the check at TARGET_PT or more; else the passing
 * step with the largest text (meetsTarget false). `pause` runs between steps so the page stays responsive.
 */
export async function chooseStep<T>(
  steps: number,
  run: (i: number) => StepResult<T>,
  pause: () => Promise<void> = async () => undefined,
): Promise<{ index: number; meetsTarget: boolean; result: StepResult<T> }> {
  let best: { index: number; result: StepResult<T> } | null = null;
  for (let i = 0; i < steps; i++) {
    if (i) await pause();
    const result = run(i);
    if (!result.ok) continue;
    if (result.textPt >= TARGET_PT) return { index: i, meetsTarget: true, result };
    if (!best || result.textPt > best.result.textPt) best = { index: i, result };
  }
  if (!best) throw new Error('the tree could not be packed without cards or lines touching');
  return { ...best, meetsTarget: false };
}

export interface PackedInput {
  individuals: Map<UUID, Individual>;
  unions: Map<UUID, Union>;
  measure: Measure;
  /** Generation numbers ("Gen n"); computed from the people given when absent. */
  gen?: Map<UUID, number>;
  /** Whether the card shows a photo; default: the person has media. */
  hasPhoto?: (id: UUID) => boolean;
  pause?: () => Promise<void>;
  ladder?: Spacing[];
}

export interface PackedLayout extends Geometry {
  textPt: number;
  meetsTarget: boolean;
  step: number; // ladder index
  spacing: Spacing;
  w: number;
  h: number;
  cramp: Cramp;
  dropped: number; // parent links not drawn (second families, partners hung under their partner)
  text: Map<UUID, CardText>;
}

export function displayName(p: Individual): string {
  const n = p.names[0];
  if (!n) return 'Unknown';
  return n.full || [n.given, n.surname].filter(Boolean).join(' ') || 'Unknown';
}

export function lifeYears(p: Individual): string {
  const y = (type: string) => p.events.find((e) => e.type === type)?.date?.match(/\d{4}/)?.[0];
  const b = y('BIRT');
  const d = y('DEAT');
  return b || d ? `${b ?? '?'}–${d ?? ''}`.replace(/–$/, '') : '';
}

export async function buildPackedTarpLayout(input: PackedInput): Promise<PackedLayout> {
  const { individuals, unions } = input;
  const gen = input.gen ?? generations([...individuals.values()], [...unions.values()]);
  const hasPhoto = input.hasPhoto ?? ((id: UUID) => !!individuals.get(id)?.mediaIds.length);
  const memo = new Map<string, number>();
  const measure: Measure = (s, f) => {
    const k = f + s;
    let v = memo.get(k);
    if (v === undefined) memo.set(k, (v = input.measure(s, f)));
    return v;
  };
  const text = new Map<UUID, CardText>();
  const opts = new Map<UUID, CardOption[]>();
  for (const p of individuals.values()) {
    const t = { name: displayName(p), years: lifeYears(p), gen: `Gen ${gen.get(p.id) ?? 1}`, photo: hasPhoto(p.id) };
    text.set(p.id, t);
    opts.set(p.id, cardOptions(t, measure));
  }
  const { root, dropped } = buildStacks(individuals, unions);
  const all: Stack[] = [];
  for (const todo = [root]; todo.length; ) {
    const s = todo.pop()!;
    all.push(s);
    todo.push(...s.kids);
  }
  const unitsPerInch = (w: number, h: number) => 1 / fitTarp(Math.max(w, 1), Math.max(h, 1)).scale;
  const ladder = input.ladder ?? LADDER;

  const chosen = await chooseStep(
    ladder.length,
    (i) => {
      const p = ladder[i];
      const variants = new Map(all.map((s) => [s, stackVariants(s.cards.map((id) => opts.get(id)!), p.GAP)]));
      const cands = solveShapes(root, variants, p);
      const shapes = cands.get(root)!;
      const best = bestShape(shapes, unitsPerInch);
      const geo = place(root, cands, variants, opts, p, best);
      const { w, h } = shapes[best];
      const cramp = crampCheck(geo.cards, geo.lines, w, h);
      const ok = !cramp.cardViolations && !cramp.lineViolations && !cramp.outside;
      return { textPt: (FONT * 72) / unitsPerInch(w, h), ok, value: { geo, w, h, cramp } };
    },
    input.pause,
  );
  const { geo, w, h, cramp } = chosen.result.value;
  return {
    ...geo,
    textPt: chosen.result.textPt,
    meetsTarget: chosen.meetsTarget,
    step: chosen.index,
    spacing: ladder[chosen.index],
    w,
    h,
    cramp,
    dropped,
    text,
  };
}
