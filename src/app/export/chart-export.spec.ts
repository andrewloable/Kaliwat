import { describe, it, expect } from 'vitest';
import { planTiles, setPngDpi, fitTarp, TARP, substituteVars, rasterScale, RASTER_LIMITS, inWindow } from './chart-export';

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

describe('fitTarp', () => {
  const cw = TARP.long - 2 * TARP.margin, ch = TARP.short - 2 * TARP.margin;

  it('prints a wide drawing sideways, filling the tarp width', () => {
    const f = fitTarp(4000, 1000);
    expect(f.orientation).toBe('landscape');
    expect(f.scale).toBeCloseTo(cw / 4000);
    expect(f.winW).toBeCloseTo(4000); // no slack across
    expect(f.winH).toBeGreaterThan(1000); // the slack is top and bottom
  });

  it('prints a tall drawing upright, as large as it fits', () => {
    const f = fitTarp(1000, 3000);
    expect(f.orientation).toBe('portrait');
    expect(f.scale).toBeCloseTo(Math.min(ch / 1000, cw / 3000));
  });

  it('picks the orientation that prints larger, even for a nearly square drawing', () => {
    // 1000×1100 is (barely) tall, yet upright it is limited by the 71 in width; sideways by the 71 in height
    const f = fitTarp(1000, 1100);
    expect(f.scale).toBeCloseTo(Math.max(Math.min(cw / 1000, ch / 1100), Math.min(ch / 1000, cw / 1100)));
  });
});

describe('setPngDpi', () => {
  // a minimal PNG: signature, IHDR (1×1), an old pHYs, IEND
  const chunk = (type: string, data: number[]) => {
    const body = [...type].map((c) => c.charCodeAt(0)).concat(data);
    return [0, 0, 0, data.length, ...body, 0, 0, 0, 0]; // CRC unchecked by the parser under test
  };
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    ...chunk('pHYs', [0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]),
    ...chunk('IEND', []),
  ]);
  const chunks = (b: Uint8Array) => {
    const out: { type: string; data: Uint8Array; crc: number }[] = [];
    for (let at = 8; at < b.length;) {
      const v = new DataView(b.buffer, b.byteOffset + at);
      const len = v.getUint32(0);
      out.push({ type: String.fromCharCode(...b.subarray(at + 4, at + 8)), data: b.subarray(at + 8, at + 8 + len), crc: v.getUint32(8 + len) });
      at += 12 + len;
    }
    return out;
  };

  it('puts one pHYs straight after IHDR at the given dots per inch', () => {
    const c = chunks(setPngDpi(png, 150));
    expect(c.map((x) => x.type)).toEqual(['IHDR', 'pHYs', 'IEND']);
    const v = new DataView(c[1].data.buffer, c[1].data.byteOffset);
    expect(v.getUint32(0)).toBe(5906); // 150 dpi in pixels per metre
    expect(v.getUint32(4)).toBe(5906);
    expect(c[1].data[8]).toBe(1); // metre
  });

  it('writes a valid CRC (the standard check value of "pHYs" + data)', () => {
    const c = chunks(setPngDpi(png, 150))[1];
    // CRC-32 of the ASCII string "123456789" is the well-known 0xCBF43926; check the table with it first
    const crcOf = (bytes: number[]) => {
      let x = 0xffffffff;
      for (const b of bytes) { x ^= b; for (let k = 0; k < 8; k++) x = x & 1 ? 0xedb88320 ^ (x >>> 1) : x >>> 1; }
      return (x ^ 0xffffffff) >>> 0;
    };
    expect(crcOf([...'123456789'].map((ch) => ch.charCodeAt(0)))).toBe(0xcbf43926);
    expect(c.crc).toBe(crcOf([0x70, 0x48, 0x59, 0x73, ...c.data]));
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
