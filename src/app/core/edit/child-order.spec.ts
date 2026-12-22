import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { TreeStore } from '../tree-store/tree.store';
import { EditService } from './edit.service';
import { PersistenceService } from '../db/persistence.service';
import { buildLayout } from '../../layout/pedigree-layout';

describe('EditService.moveChild', () => {
  let store: TreeStore;
  let service: EditService;
  let scheduleWrite: ReturnType<typeof vi.fn>;
  let father: string, a: string, b: string, c: string, family: string;
  const mk = (given: string, sex: 'M' | 'F') => service.createIndividual({ given, surname: 'S', sex });
  const fam = (id = family) => store.unions().find((u) => u.id === id)!;
  const order = (id = family) => fam(id).childLinks.map((l) => l.childId);

  beforeEach(() => {
    scheduleWrite = vi.fn();
    TestBed.configureTestingModule({
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite } }],
    });
    store = TestBed.inject(TreeStore);
    service = TestBed.inject(EditService);
    store.setTreeId('child-order-tree');
    father = mk('Father', 'M');
    const mother = mk('Mother', 'F');
    service.linkSpouses(father, mother);
    family = store.unions().find((u) => u.spouseIds.includes(father))!.id;
    a = service.addChild(father, { given: 'A', surname: 'S', sex: 'M' }, family);
    b = service.addChild(father, { given: 'B', surname: 'S', sex: 'F' }, family);
    c = service.addChild(father, { given: 'C', surname: 'S', sex: 'M' }, family);
    expect(order()).toEqual([a, b, c]);
  });

  it('later', () => {
    scheduleWrite.mockClear();
    service.moveChild(family, a, 1);
    expect(order()).toEqual([b, a, c]);
    expect(scheduleWrite).toHaveBeenCalled();
  });

  it('earlier', () => {
    service.moveChild(family, c, -1);
    expect(order()).toEqual([a, c, b]);
  });

  it('ends-do-nothing', () => {
    scheduleWrite.mockClear();
    service.moveChild(family, a, -1);
    service.moveChild(family, c, 1);
    expect(order()).toEqual([a, b, c]);
    expect(scheduleWrite).not.toHaveBeenCalled();
  });

  it('unknown-ids', () => {
    expect(() => service.moveChild('no-such-family', a, 1)).not.toThrow();
    expect(() => service.moveChild(family, father, 1)).not.toThrow();
    expect(order()).toEqual([a, b, c]);
  });

  it('link-data-moves-too', () => {
    const f = fam();
    store.upsertUnion({
      ...f,
      childLinks: f.childLinks.map((l) => (l.childId === a ? { childId: a, pedi: 'adopted', notes: ['n'], citations: [], status: undefined } : l)),
    });
    service.moveChild(family, a, 1);
    const moved = fam().childLinks[1];
    expect(moved.childId).toBe(a);
    expect(moved.pedi).toBe('adopted');
    expect(moved.notes).toEqual(['n']);
  });

  it('other-families-untouched', () => {
    const p = mk('P', 'M');
    const q = mk('Q', 'F');
    service.linkSpouses(p, q);
    const other = store.unions().find((u) => u.spouseIds.includes(p))!.id;
    service.addChild(p, { given: 'X', surname: 'S', sex: 'M' }, other);
    service.addChild(p, { given: 'Y', surname: 'S', sex: 'F' }, other);
    const before = fam(other);
    service.moveChild(family, a, 1);
    expect(fam(other)).toBe(before);
  });

  it('tree-view-follows', () => {
    // Left-to-right layout: siblings are stacked, so their top-to-bottom order is their y order.
    const rowOrder = () => {
      const l = buildLayout(father, 'descendants', new Map(store.individuals().map((i) => [i.id, i])),
        new Map(store.unions().map((u) => [u.id, u])));
      return l.nodes.filter((n) => [a, b, c].includes(n.id)).sort((m, n) => m.y - n.y).map((n) => n.id);
    };
    expect(rowOrder()).toEqual([a, b, c]);
    service.moveChild(family, a, 1);
    expect(rowOrder()).toEqual([b, a, c]);
  });
});
