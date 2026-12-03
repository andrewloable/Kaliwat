// Draw a packed tarp layout (layout/tarp-layout.ts) as one SVG and export it as a 6x8 ft PNG.

import { Individual, Union, UUID } from '../core/model/types';
import {
  AV, FONT, LH, PADT, PADX, PHOTO_GAP, PackedLayout, Measure, buildPackedTarpLayout,
} from '../layout/tarp-layout';
import {
  RASTER_LIMITS, TARP, TARP_DPI, embedPhotos, fitTarp, rasterizeSheet, save, substituteVars,
} from './chart-export';

export const SERIF = "'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif";
export const SANS = "'Avenir Next','Segoe UI',Helvetica,Arial,sans-serif";
const LINE = 2.6; // connector stroke

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const n = (x: number) => +x.toFixed(2);

/** An elbow with rounded corners (radius up to 6, less where the run is shorter). */
function elbow(l: { x0: number; y0: number; ym: number; x1: number; y1: number }): string {
  const dx = l.x1 - l.x0;
  const r = Math.min(6, Math.abs(dx) / 2, l.ym - l.y0, l.y1 - l.ym);
  if (r < 0.5) return `M${n(l.x0)},${n(l.y0)} V${n(l.ym)} H${n(l.x1)} V${n(l.y1)}`;
  const s = Math.sign(dx);
  return (
    `M${n(l.x0)},${n(l.y0)} V${n(l.ym - r)} Q${n(l.x0)},${n(l.ym)} ${n(l.x0 + s * r)},${n(l.ym)}` +
    ` H${n(l.x1 - s * r)} Q${n(l.x1)},${n(l.ym)} ${n(l.x1)},${n(l.ym + r)} V${n(l.y1)}`
  );
}

/**
 * The layout as a standalone SVG string: a white background the size of the layout, then lines, union markers and
 * cards. Colours stay `var(--x)` (resolve them with substituteVars). `photos` maps a person to an image URL.
 */
export function renderTarpSvg(layout: PackedLayout, photos: Map<UUID, string>): string {
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(layout.w)} ${n(layout.h)}">`,
    `<rect x="0" y="0" width="${n(layout.w)}" height="${n(layout.h)}" fill="#ffffff"/>`,
    `<g fill="none" stroke="var(--ink-soft)" stroke-width="${LINE}">`,
  ];
  for (const l of layout.lines) {
    const d =
      l.kind === 'V'
        ? `M${n(l.x)},${n(l.y1)} V${n(l.y2)}`
        : l.kind === 'H'
          ? `M${n(l.x1)},${n(l.y)} H${n(l.x2)}`
          : elbow(l);
    out.push(`<path d="${d}"/>`);
  }
  out.push('</g>');
  for (const m of layout.markers) {
    out.push(
      `<circle cx="${n(m.x)}" cy="${n(m.y)}" r="${n(m.r)}" fill="var(--paper-2)" stroke="var(--accent)" stroke-width="1.5"/>`,
      `<text x="${n(m.x)}" y="${n(m.y)}" text-anchor="middle" dominant-baseline="central" font-size="${n(m.r * 1.1)}" fill="var(--accent)">⚭</text>`,
    );
  }
  layout.cards.forEach((c, i) => {
    const t = layout.text.get(c.id)!;
    const photo = c.opt.photo ? photos.get(c.id) : undefined;
    const tx = PADX + (c.opt.photo ? AV + PHOTO_GAP : 0);
    const rows = c.opt.lines.length + (c.opt.inline ? 0 : 1);
    const top = Math.max(PADT, (c.h - rows * LH) / 2);
    const base = (row: number) => n(top + 11.5 + row * LH);
    const sans = `font-family="${SANS}" font-size="${FONT}" fill="var(--ink-soft)"`;
    const tailRow = c.opt.inline ? c.opt.lines.length - 1 : c.opt.lines.length;
    out.push(
      `<g class="card-node" transform="translate(${n(c.x)},${n(c.y)})" aria-label="${esc(t.name)}">`,
      `<rect width="${c.w}" height="${c.h}" rx="8" fill="var(--card)" stroke="var(--line)" stroke-width="1"/>`,
    );
    if (photo) {
      const cy = n(c.h / 2);
      out.push(
        `<clipPath id="av-${i}"><circle cx="${PADX + AV / 2}" cy="${cy}" r="${AV / 2}"/></clipPath>`,
        `<image href="${esc(photo)}" x="${PADX}" y="${n(c.h / 2 - AV / 2)}" width="${AV}" height="${AV}" clip-path="url(#av-${i})" preserveAspectRatio="xMidYMid slice"/>`,
      );
    }
    out.push(
      `<text font-family="${SERIF}" font-size="${FONT}" fill="var(--ink)">` +
        c.opt.lines.map((ln, r) => `<tspan x="${tx}" y="${base(r)}">${esc(ln)}</tspan>`).join('') +
        '</text>',
    );
    if (t.years) out.push(`<text x="${tx}" y="${base(tailRow)}" ${sans}>${esc(t.years)}</text>`);
    out.push(`<text x="${c.w - PADX}" y="${base(tailRow)}" text-anchor="end" ${sans}>${esc(t.gen)}</text>`, '</g>');
  });
  out.push('</svg>');
  return out.join('');
}

export interface PackedTarpResult {
  textPt: number;
  meetsTarget: boolean;
  cards: number;
  /** People with a photo that is not downloaded: their card prints without one. */
  missingPhotos: number;
}

/**
 * Lay out `individuals` (the people the tree view shows) packed onto one 6x8 ft tarp and save
 * family-tree-tarp-6x8ft-packed.png at actual size on white. The layout yields between ladder steps (no worker:
 * simpler, and each step takes well under a second for ~1000 people).
 */
export async function exportPackedTarp(args: {
  individuals: Map<UUID, Individual>;
  unions: Map<UUID, Union>;
  gen?: Map<UUID, number>;
  photoUrl: (mediaId: string) => Promise<string | null>;
}): Promise<PackedTarpResult> {
  await document.fonts.ready;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  const measure: Measure = (s, f) => {
    ctx.font = `${FONT}px ${f === 'serif' ? SERIF : SANS}`;
    return ctx.measureText(s).width * 1.02; // safety margin against renderer differences
  };
  const photos = new Map<UUID, string>();
  let missingPhotos = 0;
  await Promise.all(
    [...args.individuals.values()].map(async (p) => {
      if (!p.mediaIds.length) return;
      const url = await args.photoUrl(p.mediaIds[0]).catch(() => null);
      if (url) photos.set(p.id, url);
      else missingPhotos++;
    }),
  );
  const layout = await buildPackedTarpLayout({
    individuals: args.individuals,
    unions: args.unions,
    gen: args.gen,
    measure,
    hasPhoto: (id) => photos.has(id),
    pause: () => new Promise((r) => setTimeout(r)),
  });
  const cs = getComputedStyle(document.documentElement);
  const markup = substituteVars(renderTarpSvg(layout, photos), (name) => cs.getPropertyValue(name));
  const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement as unknown as SVGSVGElement;
  await embedPhotos(svg);

  const fit = fitTarp(layout.w, layout.h);
  const [sheetW, sheetH] = fit.orientation === 'landscape' ? [TARP.long, TARP.short] : [TARP.short, TARP.long];
  const win = {
    x: -(fit.winW - layout.w) / 2,
    y: -(fit.winH - layout.h) / 2,
    width: fit.winW,
    height: fit.winH,
  };
  let lastError: unknown;
  for (const lim of RASTER_LIMITS) {
    const dpi = Math.floor(Math.min(TARP_DPI, lim.side / TARP.long, Math.sqrt(lim.area / (TARP.long * TARP.short))));
    try {
      const png = await rasterizeSheet(svg, win, dpi, sheetW, sheetH, '', '#ffffff');
      save(png, 'family-tree-tarp-6x8ft-packed.png');
      return { textPt: layout.textPt, meetsTarget: layout.meetsTarget, cards: layout.cards.length, missingPhotos };
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}
