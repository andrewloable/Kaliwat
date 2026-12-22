import { describe, it, expect } from 'vitest';
import { buildLayout, buildCompleteLayout, repeatedPersonMarks, CARD_W, CARD_H, LayoutNode, COMPACT_INDENT } from './pedigree-layout';
import { Individual, Union, UUID } from '../core/model/types';
import { buildWholeLayout } from './whole-layout';
import { generations } from '../core/relate/relate';
import { parseGedcomBytes } from '../gedcom/parser/gedcom-parser';
import { normalizeAst } from '../gedcom/normalize/normalizer';

function makeIndi(id: UUID, given: string, unions: UUID[] = []): Individual {
  return {
    id, names: [{ full: given + ' Test', given, surname: 'Test' }],
    events: [], unions: unions.map(u => ({ unionId: u })),
    mediaIds: [], notes: [],
  };
}

function makeUnion(id: UUID, spouseIds: UUID[], childIds: UUID[]): Union {
  return {
    id, spouseIds, events: [],
    childLinks: childIds.map(cid => ({ childId: cid, citations: [], notes: [] })),
  };
}

describe('pedigree-layout', () => {
  it('returns empty layout for unknown focusId', () => {
    const result = buildLayout('missing', 'pedigree', new Map(), new Map());
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
  });

  it('pedigree: focus+2 parents → 3 nodes, 2 edges, no overlaps', () => {
    const father = makeIndi('F', 'Father');
    const mother = makeIndi('M', 'Mother');
    const child = makeIndi('C', 'Child');
    const union: Union = {
      id: 'U1', spouseIds: ['F', 'M'], events: [],
      childLinks: [{ childId: 'C', citations: [], notes: [] }],
    };
    const individuals = new Map([['F', father], ['M', mother], ['C', child]]);
    const unions = new Map([['U1', union]]);

    const layout = buildLayout('C', 'pedigree', individuals, unions);

    expect(layout.nodes).toHaveLength(3);
    expect(layout.edges).toHaveLength(2);

    // No two nodes overlap (positions are distinct)
    const positions = layout.nodes.map(n => `${n.x},${n.y}`);
    expect(new Set(positions).size).toBe(3);
  });

  it('descendants: focus+2 children → 3 nodes, 2 edges', () => {
    const parent = makeIndi('P', 'Parent', ['U2']);
    const child1 = makeIndi('D1', 'Child1');
    const child2 = makeIndi('D2', 'Child2');
    const union = makeUnion('U2', ['P'], ['D1', 'D2']);

    const individuals = new Map([['P', parent], ['D1', child1], ['D2', child2]]);
    const unions = new Map([['U2', union]]);

    const layout = buildLayout('P', 'descendants', individuals, unions);

    expect(layout.nodes).toHaveLength(3);
    expect(layout.edges).toHaveLength(2);

    // Siblings are at different y positions
    const childNodes = layout.nodes.filter(n => n.id !== 'P');
    expect(childNodes[0].y).not.toBe(childNodes[1].y);
  });

  it('nodes stay within card bounds (y >= 0)', () => {
    const individuals = new Map([
      ['A', makeIndi('A', 'Alice', ['U1'])],
      ['B', makeIndi('B', 'Bob')],
      ['C', makeIndi('C', 'Carol')],
    ]);
    const unions = new Map([['U1', makeUnion('U1', ['A'], ['B', 'C'])]]);

    const layout = buildLayout('A', 'descendants', individuals, unions);
    for (const n of layout.nodes) {
      expect(n.y).toBeGreaterThanOrEqual(0);
      expect(n.x).toBeGreaterThanOrEqual(0);
    }
  });

  it('complete: ancestors left, focus middle, descendants right — all generations present', () => {
    // grandparent → parent → focus → child → grandchild
    const gp = makeIndi('GP', 'Gramps', ['UA']);
    const parent = makeIndi('PA', 'Parent', ['UB']);
    const focus = makeIndi('FO', 'Focus', ['UC']);
    const child = makeIndi('CH', 'Child', ['UD']);
    const grandchild = makeIndi('GC', 'Grandchild');
    const individuals = new Map([
      ['GP', gp], ['PA', parent], ['FO', focus], ['CH', child], ['GC', grandchild],
    ]);
    const unions = new Map([
      ['UA', makeUnion('UA', ['GP'], ['PA'])],
      ['UB', makeUnion('UB', ['PA'], ['FO'])],
      ['UC', makeUnion('UC', ['FO'], ['CH'])],
      ['UD', makeUnion('UD', ['CH'], ['GC'])],
    ]);

    const layout = buildCompleteLayout('FO', individuals, unions);

    // every generation appears exactly once, focus included once
    expect(layout.nodes.map(n => n.id).sort()).toEqual(['CH', 'FO', 'GC', 'GP', 'PA']);
    expect(layout.edges).toHaveLength(4);

    const x = (id: string) => layout.nodes.find(n => n.id === id)!.x;
    // ancestors sit left of the focus, descendants right of it
    expect(x('GP')).toBeLessThan(x('PA'));
    expect(x('PA')).toBeLessThan(x('FO'));
    expect(x('FO')).toBeLessThan(x('CH'));
    expect(x('CH')).toBeLessThan(x('GC'));
    expect(Math.min(...layout.nodes.map(n => n.x))).toBeGreaterThanOrEqual(0);
  });

  it('complete: each partner gets a card with that family\'s children under it', () => {
    // FO+S1 → K1,K2;  FO+S2 → K3;  FO alone → K4
    const people = ['S1', 'S2', 'K1', 'K2', 'K3', 'K4'].map(id => makeIndi(id, id));
    const individuals = new Map([['FO', makeIndi('FO', 'Focus', ['U1', 'U2', 'U3'])], ...people.map(p => [p.id, p] as const)]);
    const unions = new Map([
      ['U1', makeUnion('U1', ['FO', 'S1'], ['K1', 'K2'])],
      ['U2', makeUnion('U2', ['FO', 'S2'], ['K3'])],
      ['U3', makeUnion('U3', ['FO'], ['K4'])],
    ]);

    const layout = buildCompleteLayout('FO', individuals, unions);
    const node = (pid: string) => layout.nodes.find(n => n.person.id === pid)!;
    const parentOf = (pid: string) => {
      const e = layout.edges.find(e => e.targetId === node(pid).id)!;
      return layout.nodes.find(n => n.id === e.sourceId)!.person.id;
    };

    expect(layout.nodes.map(n => n.person.id).sort()).toEqual(['FO', 'K1', 'K2', 'K3', 'K4', 'S1', 'S2']);
    expect(layout.edges.filter(e => e.spouse).map(e => parentOf(layout.nodes.find(n => n.id === e.targetId)!.person.id)))
      .toEqual(['FO', 'FO']);
    expect(['K1', 'K2', 'K3', 'K4'].map(parentOf)).toEqual(['S1', 'S1', 'S2', 'FO']);
    expect(node('S1').x).toBe(node('S2').x);
    expect(node('S1').x).toBeGreaterThan(node('FO').x);
    expect(node('K1').x).toBeGreaterThan(node('S1').x);
    expect(node('K4').x).toBe(node('K1').x); // partnerless family keeps its generation column

    // the plain Descendants view is unchanged: no partner cards
    const desc = buildLayout('FO', 'descendants', individuals, unions);
    expect(desc.nodes.map(n => n.id).sort()).toEqual(['FO', 'K1', 'K2', 'K3', 'K4']);
  });

  it('vertical: descendants run downward and no cards overlap', () => {
    const focus = makeIndi('FO', 'Focus', ['UC']);
    const kids = ['K1', 'K2', 'K3'].map(id => makeIndi(id, id));
    const individuals = new Map([['FO', focus], ...kids.map(k => [k.id, k] as const)]);
    const unions = new Map([['UC', makeUnion('UC', ['FO'], kids.map(k => k.id))]]);

    const layout = buildLayout('FO', 'descendants', individuals, unions, 4, false, true);
    const y = (id: string) => layout.nodes.find(n => n.id === id)!.y;
    for (const k of kids) expect(y(k.id)).toBeGreaterThan(y('FO'));
    expectNoOverlap(layout.nodes);
    expect(layout.edges.every(e => e.vertical)).toBe(true);
  });

  it('vertical ancestors: parents sit above the focus person', () => {
    const individuals = new Map([
      ['GP', makeIndi('GP', 'Grandparent', ['UA'])], ['PA', makeIndi('PA', 'Parent', ['UB'])], ['FO', makeIndi('FO', 'Focus')],
    ]);
    const unions = new Map([['UA', makeUnion('UA', ['GP'], ['PA'])], ['UB', makeUnion('UB', ['PA'], ['FO'])]]);
    const layout = buildLayout('FO', 'pedigree', individuals, unions, 4, false, true);
    const y = (id: string) => layout.nodes.find(n => n.id === id)!.y;
    expect(y('PA')).toBeLessThan(y('FO'));
    expect(y('GP')).toBeLessThan(y('PA'));
    expect(Math.min(...layout.nodes.map(n => n.y))).toBeGreaterThanOrEqual(0);
    expectNoOverlap(layout.nodes);
    // the edge runs from the parent's bottom edge down to the focus person's top edge
    const e = layout.edges.find(e => [e.sourceId, e.targetId].sort().join() === 'FO,PA')!;
    expect(e.y1).toBeCloseTo(y('PA') + CARD_H);
    expect(e.y2).toBeCloseTo(y('FO'));
  });

  it('vertical complete: ancestors sit above the focus, descendants below, no overlaps', () => {
    const individuals = new Map([
      ['GP', makeIndi('GP', 'Grandparent', ['UA'])], ['PA', makeIndi('PA', 'Parent', ['UB'])],
      ['FO', makeIndi('FO', 'Focus', ['UC'])], ['CH', makeIndi('CH', 'Child')],
    ]);
    const unions = new Map([
      ['UA', makeUnion('UA', ['GP'], ['PA'])],
      ['UB', makeUnion('UB', ['PA'], ['FO'])],
      ['UC', makeUnion('UC', ['FO'], ['CH'])],
    ]);
    const layout = buildCompleteLayout('FO', individuals, unions, 100, true);
    const y = (id: string) => layout.nodes.find(n => n.id === id)!.y;
    expect(y('GP')).toBeLessThan(y('PA'));
    expect(y('PA')).toBeLessThan(y('FO'));
    expect(y('FO')).toBeLessThan(y('CH'));
    expect(Math.min(...layout.nodes.map(n => n.y))).toBeGreaterThanOrEqual(0);
    expect(Math.min(...layout.nodes.map(n => n.x))).toBeGreaterThanOrEqual(0);
    expectNoOverlap(layout.nodes);
  });

  describe('compact', () => {
    // one couple with 12 children, each child with one grandchild
    const kids = Array.from({ length: 12 }, (_, i) => `K${i}`);
    const individuals = new Map<UUID, Individual>([
      ['FO', makeIndi('FO', 'Focus', ['UC'])],
      ...kids.map(k => [k, makeIndi(k, k, [`U${k}`])] as const),
      ...kids.map(k => [`G${k}`, makeIndi(`G${k}`, `G${k}`)] as const),
    ]);
    const unions = new Map<UUID, Union>([
      ['UC', makeUnion('UC', ['FO'], kids)],
      ...kids.map(k => [`U${k}`, makeUnion(`U${k}`, [k], [`G${k}`])] as const),
    ]);
    const height = (l: { nodes: LayoutNode[] }) => Math.max(...l.nodes.map(n => n.y)) + CARD_H;

    it('a family\'s children sit side by side in one row', () => {
      const compact = buildLayout('FO', 'descendants', individuals, unions, 4, false, false, true);
      const kidNodes = kids.map(k => compact.nodes.find(n => n.id === k)!);
      expect(new Set(kidNodes.map(n => n.y)).size).toBe(1);   // one row
      expect(new Set(kidNodes.map(n => n.x)).size).toBe(kids.length); // each its own column
    });

    it('is shorter than the normal left→right layout of the same tree', () => {
      const normal = buildLayout('FO', 'descendants', individuals, unions);
      const compact = buildLayout('FO', 'descendants', individuals, unions, 4, false, false, true);
      expect(height(compact)).toBeLessThan(height(normal) * 0.6);
    });

    it('has no overlapping cards and every link leaves the parent\'s bottom edge', () => {
      const compact = buildLayout('FO', 'descendants', individuals, unions, 4, false, false, true);
      expectNoOverlap(compact.nodes);
      const parent = compact.nodes.find(n => n.id === 'FO')!;
      const kidEdges = compact.edges.filter(e => e.sourceId === 'FO');
      expect(kidEdges).toHaveLength(kids.length);
      for (const e of kidEdges) expect(e.y1).toBeCloseTo(parent.y + CARD_H);
    });

    it('first three generations are rows, top to bottom; deeper ones stack beneath, indented', () => {
      // FO → K → G → GG → GGG
      const ind = new Map([['FO', makeIndi('FO', 'FO', ['U1'])], ['K', makeIndi('K', 'K', ['U2'])],
        ['G', makeIndi('G', 'G', ['U3'])], ['GG', makeIndi('GG', 'GG', ['U4'])], ['GGG', makeIndi('GGG', 'GGG')]]);
      const un = new Map([['U1', makeUnion('U1', ['FO'], ['K'])], ['U2', makeUnion('U2', ['K'], ['G'])],
        ['U3', makeUnion('U3', ['G'], ['GG'])], ['U4', makeUnion('U4', ['GG'], ['GGG'])]]);
      const layout = buildLayout('FO', 'descendants', ind, un, 4, false, false, 3);
      const n = (id: string) => layout.nodes.find(x => x.id === id)!;
      // generations 1–3 (FO, K, G) are rows: each one further down
      expect(n('K').y).toBeGreaterThan(n('FO').y);
      expect(n('G').y).toBeGreaterThan(n('K').y);
      // generation 4 (GG) is stacked under G, indented, not further right
      expect(n('GG').x).toBeCloseTo(n('G').x + COMPACT_INDENT);
      expect(n('GG').y).toBeGreaterThan(n('G').y + CARD_H - 1);
      // generation 5 (GGG) stacks under GG, indented again
      expect(n('GGG').x).toBeCloseTo(n('GG').x + COMPACT_INDENT);
      expect(n('GGG').y).toBeGreaterThan(n('GG').y + CARD_H - 1);
      expectNoOverlap(layout.nodes);
    });

    it('a Gen 2 person\'s children sit side by side in a row, and their children stack beneath them', () => {
      // GP (Gen 1) → FO (Gen 2) → three children (Gen 3) → one grandchild each (Gen 4)
      const ids = ['GP', 'FO', 'A', 'B', 'C', 'A1', 'B1', 'C1'];
      const ind = new Map<UUID, Individual>(ids.map(id => [id, makeIndi(id, id)] as const));
      ind.get('GP')!.unions = [{ unionId: 'U0' }];
      ind.get('FO')!.unions = [{ unionId: 'U1' }];
      ['A', 'B', 'C'].forEach(k => { ind.get(k)!.unions = [{ unionId: `U${k}` }]; });
      const un = new Map<UUID, Union>([
        ['U0', makeUnion('U0', ['GP'], ['FO'])],
        ['U1', makeUnion('U1', ['FO'], ['A', 'B', 'C'])],
        ['UA', makeUnion('UA', ['A'], ['A1'])], ['UB', makeUnion('UB', ['B'], ['B1'])], ['UC', makeUnion('UC', ['C'], ['C1'])],
      ]);
      const layout = buildLayout('GP', 'descendants', ind, un, 4, false, false, 3);
      const n = (id: string) => layout.nodes.find(x => x.id === id)!;
      // the three children are side by side in one row, under FO
      expect(new Set(['A', 'B', 'C'].map(k => n(k).y)).size).toBe(1);
      expect(new Set(['A', 'B', 'C'].map(k => n(k).x)).size).toBe(3);
      expect(n('A').y).toBeGreaterThan(n('FO').y);
      // their Gen 4 children stack beneath them, indented
      expect(n('A1').x).toBeCloseTo(n('A').x + COMPACT_INDENT);
      expect(n('A1').y).toBeGreaterThan(n('A').y + CARD_H - 1);
      expectNoOverlap(layout.nodes);
    });

    it('by default the first 4 generations are rows and generation 5 onward cascades', () => {
      // FO (1) → K (2) → G (3) → GG (4) → GGG (5)
      const ind = new Map([['FO', makeIndi('FO', 'FO', ['U1'])], ['K', makeIndi('K', 'K', ['U2'])],
        ['G', makeIndi('G', 'G', ['U3'])], ['GG', makeIndi('GG', 'GG', ['U4'])], ['GGG', makeIndi('GGG', 'GGG')]]);
      const un = new Map([['U1', makeUnion('U1', ['FO'], ['K'])], ['U2', makeUnion('U2', ['K'], ['G'])],
        ['U3', makeUnion('U3', ['G'], ['GG'])], ['U4', makeUnion('U4', ['GG'], ['GGG'])]]);
      const layout = buildLayout('FO', 'descendants', ind, un, 4, false, false, true);
      const n = (id: string) => layout.nodes.find(x => x.id === id)!;
      expect(n('GG').y).toBeGreaterThan(n('G').y);          // generation 4 is a row below G
      expect(n('GG').x).toBeCloseTo(n('G').x);               // centred under G, not indented
      expect(n('GGG').x).toBeCloseTo(n('GG').x + COMPACT_INDENT); // generation 5 cascades
      expect(n('GGG').y).toBeGreaterThan(n('GG').y + CARD_H - 1);
    });

    it('the rows setting moves where the cascade starts', () => {
      const layout = buildLayout('FO', 'descendants', new Map([['FO', makeIndi('FO', 'FO', ['U1'])], ['K', makeIndi('K', 'K', ['U2'])],
        ['G', makeIndi('G', 'G', ['U3'])]]), new Map([['U1', makeUnion('U1', ['FO'], ['K'])], ['U2', makeUnion('U2', ['K'], ['G'])],
        ['U3', makeUnion('U3', ['G'], [])]]), 4, false, false, 2);
      const n = (id: string) => layout.nodes.find(x => x.id === id)!;
      // with 2 rows, K (generation 2) is the last row; G (generation 3) cascades beneath it
      expect(n('G').x).toBeCloseTo(n('K').x + COMPACT_INDENT);
    });

    it('partners sit beside their person in the same row; each family hangs beneath its partner', () => {
      // FO (Gen 1) married to Q (Gen 1); their child K (Gen 2) is under Q, and FO's child M is under FO
      const ind = new Map([['FO', { ...makeIndi('FO', 'FO', ['UF', 'UQ']), sex: 'M' as const }], ['Q', { ...makeIndi('Q', 'Q', ['UQ']), sex: 'F' as const }],
        ['K', makeIndi('K', 'K')], ['M', makeIndi('M', 'M')]]);
      const un = new Map([['UQ', makeUnion('UQ', ['FO', 'Q'], ['K'])], ['UF', makeUnion('UF', ['FO'], ['M'])]]);
      const layout = buildLayout('FO', 'descendants', ind, un, 4, true, false, true);
      const fo = layout.nodes.find(x => x.person?.id === 'FO')!;
      const q = layout.nodes.find(x => x.person?.id === 'Q')!;
      const k = layout.nodes.find(x => x.person?.id === 'K')!;
      expect(q.y).toBeCloseTo(fo.y);          // same row
      expect(q.x).toBeGreaterThan(fo.x);      // beside, to the right
      expect(k.y).toBeGreaterThan(q.y);       // their child is in the row beneath
      expect(k.x).toBeCloseTo(q.x);           // straight under the partner
      expect(layout.edges.find(e => e.spouse)).toBeDefined();
      expectNoOverlap(layout.nodes);
    });

    it('children hang from the female parent, or from each partner when there are several spouses', () => {
      const person = (id: string, sex: 'M' | 'F', unions: string[] = []) => ({ ...makeIndi(id, id, unions), sex });
      const sources = (root: string, people: Individual[], fams: Union[]) => {
        const ind = new Map(people.map(p => [p.id, p] as const));
        const un = new Map(fams.map(u => [u.id, u] as const));
        const l = buildLayout(root, 'descendants', ind, un, 4, true, false, true);
        // partner cards carry a family id ('U1-W'); the person is the part after the last dash
        return l.edges.filter(e => (e.targetId ?? '').startsWith('K')).map(e => (e.sourceId ?? '').split('-').pop()!);
      };
      // one husband, one wife: children from the wife (female)
      expect(sources('H', [person('H', 'M', ['U1']), person('W', 'F', ['U1']), person('K1', 'M')],
        [makeUnion('U1', ['H', 'W'], ['K1'])])).toEqual(['W']);
      // a man with two wives: each wife's children from that wife
      const two = sources('H', [person('H', 'M', ['U1', 'U2']), person('W1', 'F', ['U1']), person('W2', 'F', ['U2']),
        person('K1', 'M'), person('K2', 'M')], [makeUnion('U1', ['H', 'W1'], ['K1']), makeUnion('U2', ['H', 'W2'], ['K2'])]);
      expect(two.sort()).toEqual(['W1', 'W2']);
      // a woman with two husbands: each husband's children from that husband
      const twoH = sources('W', [person('W', 'F', ['U1', 'U2']), person('H1', 'M', ['U1']), person('H2', 'M', ['U2']),
        person('K1', 'M'), person('K2', 'M')], [makeUnion('U1', ['H1', 'W'], ['K1']), makeUnion('U2', ['H2', 'W'], ['K2'])]);
      expect(twoH.sort()).toEqual(['H1', 'H2']);
    });

    it('in a cascade, each wife\'s children cascade beneath that wife, not beneath the husband', () => {
      const person = (id: string, sex: 'M' | 'F', unions: string[] = []) => ({ ...makeIndi(id, id, unions), sex });
      const ind = new Map<string, Individual>([['H', person('H', 'M', ['U1', 'U2'])], ['W1', person('W1', 'F', ['U1'])],
        ['W2', person('W2', 'F', ['U2'])], ['K1', makeIndi('K1', 'K1')], ['K2', makeIndi('K2', 'K2')]]);
      const un = new Map<string, Union>([['U1', makeUnion('U1', ['H', 'W1'], ['K1'])], ['U2', makeUnion('U2', ['H', 'W2'], ['K2'])]]);
      // one row only, so the children cascade
      const layout = buildLayout('H', 'descendants', ind, un, 4, true, false, 1);
      const at = (id: string) => layout.nodes.find(n => n.person?.id === id)!;
      const w1 = at('W1'), w2 = at('W2'), k1 = at('K1'), k2 = at('K2');
      expect(k1.x).toBeGreaterThan(w1.x);
      expect(k1.x).toBeLessThan(w1.x + CARD_W);     // starts under wife 1
      expect(k2.x).toBeGreaterThan(w2.x);
      expect(k2.x).toBeLessThan(w2.x + CARD_W);     // starts under wife 2
      expect(k2.x).toBeGreaterThan(k1.x);
      expectNoOverlap(layout.nodes);
    });

    it('a cascade link runs down a spine beside the parent, never through the child cards', () => {
      const layout = buildLayout('FO', 'descendants', new Map([['FO', makeIndi('FO', 'FO', ['U1'])], ['K', makeIndi('K', 'K', ['U2'])],
        ['G', makeIndi('G', 'G', ['U3'])], ['GG', makeIndi('GG', 'GG', ['U4'])], ['GGG', makeIndi('GGG', 'GGG')]]),
        new Map([['U1', makeUnion('U1', ['FO'], ['K'])], ['U2', makeUnion('U2', ['K'], ['G'])],
          ['U3', makeUnion('U3', ['G'], ['GG'])], ['U4', makeUnion('U4', ['GG'], ['GGG'])]]), 4, false, false, 3);
      const gg = layout.nodes.find(n => n.id === 'GG')!;
      const ladder = layout.edges.find(e => e.targetId === 'GGG')!;
      expect(ladder.ladder).toBe(true);
      expect(ladder.x1).toBeGreaterThan(gg.x - 1);          // spine starts inside the parent's card
      expect(ladder.x1).toBeLessThan(gg.x + COMPACT_INDENT); // ...and runs left of the child cards
      expect(ladder.x2).toBeCloseTo(layout.nodes.find(n => n.id === 'GGG')!.x);
    });

    it('siblings that cascade stay together in one column, with no overlaps', () => {
      // G has 40 children, each with no descendants: far too tall for one column
      const kids = Array.from({ length: 40 }, (_, i) => `C${i}`);
      const ind = new Map<UUID, Individual>([['FO', makeIndi('FO', 'FO', ['U1'])], ['K', makeIndi('K', 'K', ['U2'])],
        ['G', makeIndi('G', 'G', ['U3'])], ...kids.map(k => [k, makeIndi(k, k)] as const)]);
      const un = new Map<UUID, Union>([['U1', makeUnion('U1', ['FO'], ['K'])], ['U2', makeUnion('U2', ['K'], ['G'])],
        ['U3', makeUnion('U3', ['G'], kids)]]);
      const layout = buildLayout('FO', 'descendants', ind, un, 4, false, false, 3);
      const columns = new Set(kids.map(k => layout.nodes.find(n => n.id === k)!.x));
      expect(columns.size).toBe(1); // all forty in one column
      expectNoOverlap(layout.nodes);
    });

    it('complete compact: ancestors above the focus, descendants below, no overlaps', () => {
      const ind = new Map(individuals);
      ind.set('PA', makeIndi('PA', 'Parent', ['UP']));
      ind.set('GP', makeIndi('GP', 'Grandparent'));
      const un = new Map(unions);
      un.set('UP', makeUnion('UP', ['PA'], ['FO']));
      un.set('UG', makeUnion('UG', ['GP'], ['PA']));
      const layout = buildCompleteLayout('FO', ind, un, 100, false, true);
      const y = (id: string) => layout.nodes.find(n => n.id === id)!.y;
      expect(y('GP')).toBeLessThan(y('PA'));
      expect(y('PA')).toBeLessThan(y('FO'));
      expect(y('FO')).toBeLessThan(y('K0'));
      expectNoOverlap(layout.nodes);
    });
  });

  it('avoids infinite loop on circular reference (same person in two generations)', () => {
    // Person A is a parent AND appears as a child (GEDCOM inconsistency)
    const a = makeIndi('A', 'Alice', ['U1']);
    const b = makeIndi('B', 'Bob');
    // U1 lists A as parent AND child
    const union = makeUnion('U1', ['A', 'B'], ['A']);

    const individuals = new Map([['A', a], ['B', b]]);
    const unions = new Map([['U1', union]]);

    // Should not infinite-loop; seen set prevents revisiting
    const layout = buildLayout('A', 'descendants', individuals, unions, 3);
    expect(layout.nodes.length).toBeGreaterThan(0);
  });
});

/** No two cards may overlap, using the real card size (CARD_W × CARD_H). */
function expectNoOverlap(nodes: LayoutNode[]): void {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const apart = a.x + CARD_W <= b.x || b.x + CARD_W <= a.x || a.y + CARD_H <= b.y || b.y + CARD_H <= a.y;
      expect(apart, `${a.id} overlaps ${b.id}`).toBe(true);
    }
  }
}

describe('whole-layout', () => {
  async function sample(): Promise<{ iMap: Map<UUID, Individual>; uMap: Map<UUID, Union> }> {
    // @ts-expect-error node built-in: the project has no node types, the test runner still provides it
    const fs = await import('node:fs');
    const { model } = normalizeAst(parseGedcomBytes(new Uint8Array(fs.readFileSync('test/fixtures/sample-anon.ged'))).ast);
    return { iMap: model.individuals, uMap: model.unions };
  }
  /** Pairs of cards that overlap, found through a grid of card-sized cells. */
  function overlaps(nodes: LayoutNode[]): string[] {
    const cells = new Map<string, LayoutNode[]>();
    for (const n of nodes) {
      const key = `${Math.floor(n.x / CARD_W)},${Math.floor(n.y / CARD_H)}`;
      cells.set(key, [...(cells.get(key) ?? []), n]);
    }
    const out: string[] = [];
    for (const n of nodes) {
      const cx = Math.floor(n.x / CARD_W), cy = Math.floor(n.y / CARD_H);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const m of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (m.id <= n.id) continue;
          if (Math.abs(m.x - n.x) < CARD_W && Math.abs(m.y - n.y) < CARD_H) out.push(`${n.id}/${m.id}`);
        }
      }
    }
    return out;
  }
  const family = () => {
    const a = makeIndi('A', 'Ana', ['U1']), b = makeIndi('B', 'Ben', ['U1']), c = makeIndi('C', 'Cara'), d = makeIndi('D', 'Dino');
    return { iMap: new Map([a, b, c, d].map((p) => [p.id, p])), uMap: new Map([['U1', makeUnion('U1', ['A', 'B'], ['C', 'D'])]]) };
  };

  it('everyone: every person appears exactly once', async () => {
    const { iMap, uMap } = await sample();
    const { nodes } = buildWholeLayout(iMap, uMap, null, true);
    expect(nodes).toHaveLength(1771);
    expect(new Set(nodes.map((n) => n.id)).size).toBe(1771);
  });

  it('everyone: no two cards overlap, top to bottom and left to right', async () => {
    const { iMap, uMap } = await sample();
    expect(overlaps(buildWholeLayout(iMap, uMap, null, true).nodes)).toEqual([]);
    expect(overlaps(buildWholeLayout(iMap, uMap, null, false).nodes)).toEqual([]);
  });

  it('everyone: generations line up, children after their parents', async () => {
    const { iMap, uMap } = await sample();
    const gen = generations([...iMap.values()], [...uMap.values()]);
    for (const [vertical, axis] of [[true, 'y'], [false, 'x']] as const) {
      const at = new Map(buildWholeLayout(iMap, uMap, null, vertical).nodes.map((n) => [n.id, n[axis]]));
      const byGen = new Map<number, Set<number>>();
      for (const [id, v] of at) byGen.set(gen.get(id)!, (byGen.get(gen.get(id)!) ?? new Set()).add(v));
      for (const values of byGen.values()) expect(values.size).toBe(1);
      for (const u of uMap.values()) for (const s of u.spouseIds) for (const c of u.childLinks) {
        if (gen.get(c.childId) === gen.get(s)! + 1) expect(at.get(c.childId)!).toBeGreaterThan(at.get(s)!);
      }
    }
  });

  it('everyone: spouses sit side by side and the children hang from the couple', () => {
    const { iMap, uMap } = family();
    const { nodes, edges } = buildWholeLayout(iMap, uMap, null, true);
    const at = (id: string) => nodes.find((n) => n.id === id)!;
    expect(at('A').y).toBe(at('B').y);
    const [left, right] = [at('A'), at('B')].sort((p, q) => p.x - q.x);
    expect(right.x - left.x).toBe(CARD_W + 40);
    expect(edges.filter((e) => e.spouse && e.sideBySide)).toHaveLength(1);
    const mid = (left.x + CARD_W + right.x) / 2;
    for (const c of ['C', 'D']) {
      const e = edges.find((x) => x.targetId === c && x.elbow)!;
      expect(e.x1).toBe(mid);
      expect(e.x2).toBe(at(c).x + CARD_W / 2);
      expect(at(c).y).toBeGreaterThan(at('A').y);
    }
    expect(new Set(edges.map((e) => e.id)).size).toBe(edges.length);
  });

  it('everyone: unconnected groups are drawn too, the larger one first', () => {
    const p = makeIndi('P', 'Pia', ['F1']), q = makeIndi('Q', 'Quin', ['F1']), r = makeIndi('R', 'Rex');
    const s = makeIndi('S', 'Sol', ['F2']), t = makeIndi('T', 'Tess', ['F2']);
    const iMap = new Map([s, t, p, q, r].map((x) => [x.id, x]));
    const uMap = new Map([['F1', makeUnion('F1', ['P', 'Q'], ['R'])], ['F2', makeUnion('F2', ['S', 'T'], [])]]);
    const { nodes } = buildWholeLayout(iMap, uMap, null, true);
    expect(nodes.map((n) => n.id).sort()).toEqual(['P', 'Q', 'R', 'S', 'T']);
    const box = (ids: string[]) => {
      const ns = nodes.filter((n) => ids.includes(n.id));
      return { min: Math.min(...ns.map((n) => n.x)), max: Math.max(...ns.map((n) => n.x + CARD_W)) };
    };
    const big = box(['P', 'Q', 'R']), small = box(['S', 'T']);
    expect(big.max).toBeLessThan(small.min);
  });

  it('everyone: independent of the selected person', async () => {
    const { iMap, uMap } = await sample();
    const ids = [...iMap.keys()];
    const place = (focus: string | null) => buildWholeLayout(iMap, uMap, focus, true).nodes.map((n) => `${n.id}:${n.x},${n.y}`);
    const none = place(null);
    expect(place(ids[0])).toEqual(none);
    expect(place(ids[900])).toEqual(none);
    // Everyone of the oldest generation, where a "selected person's family first" ordering would show.
    const gen = generations([...iMap.values()], [...uMap.values()]);
    for (const id of ids.filter((x) => gen.get(x) === 1)) expect(place(id)).toEqual(none);
    const withFocus = buildWholeLayout(iMap, uMap, ids[900], true).nodes;
    expect(withFocus.filter((n) => n.isFocus).map((n) => n.id)).toEqual([ids[900]]);
  });

  it('everyone: fast enough for the bundled 1771-person tree', async () => {
    const { iMap, uMap } = await sample();
    const t0 = performance.now();
    buildWholeLayout(iMap, uMap, null, true);
    buildWholeLayout(iMap, uMap, null, false);
    expect((performance.now() - t0) / 2).toBeLessThan(1000);
  });
});

describe('whole-layout marriages between families', () => {
  it('partners placed apart are joined by a bow, not a line behind other cards', () => {
    // Two families; A (child of the first) marries B (child of the second): both have parents, so they sit apart.
    const ids = ['P1', 'Q1', 'A', 'P2', 'Q2', 'B'];
    const iMap = new Map(ids.map((id) => [id, makeIndi(id, id, id === 'A' || id === 'B' ? ['AB'] : [id.endsWith('1') ? 'F1' : 'F2'])]));
    const uMap = new Map([
      ['F1', makeUnion('F1', ['P1', 'Q1'], ['A'])], ['F2', makeUnion('F2', ['P2', 'Q2'], ['B'])], ['AB', makeUnion('AB', ['A', 'B'], [])],
    ]);
    const { nodes, edges } = buildWholeLayout(iMap, uMap, null, true);
    const at = (id: string) => nodes.find((n) => n.id === id)!;
    const e = edges.find((x) => x.id === 'AB-spouses')!;
    expect(e).toMatchObject({ spouse: true, arc: true });
    const [l, r] = [at('A'), at('B')].sort((p, q) => p.x - q.x);
    expect([e.x1, e.y1, e.x2, e.y2]).toEqual([l.x + CARD_W / 2, l.y, r.x + CARD_W / 2, r.y]);
    expect(edges.filter((x) => x.sideBySide).map((x) => x.id).sort()).toEqual(['F1-spouses', 'F2-spouses']);
  });
});

describe('repeatedPersonMarks', () => {
  // Z → A, C.  A → X, C → Y.  X and Y are partners with child K (cousins who married).
  const people = [
    makeIndi('Z', 'Z', ['U1']), makeIndi('A', 'A', ['UA']), makeIndi('C', 'C', ['UC']),
    makeIndi('WA', 'WA', ['UA']), makeIndi('WC', 'WC', ['UC']),
    makeIndi('X', 'X', ['UXY']), makeIndi('Y', 'Y', ['UXY']), makeIndi('K', 'K'),
  ];
  const individuals = new Map(people.map(p => [p.id, p] as const));
  const unions = new Map([
    ['U1', makeUnion('U1', ['Z'], ['A', 'C'])],
    ['UA', makeUnion('UA', ['A', 'WA'], ['X'])],
    ['UC', makeUnion('UC', ['C', 'WC'], ['Y'])],
    ['UXY', makeUnion('UXY', ['X', 'Y'], ['K'])],
  ]);

  it('finds people drawn on two cards because their cousin partner sits in another branch', () => {
    const layout = buildCompleteLayout('Z', individuals, unions);
    expect(new Set(layout.nodes.map(n => n.id)).size).toBe(layout.nodes.length); // card ids stay unique
    expect([...repeatedPersonMarks(layout.nodes).keys()].sort()).toEqual(['X', 'Y']);
  });

  it('is empty when nobody is drawn twice', () => {
    const plain = buildCompleteLayout('A', individuals, new Map([...unions].filter(([id]) => id !== 'UXY')));
    expect(repeatedPersonMarks(plain.nodes).size).toBe(0);
  });
});

// X (a son of A) married his cousin Y (a daughter of C); both are descendants of Z.
describe('children of a cousin couple are drawn on one side', () => {
  const sexed = (id: string, sex: 'M' | 'F', unions: string[] = []) => ({ ...makeIndi(id, id, unions), sex });
  function tree(opts: { cFirst?: boolean; xSecondWife?: boolean; ySecondHusband?: boolean; wifeListedFirstHusbandSexUnknown?: boolean } = {}) {
    const people = [
      makeIndi('Z', 'Z', ['U1']), sexed('A', 'M', ['UA']), sexed('C', 'F', ['UC']), sexed('WA', 'F', ['UA']), sexed('HC', 'M', ['UC']),
      { ...sexed('X', 'M', ['UXY', ...(opts.xSecondWife ? ['UXW'] : [])]), ...(opts.wifeListedFirstHusbandSexUnknown ? { sex: 'U' as const } : {}) },
      sexed('Y', 'F', ['UXY', ...(opts.ySecondHusband ? ['UYH'] : [])]),
      makeIndi('K', 'K'), sexed('W2', 'F', ['UXW']), sexed('H2', 'M', ['UYH']),
    ];
    const unions = new Map([
      ['U1', makeUnion('U1', ['Z'], opts.cFirst ? ['C', 'A'] : ['A', 'C'])],
      ['UA', makeUnion('UA', ['A', 'WA'], ['X'])],
      ['UC', makeUnion('UC', ['HC', 'C'], ['Y'])],
      ['UXY', makeUnion('UXY', opts.wifeListedFirstHusbandSexUnknown ? ['Y', 'X'] : ['X', 'Y'], ['K'])],
      ...(opts.xSecondWife ? [['UXW', makeUnion('UXW', ['X', 'W2'], [])] as const] : []),
      ...(opts.ySecondHusband ? [['UYH', makeUnion('UYH', ['H2', 'Y'], [])] as const] : []),
    ]);
    return buildCompleteLayout('Z', new Map(people.map((p) => [p.id, p] as const)), unions);
  }
  // The card K hangs from: 'UXY-Y' is Y's partner card in X's branch (father's side), 'UXY-X' is X's in Y's branch.
  const kHangsFrom = (l: ReturnType<typeof tree>) => l.edges.filter((e) => e.targetId === 'K').map((e) => e.sourceId);

  it('on the father\'s side, whichever branch is drawn first', () => {
    expect(kHangsFrom(tree())).toEqual(['UXY-Y']);
    expect(kHangsFrom(tree({ cFirst: true }))).toEqual(['UXY-Y']);
  });

  it('the couple still shows in the mother\'s branch, without the children', () => {
    const l = tree({ cFirst: true });
    expect(l.nodes.some((n) => n.id === 'UXY-X')).toBe(true);
    expect(l.edges.filter((e) => e.sourceId === 'UXY-X')).toEqual([]);
  });

  it('a woman is never taken for the father: listed first, with the husband\'s sex not recorded, the husband is the father', () => {
    expect(kHangsFrom(tree({ wifeListedFirstHusbandSexUnknown: true, cFirst: true }))).toEqual(['UXY-Y']);
  });

  it('on the wife\'s side when the father has several wives', () => {
    expect(kHangsFrom(tree({ xSecondWife: true }))).toEqual(['UXY-X']);
  });

  it('on the husband\'s side when the mother has several husbands', () => {
    expect(kHangsFrom(tree({ ySecondHusband: true, cFirst: true }))).toEqual(['UXY-Y']);
  });

  it('numbers each person drawn twice; both cards of a person share the number', () => {
    const l = tree();
    const marks = repeatedPersonMarks(l.nodes);
    expect(new Set([marks.get('X'), marks.get('Y')])).toEqual(new Set([1, 2]));
    expect(marks.has('K')).toBe(false);
  });
});
