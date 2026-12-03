// Export the on-screen family tree chart (whatever mode is showing, the whole
// drawing rather than the visible window) as PDF, SVG or JPG.
//
// PDF:
// The trick for "connected across pages": we don't re-slice the tree into
// per-page chunks. We build ONE offscreen <svg> holding the whole drawing, then
// render each page from a different viewBox window over the SAME coordinate
// space. Tiles abut exactly in tree units, so an edge crossing a page boundary
// continues on the next page and lines up — no seams to stitch.

export type PageFormat = 'a4' | 'a3' | 'a2' | 'letter' | 'legal' | 'tabloid';

export interface TilePlan {
  cols: number;
  rows: number;
  winW: number; // tree units visible per page horizontally
  winH: number; // tree units visible per page vertically
}

/**
 * Decide the page grid. Fit the whole tree onto one page when that keeps it at
 * least `minScale` (pt per tree-unit) readable; otherwise hold the scale at
 * `minScale` and tile across as many pages as needed. `contentW/H` is the
 * printable area (page minus margins), in the same pt units.
 */
export function planTiles(
  treeW: number,
  treeH: number,
  contentW: number,
  contentH: number,
  minScale = 0.35,
): TilePlan {
  const fitScale = Math.min(contentW / treeW, contentH / treeH);
  const scale = Math.max(fitScale, minScale);
  const winW = contentW / scale;
  const winH = contentH / scale;
  // tiny epsilon so a tree that exactly fills a page doesn't spill to a 2nd one
  const cols = Math.max(1, Math.ceil(treeW / winW - 1e-6));
  const rows = Math.max(1, Math.ceil(treeH / winH - 1e-6));
  return { cols, rows, winW, winH };
}

const MARGIN = 24; // pt

/** Replace every `var(--x)` in `value` using `lookup`; falls back to black. */
export function substituteVars(value: string, lookup: (name: string) => string): string {
  return value.replace(/var\((--[\w-]+)\)/g, (_, name) => lookup(name).trim() || '#000');
}

/**
 * svg2pdf can't parse `var(--x)` in fill/stroke attributes (it reads the raw
 * attribute, not the computed style), so it paints nothing and the page comes
 * out blank. Resolve every var() against :root to a literal colour first.
 */
function inlineCssVars(root: SVGGElement): void {
  const cs = getComputedStyle(document.documentElement);
  const lookup = (name: string) => cs.getPropertyValue(name);
  for (const el of Array.from(root.querySelectorAll<SVGElement>('*'))) {
    for (const attr of ['fill', 'stroke'] as const) {
      const v = el.getAttribute(attr);
      if (v && v.includes('var(')) el.setAttribute(attr, substituteVars(v, lookup));
    }
  }
}

const svgNS = 'http://www.w3.org/2000/svg';

export interface Box { x: number; y: number; width: number; height: number }

/** Whether a piece of the drawing shows inside a page's window (sharing only an edge does not count). */
export function inWindow(box: Box, win: Box): boolean {
  return box.x < win.x + win.width && box.x + box.width > win.x && box.y < win.y + win.height && box.y + box.height > win.y;
}

/** Each top-level piece of the drawing (card, connector, ⚭) with its box, its own translate added. Needs layout. */
function measurePieces(g: SVGGElement): { el: Element; box: Box }[] {
  return Array.from(g.children).map((el) => {
    const b = (el as SVGGraphicsElement).getBBox();
    const m = (el as SVGGraphicsElement).transform?.baseVal.consolidate()?.matrix;
    return { el, box: { x: b.x + (m?.e ?? 0), y: b.y + (m?.f ?? 0), width: b.width, height: b.height } };
  });
}

/** A print-ready copy of the chart layer: no zoom/pan, no ✎ pencils, literal colours. */
function printableClone(layer: SVGGElement): SVGGElement {
  const clone = layer.cloneNode(true) as SVGGElement;
  clone.removeAttribute('transform'); // drop the live zoom/pan
  clone.querySelectorAll('.card-edit').forEach((el) => el.remove()); // no ✎ pencils in print
  for (const el of [clone, ...Array.from(clone.querySelectorAll('*'))]) {
    for (const a of Array.from(el.attributes)) if (a.name.startsWith('_ng')) el.removeAttribute(a.name); // Angular scoping noise
  }
  inlineCssVars(clone);
  return clone;
}

/** Export a rendered chart layer (the <g> holding cards + edges) to a PDF download. */
export async function exportTreePdf(layer: SVGGElement, pageSize: PageFormat): Promise<void> {
  const clone = printableClone(layer);

  // Host svg must be in the document so CSS custom properties (var(--card)…)
  // resolve and getBBox() works.
  const host = document.createElementNS(svgNS, 'svg');
  host.style.position = 'fixed';
  host.style.left = '-99999px';
  host.style.top = '0';
  host.appendChild(clone);
  document.body.appendChild(host);

  try {
    const bbox = clone.getBBox();
    if (!bbox.width || !bbox.height) return;
    const pad = 16;
    const treeX = bbox.x - pad;
    const treeY = bbox.y - pad;
    const treeW = bbox.width + pad * 2;
    const treeH = bbox.height + pad * 2;

    const { jsPDF } = await import('jspdf');
    const { svg2pdf } = await import('svg2pdf.js');

    const orientation = treeW >= treeH ? 'landscape' : 'portrait';
    const pdf = new jsPDF({ unit: 'pt', format: pageSize, orientation });
    const pw = pdf.internal.pageSize.getWidth();
    const ph = pdf.internal.pageSize.getHeight();
    const cw = pw - MARGIN * 2;
    const ch = ph - MARGIN * 2;

    const { cols, rows, winW, winH } = planTiles(treeW, treeH, cw, ch);
    // centre the page grid over the tree (extra space splits evenly)
    const offX = treeX - (cols * winW - treeW) / 2;
    const offY = treeY - (rows * winH - treeH) / 2;

    host.setAttribute('width', `${cw}`);
    host.setAttribute('height', `${ch}`);

    // Each page gets only the pieces (cards, connectors, ⚭ markers) that show on it: rendering the whole
    // drawing on every page made a 1771-person tree take 100 s and 184 MB. A piece crossing a page edge is on
    // both pages, so the pages still join up. Boxes are measured once, with a card's own translate added.
    const pieces = measurePieces(clone);
    const page = document.createElementNS(svgNS, 'g');
    host.replaceChildren(page);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r || c) pdf.addPage(pageSize, orientation);
        const vx = offX + c * winW;
        const vy = offY + r * winH;
        const win = { x: vx, y: vy, width: winW, height: winH };
        page.replaceChildren(...pieces.filter((p) => inWindow(p.box, win)).map((p) => p.el.cloneNode(true)));
        host.setAttribute('viewBox', `${vx} ${vy} ${winW} ${winH}`);
        await svg2pdf(host, pdf, { x: MARGIN, y: MARGIN, width: cw, height: ch });
      }
    }
    pdf.save('family-tree.pdf');
  } finally {
    host.remove();
  }
}

// ── SVG / JPG ────────────────────────────────────────────────────────────────

export interface RasterLimits { side: number; area: number } // canvas px
// Largest canvas tried first, then smaller ones when the browser refuses it.
// Measured SVG→canvas→JPEG (2026-10): Chromium 149 and WebKit 26.5 manage
// 268M px (e.g. 4096×65535); Firefox 151 manages 537M px but fails to encode a
// 65535px-tall JPEG (38000 works); iOS Safari caps the area at 16.7M px.
export const RASTER_LIMITS: RasterLimits[] = [
  { side: 65535, area: 268_435_456 },
  { side: 32767, area: 268_435_456 },
  { side: 16384, area: 64e6 },
  { side: 4096, area: 16_777_216 },
];

/**
 * JPG resolution in px per tree unit: 3× for crisp text when zoomed, reduced
 * only as far as needed for the whole chart to fit one canvas within `lim`.
 */
export function rasterScale(w: number, h: number, lim: RasterLimits = RASTER_LIMITS[0]): number {
  return Math.min(3, lim.side / w, lim.side / h, Math.sqrt(lim.area / (w * h)));
}

function save(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function paperColour(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() || '#ffffff';
}

/** Photos are blob: URLs that die outside this page; embed them as data: URIs. */
async function embedPhotos(root: SVGElement): Promise<void> {
  await Promise.all(Array.from(root.querySelectorAll('image')).map(async (img) => {
    const href = img.getAttribute('href');
    if (!href?.startsWith('blob:')) return;
    const blob = await (await fetch(href)).blob();
    const dataUrl = await new Promise<string>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.readAsDataURL(blob);
    });
    img.setAttribute('href', dataUrl);
  }));
}

/** A self-contained <svg> of the whole chart on a paper background, plus its extent. */
async function standaloneSvg(layer: SVGGElement): Promise<{ svg: SVGSVGElement; x: number; y: number; w: number; h: number; boxes: Box[] }> {
  const clone = printableClone(layer);
  await embedPhotos(clone);
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('xmlns', svgNS);
  svg.appendChild(clone);
  svg.style.position = 'fixed';
  svg.style.left = '-99999px';
  document.body.appendChild(svg); // getBBox needs layout
  const b = clone.getBBox();
  const boxes = measurePieces(clone).map((p) => p.box);
  svg.remove();
  svg.removeAttribute('style');
  const pad = 16;
  const [x, y, w, h] = [b.x - pad, b.y - pad, b.width + pad * 2, b.height + pad * 2];
  const bg = document.createElementNS(svgNS, 'rect');
  for (const [k, v] of Object.entries({ x, y, width: w, height: h, fill: paperColour() })) bg.setAttribute(k, `${v}`);
  svg.insertBefore(bg, clone);
  return { svg, x, y, w, h, boxes };
}

function serialize(svg: SVGSVGElement, x: number, y: number, w: number, h: number, pxW: number, pxH: number): string {
  svg.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
  svg.setAttribute('width', `${pxW}`);
  svg.setAttribute('height', `${pxH}`);
  return new XMLSerializer().serializeToString(svg);
}

/** Export the whole chart as one vector .svg (sharp at any zoom, photos embedded). */
export async function exportTreeSvg(layer: SVGGElement): Promise<void> {
  const { svg, x, y, w, h } = await standaloneSvg(layer);
  if (!w || !h) return;
  save(new Blob([serialize(svg, x, y, w, h, Math.ceil(w), Math.ceil(h))], { type: 'image/svg+xml' }), 'family-tree.svg');
}

/** Draw the chart to a JPEG at `scale` px per tree unit; throws if the browser refuses the canvas. */
async function rasterize(svg: SVGSVGElement, x: number, y: number, w: number, h: number, scale: number): Promise<Blob> {
  const pxW = Math.floor(w * scale);
  const pxH = Math.floor(h * scale);
  const url = URL.createObjectURL(new Blob([serialize(svg, x, y, w, h, pxW, pxH)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = pxW;
    canvas.height = pxH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas unavailable');
    ctx.fillStyle = paperColour();
    ctx.fillRect(0, 0, pxW, pxH);
    // an over-limit canvas can fail silently (stays transparent) instead of throwing
    if (ctx.getImageData(0, 0, 1, 1).data[3] !== 255) throw new Error('canvas too large');
    ctx.drawImage(img, 0, 0, pxW, pxH);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('canvas too large');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Export the whole chart as one high-resolution family-tree.jpg (see
 * rasterScale), stepping down to a smaller canvas if the browser refuses one.
 */
export async function exportTreeJpg(layer: SVGGElement): Promise<void> {
  const { svg, x, y, w, h } = await standaloneSvg(layer);
  if (!w || !h) return;
  let lastError: unknown;
  for (const lim of RASTER_LIMITS) {
    try {
      return save(await rasterize(svg, x, y, w, h, rasterScale(w, h, lim)), 'family-tree.jpg');
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

// ── Tarpaulin JPG (6×8 ft) ───────────────────────────────────────────────────

/** A 6×8 ft tarp, in inches. The margin is the hem/grommet strip left blank. */
export const TARP = { long: 96, short: 72, margin: 0.5 };
// The smallest card text is 11 tree units ("Gen n"); it must print at least ¼ in
// tall (18 pt), legible from a couple of metres. Names (14 units) come out larger.
// ponytail: calibration knobs — raise TARP_MIN_TEXT_IN if a test print reads small, TARP_DPI if it looks soft.
export const TARP_MIN_TEXT_IN = 0.25;
const SMALLEST_TEXT_UNITS = 11;
export const TARP_DPI = 100; // usual for large-format tarp printing (viewed from > 1 m)

export interface TarpPlan {
  orientation: 'landscape' | 'portrait';
  cols: number;
  rows: number;
  scale: number; // inches per tree unit, ≥ the readability floor
  winW: number; // tree units per tarp (printable area), horizontally
  winH: number;
  offX: number; // tree coordinates of the grid's top-left corner
  offY: number;
  /** The grid cells that carry part of the drawing: only these get printed. */
  tiles: { r: number; c: number }[];
}

/**
 * The cheapest print that holds the whole tree with the smallest text at least
 * TARP_MIN_TEXT_IN tall: fewest tarps that carry any of the drawing (`pieces`;
 * a grid cell left blank is not printed), then the grid and orientation that
 * print it largest, i.e. leave the least blank tarp. The tree is scaled up to
 * fill the chosen grid, never left at the minimum size with an empty strip.
 */
export function planTarps(tree: Box, pieces: Box[] = [], minScale = TARP_MIN_TEXT_IN / SMALLEST_TEXT_UNITS): TarpPlan {
  let best: TarpPlan | null = null;
  for (const orientation of ['landscape', 'portrait'] as const) {
    const cw = (orientation === 'landscape' ? TARP.long : TARP.short) - TARP.margin * 2;
    const ch = (orientation === 'landscape' ? TARP.short : TARP.long) - TARP.margin * 2;
    // at the floor scale this grid holds the tree, so no answer needs more cols or rows
    const maxC = Math.max(1, Math.ceil((tree.width * minScale) / cw - 1e-9));
    const maxR = Math.max(1, Math.ceil((tree.height * minScale) / ch - 1e-9));
    for (let cols = 1; cols <= maxC; cols++) {
      for (let rows = 1; rows <= maxR; rows++) {
        const scale = Math.min((cols * cw) / tree.width, (rows * ch) / tree.height);
        if (scale < minScale * (1 - 1e-9)) continue;
        const winW = cw / scale;
        const winH = ch / scale;
        // centre the grid over the tree (only the axis the tree doesn't fill has slack)
        const offX = tree.x - (cols * winW - tree.width) / 2;
        const offY = tree.y - (rows * winH - tree.height) / 2;
        const used = new Set<number>();
        if (!pieces.length) for (let i = 0; i < cols * rows; i++) used.add(i);
        for (const p of pieces) {
          // the cells this piece overlaps (touching an edge only does not count, as in inWindow)
          const c0 = Math.max(0, Math.floor((p.x - offX) / winW));
          const c1 = Math.min(cols - 1, Math.ceil((p.x + p.width - offX) / winW) - 1);
          const r0 = Math.max(0, Math.floor((p.y - offY) / winH));
          const r1 = Math.min(rows - 1, Math.ceil((p.y + p.height - offY) / winH) - 1);
          for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) used.add(r * cols + c);
        }
        const n = used.size;
        if (!best || n < best.tiles.length || (n === best.tiles.length && scale > best.scale)) {
          const tiles = [...used].sort((i, j) => i - j).map((i) => ({ r: Math.floor(i / cols), c: i % cols }));
          best = { orientation, cols, rows, scale, winW, winH, offX, offY, tiles };
        }
      }
    }
  }
  return best!;
}

/** Mark a canvas JPEG as `dpi` (JFIF density) so print software opens it at 6×8 ft, not at 72 dpi. */
export function setJpegDpi(jpeg: Uint8Array, dpi: number): Uint8Array {
  // SOI, APP0 marker, length, "JFIF\0", version, then units(1) Xdensity(2) Ydensity(2)
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0 && String.fromCharCode(...jpeg.subarray(6, 10)) === 'JFIF') {
    jpeg[13] = 1; // dots per inch
    jpeg[14] = jpeg[16] = dpi >> 8;
    jpeg[15] = jpeg[17] = dpi & 0xff;
  }
  return jpeg;
}

/** One tarp sheet: the tree window drawn into the printable area, paper-coloured hem around it. */
async function rasterizeSheet(svg: SVGSVGElement, win: Box, dpi: number, sheetW: number, sheetH: number, label: string): Promise<Blob> {
  const m = Math.round(TARP.margin * dpi);
  const W = Math.round(sheetW * dpi);
  const H = Math.round(sheetH * dpi);
  const url = URL.createObjectURL(new Blob([serialize(svg, win.x, win.y, win.width, win.height, W - 2 * m, H - 2 * m)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas unavailable');
    ctx.fillStyle = paperColour();
    ctx.fillRect(0, 0, W, H);
    if (ctx.getImageData(0, 0, 1, 1).data[3] !== 255) throw new Error('canvas too large');
    ctx.drawImage(img, m, m, W - 2 * m, H - 2 * m);
    if (label) {
      // in the hem: where this sheet hangs
      ctx.fillStyle = '#888';
      ctx.font = `${Math.round(m * 0.45)}px sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.fillText(label, m, m / 2);
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) throw new Error('canvas too large');
    return new Blob([setJpegDpi(new Uint8Array(await blob.arrayBuffer()), dpi) as BlobPart], { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Export the chart for printing on 6×8 ft tarpaulins as JPG at actual size:
 * one family-tree-tarp-6x8ft.jpg when one tarp holds it readably, else a .zip of
 * one JPG per tarp (named by row and column) that hang edge to edge.
 * Returns the number of tarps.
 */
export async function exportTreeTarp(layer: SVGGElement): Promise<number> {
  const { svg, x, y, w, h, boxes } = await standaloneSvg(layer);
  if (!w || !h) return 0;
  const plan = planTarps({ x, y, width: w, height: h }, boxes);
  const [sheetW, sheetH] = plan.orientation === 'landscape' ? [TARP.long, TARP.short] : [TARP.short, TARP.long];
  const n = plan.tiles.length;
  const pad = (k: number, of: number) => `${k}`.padStart(`${of}`.length, '0');
  const sheets: { name: string; blob: Blob }[] = [];
  for (const [i, { r, c }] of plan.tiles.entries()) {
    const win = { x: plan.offX + c * plan.winW, y: plan.offY + r * plan.winH, width: plan.winW, height: plan.winH };
    const label = n > 1 ? `Tarp ${i + 1} of ${n} · row ${r + 1} of ${plan.rows}, column ${c + 1} of ${plan.cols}` : '';
    let blob: Blob | null = null;
    let lastError: unknown;
    // full DPI where the browser allows that canvas, else as much as it allows
    for (const lim of RASTER_LIMITS) {
      const dpi = Math.floor(Math.min(TARP_DPI, lim.side / TARP.long, Math.sqrt(lim.area / (TARP.long * TARP.short))));
      try {
        blob = await rasterizeSheet(svg, win, dpi, sheetW, sheetH, label);
        break;
      } catch (e) {
        lastError = e;
      }
    }
    if (!blob) throw lastError;
    sheets.push({ name: `family-tree-tarp-6x8ft-row${pad(r + 1, plan.rows)}-col${pad(c + 1, plan.cols)}.jpg`, blob });
  }
  if (n === 1) {
    save(sheets[0].blob, 'family-tree-tarp-6x8ft.jpg');
  } else {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    for (const s of sheets) zip.file(s.name, s.blob); // JPEG is already compressed
    save(await zip.generateAsync({ type: 'blob' }), `family-tree-tarp-6x8ft-${n}-tarps.zip`);
  }
  return n;
}
