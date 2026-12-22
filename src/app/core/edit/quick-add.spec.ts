import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { TreeStore } from '../tree-store/tree.store';
import { EditService } from './edit.service';
import { PersistenceService } from '../db/persistence.service';

describe('EditService relative builders take form data', () => {
  let store: TreeStore;
  let service: EditService;
  const person = (id: string) => store.individuals().find((i) => i.id === id)!;
  const union = (id: string) => store.unions().find((u) => u.id === id)!;
  const mk = (given: string, sex: 'M' | 'F') => service.createIndividual({ given, surname: 'S', sex });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite: vi.fn() } }],
    });
    store = TestBed.inject(TreeStore);
    service = TestBed.inject(EditService);
    store.setTreeId('quickadd-tree');
  });

  it('addChild files the child under the chosen family only', () => {
    const mother = mk('Mother', 'F');
    service.linkSpouses(mother, mk('Jose', 'M'));
    service.linkSpouses(mother, mk('Pedro', 'M'));
    const [u1, u2] = store.unions().filter((u) => u.spouseIds.includes(mother));
    const kid = service.addChild(mother, { given: 'Kid', surname: 'Cruz', sex: 'M' }, u2.id);
    expect(union(u2.id).childLinks.map((c) => c.childId)).toEqual([kid]);
    expect(union(u1.id).childLinks).toHaveLength(0);
    expect(person(kid).names[0].full).toBe('Kid Cruz');
    expect(person(kid).sex).toBe('M');
  });

  it('addSpouse with data', () => {
    const a = mk('A', 'M');
    const b = service.addSpouse(a, { given: 'B', surname: '', sex: 'F' });
    expect(person(b).sex).toBe('F');
    expect(store.unions().some((u) => u.spouseIds.includes(a) && u.spouseIds.includes(b))).toBe(true);
  });

  it('addParent and addSibling with data', () => {
    const c = mk('C', 'M');
    const dad = service.addParent(c, { given: 'Dad', surname: 'S', sex: 'M' });
    expect(person(dad).names[0].full).toBe('Dad S');
    const sis = service.addSibling(c, { given: 'Sis', surname: 'S', sex: 'F' });
    expect(person(sis).names[0].full).toBe('Sis S');
    expect(store.unions().some((u) => u.childLinks.some((l) => l.childId === c) && u.childLinks.some((l) => l.childId === sis))).toBe(true);
  });

  it('still creates a blank person without data', () => {
    const p = mk('P', 'M');
    const kid = service.addChild(p);
    expect(person(kid).names[0].full).toBe('');
    expect(person(kid).sex).toBe('U');
  });
  // connecting people who are already in the tree (cousins who married)
  it('addParentChild with a family files the existing child under that family, not the first one', () => {
    const mother = mk('Mother', 'F');
    service.linkSpouses(mother, mk('Jose', 'M'));
    service.linkSpouses(mother, mk('Pedro', 'M'));
    const [u1, u2] = store.unions().filter((u) => u.spouseIds.includes(mother));
    const kid = mk('Kid', 'M');
    expect(service.addParentChild(mother, kid, true, u2.id)).toBeNull();
    expect(union(u2.id).childLinks.map((c) => c.childId)).toEqual([kid]);
    expect(union(u1.id).childLinks).toHaveLength(0);
  });

  it('attachParent makes an existing person the second parent of a one-parent family', () => {
    const x = mk('X', 'M'), y = mk('Y', 'F');
    const k = service.addChild(x, { given: 'K', surname: 'S', sex: 'M' });
    const before = store.unions().length;
    expect(service.attachParent(k, y)).toBeNull();
    const fam = store.unions().find((u) => u.childLinks.some((c) => c.childId === k))!;
    expect([...fam.spouseIds].sort()).toEqual([x, y].sort());
    expect(store.unions()).toHaveLength(before);
    expect(person(y).unions.map((r) => r.unionId)).toContain(fam.id);
  });

  it('attachParent refuses themselves, a descendant and a parent they already have', () => {
    const x = mk('X', 'M');
    const k = service.addChild(x, { given: 'K', surname: 'S', sex: 'M' });
    expect(service.attachParent(k, k)?.kind).toBe('self-parent');
    expect(service.attachParent(x, k)?.kind).toBe('cycle');
    expect(service.attachParent(k, x)?.kind).toBe('duplicate');
  });

  describe('a link that would make someone their own ancestor is refused, and nothing changes', () => {
    const add = (given: string, parent?: string, sex: 'M' | 'F' = 'M') =>
      (parent ? service.addChild(parent, { given, surname: 'S', sex }) : mk(given, sex));
    const refused = (link: () => ReturnType<EditService['attachParent']>) => {
      const before = JSON.stringify([store.individuals(), store.unions()]);
      expect(link()?.kind).toBe('cycle');
      expect(JSON.stringify([store.individuals(), store.unions()])).toBe(before);
    };

    it('a sibling as the second parent', () => {
      const mom = add('Mom', undefined, 'F'), c = add('C', mom), sib = add('Sib', mom);
      refused(() => service.attachParent(c, sib));
    });

    it('a nephew as the second parent', () => {
      const mom = add('Mom', undefined, 'F'), c = add('C', mom), sib = add('Sib', mom), nephew = add('Nephew', sib);
      refused(() => service.attachParent(c, nephew));
    });

    it('an ancestor of the other parent, or the other parent, as a child', () => {
      const gran = add('Gran', undefined, 'F'), wife = add('Wife', gran, 'F'), dad = add('Dad');
      service.linkSpouses(dad, wife);
      const family = store.unions().find((u) => u.spouseIds.includes(dad))!.id;
      refused(() => service.addParentChild(dad, gran, true, family));
      refused(() => service.addParentChild(dad, wife, true, family));
    });

    it('someone else is still accepted: an uncle by marriage, and a cousin as a child', () => {
      const mom = add('Mom', undefined, 'F'), c = add('C', mom), sib = add('Sib', mom), inLaw = add('InLaw');
      service.linkSpouses(sib, inLaw);
      expect(service.attachParent(c, inLaw)).toBeNull();
      const cousin = add('Cousin', add('Aunt', undefined, 'F'));
      expect(service.addParentChild(inLaw, cousin)).toBeNull();
    });
  });

  it('connecting to a parent whose only family has no one else keeps the parent linked to the child', () => {
    const p = mk('P', 'M'), q = mk('Q', 'F'), c = mk('C', 'M');
    // a family with only a husband, as a family file can hold
    store.upsertUnion({ id: 'ULONE', spouseIds: [p], events: [], childLinks: [] });
    store.upsertIndividual({ ...person(p), unions: [{ unionId: 'ULONE' }] });
    service.addParentChild(q, c, false);
    service.addParentChild(q, mk('Sib', 'M'), false);
    expect(service.addParentChild(p, c)).toBeNull();
    const fam = store.unions().find((u) => u.childLinks.some((l) => l.childId === c))!;
    expect(fam.spouseIds).toContain(p);
    expect(person(p).unions.map((r) => r.unionId)).toContain(fam.id); // else the tree never draws C under P
  });

  it('attachParent puts the child in the family the couple already has, not a second one', () => {
    const x = mk('X', 'M'), y = mk('Y', 'F');
    const k = service.addChild(x, { given: 'K', surname: 'S', sex: 'M' }); // K with X only
    service.linkSpouses(x, y);                                               // later X and Y become partners
    expect(service.attachParent(k, y)).toBeNull();
    const couple = store.unions().filter((u) => u.spouseIds.includes(x) && u.spouseIds.includes(y));
    expect(couple).toHaveLength(1);
    expect(couple[0].childLinks.map((l) => l.childId)).toEqual([k]);
    expect(store.unions().filter((u) => u.childLinks.some((l) => l.childId === k))).toHaveLength(1);
  });
  it('attachParent keeps the child\'s own link (pedigree, notes, sources) when it moves them into the couple\'s family', () => {
    const x = mk('X', 'M'), y = mk('Y', 'F');
    const k = service.addChild(x, { given: 'K', surname: 'S', sex: 'M' });
    const solo = store.unions().find((u) => u.childLinks.some((l) => l.childId === k))!;
    store.upsertUnion({ ...solo, childLinks: [{ childId: k, pedi: 'adopted', status: 'proven', citations: ['S1'], notes: ['From the baptism record'] }] });
    service.linkSpouses(x, y);
    expect(service.attachParent(k, y)).toBeNull();
    const couple = store.unions().find((u) => u.spouseIds.includes(x) && u.spouseIds.includes(y))!;
    expect(couple.childLinks).toEqual([{ childId: k, pedi: 'adopted', status: 'proven', citations: ['S1'], notes: ['From the baptism record'] }]);
  });
  it('setAdopted marks one child link adopted and back, keeping its notes and sources', () => {
    const x = mk('X', 'M');
    const a = service.addChild(x, { given: 'A', surname: 'S', sex: 'M' });
    const b = service.addChild(x, { given: 'B', surname: 'S', sex: 'F' });
    const fam = store.unions().find((u) => u.childLinks.some((l) => l.childId === a))!;
    store.upsertUnion({ ...fam, childLinks: fam.childLinks.map((l) => (l.childId === a ? { ...l, notes: ['n'] } : l)) });
    const link = (id: string) => union(fam.id).childLinks.find((l) => l.childId === id)!;
    service.setAdopted(fam.id, a, true);
    expect([link(a).pedi, link(b).pedi]).toEqual(['adopted', undefined]);
    expect(link(a).notes).toEqual(['n']);
    service.setAdopted(fam.id, a, false);
    expect(link(a).pedi).toBeUndefined();
  });
  it('setDeceased writes a bare "1 DEAT Y" and takes only a bare one away', () => {
    const p = mk('P', 'M');
    const deat = () => person(p).rawRef!.children.filter((c) => c.tag === 'DEAT');
    service.setDeceased(p, true);
    expect(deat().map((c) => c.value)).toEqual(['Y']);
    expect(person(p).events.filter((e) => e.type === 'DEAT')).toHaveLength(1);
    service.setDeceased(p, true); // twice is still one
    expect(deat()).toHaveLength(1);
    service.setDeceased(p, false);
    expect(deat()).toEqual([]);
    expect(person(p).events.some((e) => e.type === 'DEAT')).toBe(false);
    // a death with a date stays: the date says the person died
    service.updateIndividual(p, { given: 'P', surname: 'S', sex: 'M', deathDate: '2001' });
    service.setDeceased(p, false);
    expect(person(p).events.find((e) => e.type === 'DEAT')?.date).toBe('2001');
  });
});
