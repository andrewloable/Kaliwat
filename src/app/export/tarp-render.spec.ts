import { describe, it, expect } from 'vitest';
import { Individual, Union, UUID } from '../core/model/types';
import { buildPackedTarpLayout } from '../layout/tarp-layout';
import { renderTarpSvg } from './tarp-render';
import { TARP_DPI, setPngDpi } from './chart-export';

const m = (s: string) => s.length * 7.5;

const person = (id: string, name: string, media: string[] = [], unions: string[] = []): Individual => ({
  id, names: [{ full: name }], mediaIds: media, unions: unions.map((unionId) => ({ unionId })), notes: [],
  events: [{ type: 'BIRT', date: '1920', citations: [], notes: [] }],
});

async function render(people: Individual[], unions: Union[] = [], photos = new Map<UUID, string>()) {
  const layout = await buildPackedTarpLayout({
    individuals: new Map(people.map((p) => [p.id, p])),
    unions: new Map(unions.map((u) => [u.id, u])),
    measure: m,
    hasPhoto: (id) => photos.has(id),
  });
  return { layout, svg: renderTarpSvg(layout, photos) };
}

describe('tarp-render', () => {
  it('no initials on photo-less cards', async () => {
    const plain = await render([person('A', 'Person 1 Alba')]);
    expect(plain.svg).not.toContain('<circle');
    expect(plain.svg).not.toContain('clipPath');
    expect(plain.svg).not.toMatch(/>PA</); // no initials text
    const withPhoto = await render([person('A', 'Person 1 Alba', ['M1'])], [], new Map([['A', 'data:image/png;base64,AAAA']]));
    expect(withPhoto.svg.match(/<image/g)).toHaveLength(1);
    expect(withPhoto.svg).toContain('clip-path="url(#av-0)"');
  });

  it('all text is 14 units', async () => {
    const u: Union = { id: 'U', spouseIds: ['A', 'B'], events: [], childLinks: [{ childId: 'C', citations: [], notes: [] }] };
    const { svg } = await render(
      [person('A', 'Person 1 Alba & Bento', [], ['U']), person('B', 'Person 2 Corazon', [], ['U']), person('C', 'Person 3 Dalisay')],
      [u],
    );
    const cards = svg.match(/<g class="card-node"[\s\S]*?<\/g>/g)!;
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      const sizes = [...card.matchAll(/font-size="([^"]+)"/g)].map((x) => x[1]);
      expect(sizes.length).toBeGreaterThanOrEqual(3); // name, years, Gen
      expect(new Set(sizes)).toEqual(new Set(['14']));
    }
    expect(svg).toContain('Alba &#38; Bento'); // names are escaped, not dropped
  });

  it('export: white background and dpi', async () => {
    const { svg, layout } = await render([person('A', 'Person 1 Alba')]);
    expect(svg).toMatch(new RegExp(`^<svg [^>]*><rect x="0" y="0" width="${layout.w}" height="${layout.h}" fill="#ffffff"/>`));
    // the PNG carries 150 DPI: a pHYs chunk straight after IHDR, pixels per metre on both axes
    const chunk = (type: string, data: number[]) => [0, 0, 0, data.length, ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ...chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
      ...chunk('IEND', []),
    ]);
    const out = setPngDpi(png, TARP_DPI);
    const v = new DataView(out.buffer);
    expect(String.fromCharCode(...out.subarray(37, 41))).toBe('pHYs');
    expect(v.getUint32(41)).toBe(5906);
    expect(v.getUint32(45)).toBe(5906);
    expect(out[49]).toBe(1);
  });
});
