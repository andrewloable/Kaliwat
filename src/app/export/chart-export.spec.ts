import { describe, it, expect } from 'vitest';
import { planTiles, planTarps, setJpegDpi, TARP, TARP_MIN_TEXT_IN, substituteVars, rasterScale, RASTER_LIMITS, inWindow } from './chart-export';

// A4 printable area in pt, roughly (595x842 minus 24pt margins each side).
const A4_W = 547;
const A4_H = 794;

describe('planTiles', () => {
  it('puts a small tree on a single page', () => {
    const p = planTiles(400, 300, A4_W, A4_H);
    expect(p.cols).toBe(1);
    expect(p.rows).toBe(1);
  });

  it('keeps a tree that exactly fills the page to one page (no float spill)', () => {
    const p = planTiles(A4_W, A4_H, A4_W, A4_H);
    expect(p.cols).toBe(1);
    expect(p.rows).toBe(1);
  });

  it('tiles a very wide tree horizontally, staying one row tall', () => {
    const p = planTiles(5000, 700, A4_W, A4_H, 0.35);
    expect(p.cols).toBeGreaterThan(1);
    expect(p.rows).toBe(1);
    // tiles cover the whole width (connected, no gap)
    expect(p.cols * p.winW).toBeGreaterThanOrEqual(5000);
  });

  it('tiles in both directions for a large tree', () => {
    const p = planTiles(4000, 4000, A4_W, A4_H, 0.35);
    expect(p.cols).toBeGreaterThan(1);
    expect(p.rows).toBeGreaterThan(1);
  });
});

describe('planTarps (6×8 ft)', () => {
  const floor = TARP_MIN_TEXT_IN / 11; // inches per tree unit
  const land = { w: TARP.long - 2 * TARP.margin, h: TARP.short - 2 * TARP.margin };
  const box = (width: number, height: number, x = 0, y = 0) => ({ x, y, width, height });

  it('fits a modest tree on one tarp, sideways when it is wide, scaled up to fill it', () => {
    const p = planTarps(box(3000, 1500));
    expect(p.cols * p.rows).toBe(1);
    expect(p.orientation).toBe('landscape');
    // fills the tarp's width exactly: no blank strip left over on that axis
    expect(p.winW).toBeCloseTo(3000);
    expect(p.scale).toBeGreaterThan(floor);
  });

  it('never shrinks text below the floor: a huge tree goes on several tarps', () => {
    const p = planTarps(box(20000, 3000));
    expect(p.cols * p.rows).toBeGreaterThan(1);
    expect(p.scale).toBeGreaterThanOrEqual(floor * (1 - 1e-9));
    expect(p.cols * p.winW).toBeGreaterThanOrEqual(20000 - 1e-6);
    expect(p.rows * p.winH).toBeGreaterThanOrEqual(3000 - 1e-6);
  });

  it('fills the tarp grid instead of leaving a mostly empty last tarp', () => {
    // just over one tarp wide at the floor scale: 2 tarps, and the tree spans both fully
    const treeW = (land.w / floor) * 1.1;
    const p = planTarps(box(treeW, 500));
    expect(p.cols * p.rows).toBe(2);
    expect(p.cols * p.winW).toBeCloseTo(treeW); // no slack across the row of tarps
  });

  it('turns the tarps when that needs fewer of them', () => {
    // barely wide, but landscape needs 2×2 tarps and portrait only 2×1
    const p = planTarps(box(4200, 4100));
    expect(p.orientation).toBe('portrait');
    expect(p.cols * p.rows).toBe(2);
  });
});

describe('planTarps skips blank tarps', () => {
  const floor = TARP_MIN_TEXT_IN / 11;
  // two tarps wide and two tall at the floor scale, drawing only in two opposite corners
  const tree = { x: 0, y: 0, width: (2 * (TARP.long - 2 * TARP.margin)) / floor, height: (2 * (TARP.short - 2 * TARP.margin)) / floor };
  const pieces = [
    { x: 10, y: 10, width: 200, height: 80 },
    { x: tree.width - 210, y: tree.height - 90, width: 200, height: 80 },
  ];

  it('prints only the tarps that carry part of the drawing', () => {
    const p = planTarps(tree, pieces);
    expect(p.cols * p.rows).toBeGreaterThan(2);
    expect(p.tiles.length).toBe(2);
    // and every piece is on a printed tarp
    for (const b of pieces) {
      expect(p.tiles.some(({ r, c }) => inWindow(b, { x: p.offX + c * p.winW, y: p.offY + r * p.winH, width: p.winW, height: p.winH }))).toBe(true);
    }
  });

  it('prints the whole grid when nothing is measured', () => {
    const p = planTarps(tree);
    expect(p.tiles.length).toBe(p.cols * p.rows);
  });
});

describe('setJpegDpi', () => {
  it('stamps the JFIF density as dots per inch', () => {
    const jfif = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    const out = setJpegDpi(jfif, 300);
    expect(out[13]).toBe(1);
    expect((out[14] << 8) | out[15]).toBe(300);
    expect((out[16] << 8) | out[17]).toBe(300);
  });

  it('leaves a JPEG without a JFIF header alone', () => {
    const exif = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 8, 0x45, 0x78, 0x69, 0x66, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(setJpegDpi(exif.slice(), 300))).toEqual(Array.from(exif));
  });
});

// Guards the blank-PDF bug: svg2pdf can't read `var(--x)`, so fills/strokes
// must be resolved to literal colours before rendering.
describe('substituteVars', () => {
  const palette: Record<string, string> = { '--card': ' #faf6ee ', '--line': '#e7ddc9' };
  const lookup = (name: string) => palette[name] ?? '';

  it('resolves a var() to its (trimmed) colour', () => {
    expect(substituteVars('var(--card)', lookup)).toBe('#faf6ee');
  });

  it('leaves a literal colour untouched', () => {
    expect(substituteVars('#123456', lookup)).toBe('#123456');
    expect(substituteVars('none', lookup)).toBe('none');
  });

  it('falls back to black for an unknown var (never emits an unparseable value)', () => {
    expect(substituteVars('var(--missing)', lookup)).toBe('#000');
  });
});

describe('rasterScale', () => {
  it('renders a chart that fits at 3x', () => {
    expect(rasterScale(1500, 2500)).toBe(3);
  });

  it('shrinks a big chart only as far as the canvas area allows', () => {
    const s = rasterScale(3502, 28632); // the 484-card full tree from a real file
    expect(s).toBeCloseTo(Math.sqrt(268_435_456 / (3502 * 28632)), 6); // ≈1.64x
    expect(3502 * s * 28632 * s).toBeLessThanOrEqual(268_435_456 + 1);
  });

  it('respects a side cap (Firefox fallback)', () => {
    const s = rasterScale(3502, 28632, RASTER_LIMITS[1]);
    expect(28632 * s).toBeLessThanOrEqual(32767);
  });

  it('fits the iOS-safe canvas on the last fallback', () => {
    const lim = RASTER_LIMITS[RASTER_LIMITS.length - 1];
    const s = rasterScale(2566, 5312, lim);
    expect(2566 * s * 5312 * s).toBeLessThanOrEqual(lim.area + 1);
    expect(5312 * s).toBeLessThanOrEqual(lim.side);
  });
});

describe('inWindow', () => {
  const win = { x: 100, y: 100, width: 200, height: 100 };
  it('a piece inside or overlapping the page window shows on that page', () => {
    expect(inWindow({ x: 150, y: 120, width: 20, height: 20 }, win)).toBe(true);
    expect(inWindow({ x: 50, y: 50, width: 60, height: 60 }, win)).toBe(true); // crosses the corner
    expect(inWindow({ x: 0, y: 0, width: 1000, height: 1000 }, win)).toBe(true); // covers the window
  });
  it('a piece outside the window, or only touching its edge, does not', () => {
    expect(inWindow({ x: 400, y: 120, width: 20, height: 20 }, win)).toBe(false);
    expect(inWindow({ x: 300, y: 120, width: 20, height: 20 }, win)).toBe(false); // touches the right edge
    expect(inWindow({ x: 150, y: 0, width: 20, height: 100 }, win)).toBe(false); // touches the top edge
  });
});
