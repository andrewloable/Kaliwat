import { describe, it, expect } from 'vitest';
import { Individual, Union, UUID } from '../core/model/types';
import {
  AV, LADDER, MAX_LINES, MAX_VARIANTS, MIN_CARD_GAP, Shape, Spacing, Stack, Variant, buildPackedTarpLayout,
  buildStacks, cardOptions, chooseStep, crampCheck, place, solveShapes, splitColumns, stackVariants, bestShape,
} from './tarp-layout';

// Fixed-width fake measurer: layout tests must not depend on fonts.
const m = (s: string) => s.length * 7.5;

const WORDS = ['Alba', 'Bento', 'Corazon', 'Dalisay', 'Esteban', 'Felicidad', 'Gregorio', 'Hiraya', 'Ilaw', 'Jacinto'];

function rng(seed: number) {
  return () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

/**
 * A seeded synthetic clan: couples (partners married in without parents), 0-6 children per family. Names run
 * about 21 characters, near the ~19 of real trees.
 */
export function synthTree(count: number, seed: number) {
  const r = rng(seed);
  const individuals = new Map<UUID, Individual>();
  const unions = new Map<UUID, Union>();
  const person = (): Individual => {
    const id = `P${individuals.size + 1}`;
    const words = [`Person ${individuals.size + 1}`, ...Array.from({ length: 1 + Math.floor(r() * 2) }, () => WORDS[Math.floor(r() * WORDS.length)])];
    const born = 1850 + Math.floor(r() * 150);
    const p: Individual = {
      id, names: [{ full: words.join(' ') }], unions: [], notes: [],
      mediaIds: r() < 0.2 ? [`M${id}`] : [],
      events: r() < 0.8 ? [{ type: 'BIRT', date: `${born}`, citations: [], notes: [] }] : [],
    };
    individuals.set(id, p);
    return p;
  };
  const marry = (a: Individual): Union => {
    const b = person();
    const u: Union = { id: `U${unions.size + 1}`, spouseIds: [a.id, b.id], childLinks: [], events: [] };
    unions.set(u.id, u);
    a.unions.push({ unionId: u.id });
    b.unions.push({ unionId: u.id });
    return u;
  };
  const queue = [marry(person())];
  while (queue.length && individuals.size < count) {
    const u = queue.shift()!;
    const kids = Math.floor(r() * 7);
    for (let k = 0; k < kids && individuals.size < count; k++) {
      const c = person();
      u.childLinks.push({ childId: c.id, citations: [], notes: [] });
      if (r() < 0.6 && individuals.size < count) queue.push(marry(c));
    }
    if (!queue.length && individuals.size < count) queue.push(marry(person())); // another family
  }
  return { individuals, unions };
}

const allStacks = (root: Stack): Stack[] => [root, ...root.kids.flatMap(allStacks)];

/** Layout pieces for one spacing step, optionally forcing the root's mode. */
function runStep(individuals: Map<UUID, Individual>, unions: Map<UUID, Union>, p: Spacing, mode?: Shape['mode']) {
  const opts = new Map([...individuals.values()].map((i) => [
    i.id, cardOptions({ name: i.names[0].full, years: '', gen: 'Gen 1', photo: false }, m),
  ]));
  const { root } = buildStacks(individuals, unions);
  const variants = new Map(allStacks(root).map((s) => [s, stackVariants(s.cards.map((id) => opts.get(id)!), p.GAP)]));
  const cands = solveShapes(root, variants, p);
  const shapes = cands.get(root)!;
  const idx = mode ? shapes.findIndex((s) => s.mode === mode) : 0;
  const geo = place(root, cands, variants, opts, p, idx);
  return { geo, cramp: crampCheck(geo.cards, geo.lines, shapes[idx].w, shapes[idx].h) };
}

describe('tarp-layout', () => {
  it('card options: Pareto', () => {
    const opts = cardOptions({ name: 'Maria Dela Cruz Santos Reyes', years: '', gen: 'Gen 3', photo: false }, m);
    expect(opts.length).toBeGreaterThan(1);
    for (let i = 1; i < opts.length; i++) {
      expect(opts[i].w).toBeGreaterThan(opts[i - 1].w);
      expect(opts[i].h).toBeLessThan(opts[i - 1].h); // strictly shorter than every narrower option
    }
    for (const o of opts) {
      expect(o.lines.length).toBeLessThanOrEqual(MAX_LINES);
      expect(o.lines.join(' ')).toBe('Maria Dela Cruz Santos Reyes'); // never truncated
    }
    // the widest option has the fewest lines. ponytail: with this name one line would be wider than MAX_RATIO
    // allows, so the widest kept option has 2 lines (the spec expected 1; MAX_RATIO decides)
    const widest = opts[opts.length - 1];
    expect(widest.lines.length).toBe(Math.min(...opts.map((o) => o.lines.length)));
    expect(widest.lines.length).toBeLessThanOrEqual(2);
    // a short name fits on one line with "Gen n" beside it
    const short = cardOptions({ name: 'Ana Cruz', years: '', gen: 'Gen 3', photo: false }, m);
    expect(short[short.length - 1].lines).toEqual(['Ana Cruz']);
  });

  it('card options: photo vs no photo', () => {
    const card = { name: 'Person 1 Alba Bento', years: '1901–1980', gen: 'Gen 2' };
    const plain = cardOptions({ ...card, photo: false }, m);
    const photo = cardOptions({ ...card, photo: true }, m);
    expect(photo[0].w).toBe(plain[0].w + AV + 7);
    for (const o of photo) {
      expect(o.h).toBeGreaterThanOrEqual(AV + 12);
      expect(o.photo).toBe(true);
    }
    for (const o of plain) expect(o.photo).toBe(false);
  });

  it('stack variants dedupe', () => {
    const a = cardOptions({ name: 'Person 1 Corazon Dalisay Esteban', years: '1900–1970', gen: 'Gen 1', photo: false }, m);
    const b = cardOptions({ name: 'Person 2 Felicidad Gregorio', years: '1905', gen: 'Gen 1', photo: true }, m);
    const vars = stackVariants([a, b], 26);
    expect(vars.length).toBeGreaterThan(0);
    expect(vars.length).toBeLessThanOrEqual(MAX_VARIANTS);
    expect(new Set(vars.map((v) => `${v.ws},${v.hs},${v.wt}`)).size).toBe(vars.length);
    for (const v of vars) {
      const dominated = vars.some((u) => u !== v && u.ws <= v.ws && u.hs <= v.hs && u.wt <= v.wt + 40 && (u.ws !== v.ws || u.hs !== v.hs));
      expect(dominated).toBe(false);
      expect(v.hs).toBe(a[v.picks[0]].h + b[v.picks[1]].h + 26);
    }
  });

  it('dp: leaf', () => {
    const s: Stack = { id: 'P1', cards: ['P1'], kids: [], spouseLink: [] };
    const vars = stackVariants([cardOptions({ name: 'Person 1 Hiraya Ilaw Jacinto', years: '', gen: 'Gen 1', photo: false }, m)], 26);
    const shapes = solveShapes(s, new Map([[s, vars]]), LADDER[0]).get(s)!;
    expect(shapes.length).toBe(vars.length);
    for (const sh of shapes) {
      expect(sh.mode).toBe('L');
      expect(sh.w).toBe(vars[sh.v].ws);
      expect(sh.h).toBe(vars[sh.v].hs);
    }
  });

  it('dp: three leaf kids picks H when wide room, V/M when height-limited', () => {
    const leaf = (id: string): Stack => ({ id, cards: [id], kids: [], spouseLink: [] });
    const kids = [leaf('a'), leaf('b'), leaf('c')];
    const root: Stack = { id: 'r', cards: ['r'], kids, spouseLink: [false, false, false] };
    const box: Variant[] = [{ ws: 100, hs: 60, wt: 100, picks: [0] }];
    const shapes = solveShapes(root, new Map([root, ...kids].map((s) => [s, box])), LADDER[0]).get(root)!;
    const fit = (pw: number, ph: number) => (w: number, h: number) => Math.max(w / pw, h / ph);
    expect(shapes[bestShape(shapes, fit(100, 30))].mode).toBe('H');
    expect(['V', 'M']).toContain(shapes[bestShape(shapes, fit(30, 100))].mode);
    // six kids on a squarish panel: wrapping into columns beats one long stack
    const six = Array.from({ length: 6 }, (_, i) => leaf(`k${i}`));
    const r6: Stack = { id: 'r6', cards: ['r6'], kids: six, spouseLink: six.map(() => false) };
    const s6 = solveShapes(r6, new Map([r6, ...six].map((s) => [s, box])), LADDER[0]).get(r6)!;
    const pick = s6[bestShape(s6, fit(60, 66))];
    expect(pick.mode).toBe('M');
    expect(pick.cols!.length).toBeGreaterThanOrEqual(2);
  });

  it('dp: M columns are contiguous and ordered', () => {
    const heights = [10, 20, 30, 40, 50, 60, 70];
    const gap = 8;
    const col = (hs: number[]) => hs.reduce((a, b) => a + b, 0) + gap * (hs.length - 1);
    const sizes = splitColumns(heights, 3, gap);
    expect(sizes.length).toBeLessThanOrEqual(3);
    expect(sizes.every((s) => s >= 1)).toBe(true);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(7); // covers 0..6 in order, no overlap
    let at = 0;
    const tallest = Math.max(...sizes.map((s) => col(heights.slice(at, (at += s)))));
    let brute = Infinity; // every split of 7 into at most 3 contiguous groups
    for (let i = 1; i <= 7; i++) {
      for (let j = i; j <= 7; j++) {
        const groups = [heights.slice(0, i), heights.slice(i, j), heights.slice(j)].filter((g) => g.length);
        brute = Math.min(brute, Math.max(...groups.map(col)));
      }
    }
    expect(tallest).toBe(brute);
  });

  it('place: no overlaps (random tree)', async () => {
    const { individuals, unions } = synthTree(200, 7);
    const layout = await buildPackedTarpLayout({ individuals, unions, measure: m });
    const ids = layout.cards.map((c) => c.id);
    expect(ids.length).toBe(200);
    expect(new Set(ids).size).toBe(200);
    const cs = layout.cards;
    for (let i = 0; i < cs.length; i++) {
      for (let j = i + 1; j < cs.length; j++) {
        const a = cs[i];
        const b = cs[j];
        const dx = Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w));
        const dy = Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h));
        expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(MIN_CARD_GAP);
      }
    }
  });

  it('cramp check: regression, trunk on child edge', () => {
    // a wide parent card (one long word), so the trunk is not pulled in by a narrow card
    const ind = (id: string, name: string, u: string[]): Individual =>
      ({ id, names: [{ full: name }], unions: u.map((unionId) => ({ unionId })), events: [], mediaIds: [], notes: [] });
    const individuals = new Map([
      ['A', ind('A', 'Parentwithaverylongname', ['U'])],
      ...['B', 'C', 'D'].map((id, i) => [id, ind(id, `Person ${i + 2} Alba`, [])] as [string, Individual]),
    ]);
    const unions = new Map([['U', {
      id: 'U', spouseIds: ['A'], events: [], childLinks: ['B', 'C', 'D'].map((childId) => ({ childId, citations: [], notes: [] })),
    } as Union]]);
    const bug = runStep(individuals, unions, { ...LADDER[0], TR: LADDER[0].VIND }, 'V');
    expect(bug.cramp.lineGap).toBe(0);
    expect(bug.cramp.lineViolations).toBeGreaterThan(0);
    const ok = runStep(individuals, unions, LADDER[0], 'V');
    expect(ok.cramp.lineViolations).toBe(0);
    expect(ok.cramp.cardViolations).toBe(0);
    expect(ok.cramp.lineGap).toBeGreaterThanOrEqual(12);
  });

  it('ladder picks loosest passing step', async () => {
    const calls: number[] = [];
    const stub = (pts: number[], oks: boolean[]) => (i: number) => {
      calls.push(i);
      return { textPt: pts[i], ok: oks[i], value: i };
    };
    const hit = await chooseStep(6, stub([18, 17, 16.4, 16.2, 15, 14], [false, false, true, true, true, true]));
    expect(hit.index).toBe(2);
    expect(hit.meetsTarget).toBe(true);
    expect(calls).toEqual([0, 1, 2]); // stops at the first passing step
    const miss = await chooseStep(4, stub([15, 15.5, 16.5, 14], [true, true, false, true]));
    expect(miss.index).toBe(1);
    expect(miss.meetsTarget).toBe(false);
  });

  it('1100 people finish', async () => {
    const { individuals, unions } = synthTree(1100, 11);
    const t0 = performance.now();
    const layout = await buildPackedTarpLayout({ individuals, unions, measure: m });
    const seconds = (performance.now() - t0) / 1000;
    console.log(`1100 people: ${seconds.toFixed(1)} s, ${layout.textPt.toFixed(1)} pt, step ${layout.step}`);
    expect(seconds).toBeLessThan(15);
    expect(layout.textPt).toBeGreaterThanOrEqual(14);
    expect(layout.cards.length).toBe(1100);
  }, 30000);

  it('700 people reach 16 pt with room between cards and lines', async () => {
    const { individuals, unions } = synthTree(700, 3);
    const layout = await buildPackedTarpLayout({ individuals, unions, measure: m });
    const { cardGap, lineGap } = layout.cramp;
    console.log(`700 people: ${layout.textPt.toFixed(1)} pt, step ${layout.step}, cardGap ${cardGap.toFixed(1)}, lineGap ${lineGap.toFixed(1)}`);
    expect(layout.textPt).toBeGreaterThanOrEqual(16);
    expect(cardGap).toBeGreaterThanOrEqual(6);
    expect(lineGap).toBeGreaterThanOrEqual(5);
  }, 30000);
});
