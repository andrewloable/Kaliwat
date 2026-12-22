import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { TreeStore } from '../tree-store/tree.store';
import { EditService } from './edit.service';
import { PersistenceService } from '../db/persistence.service';
import { GedcomNode } from '../model/types';

/** "Combine with…" merges two records of one real person. */
describe('EditService.combinePeople', () => {
  let store: TreeStore;
  let service: EditService;
  const person = (id: string) => store.individuals().find((i) => i.id === id);
  const n = (level: number, tag: string, value?: string, children: GedcomNode[] = []): GedcomNode =>
    ({ level, tag, value, children });
  const mk = (given: string, sex: 'M' | 'F' | 'U' = 'M', birthDate?: string) =>
    service.createIndividual({ given, surname: 'Cruz', sex, birthDate });
  const raw = (id: string) => person(id)!.rawRef!;
  const tags = (id: string) => raw(id).children.map((c) => c.tag);

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite: vi.fn() } }],
    });
    store = TestBed.inject(TreeStore);
    service = TestBed.inject(EditService);
    store.setTreeId('combine-tree');
  });

  it('combining into a person without a name takes the other name, and leaves no empty NAME line', () => {
    const keep = service.createIndividual({ given: '', surname: '', sex: 'U' });
    const drop = mk('Juan', 'M', '1901');
    expect(service.combinePeople(keep, drop)).toBeNull();
    expect(person(keep)!.names.map((x) => x.full)).toEqual(['Juan Cruz']);
    expect(raw(keep).children.filter((c) => c.tag === 'NAME').map((c) => c.value)).toEqual(['Juan /Cruz/']);
  });

  it('a name line without text that holds something else stays, after the real name', () => {
    const keep = service.createIndividual({ given: '', surname: '', sex: 'U' });
    raw(keep).children.find((c) => c.tag === 'NAME')!.children.push(n(2, 'NICK', 'Jun'));
    expect(service.combinePeople(keep, mk('Juan'))).toBeNull();
    expect(raw(keep).children.filter((c) => c.tag === 'NAME').map((c) => c.value)).toEqual(['Juan /Cruz/', ' //']);
    expect(person(keep)!.names[0].full).toBe('Juan Cruz');
  });

  it('two people without a name can be combined', () => {
    const blank = () => service.createIndividual({ given: '', surname: '', sex: 'U' });
    const keep = blank();
    expect(service.combinePeople(keep, blank())).toBeNull();
    expect(person(keep)!.names.map((x) => x.full)).toEqual(['']);
  });

  it('combine-removes-the-other-record', () => {
    const keep = mk('Juan');
    const drop = mk('Juan');
    expect(service.combinePeople(keep, drop)).toBeNull();
    expect(person(drop)).toBeUndefined();
    expect(person(keep)).toBeDefined();
  });

  it('combine-keeps-mine-and-fills-blanks', () => {
    const keep = mk('Juan', 'U', '1900');
    const drop = service.createIndividual({ given: 'Juanito', surname: 'Cruz', sex: 'M', birthDate: '1901', deathDate: '1970' });
    raw(drop).children.find((c) => c.tag === 'DEAT')!.children.push(n(2, 'SOUR', '@S1@'));
    expect(service.combinePeople(keep, drop)).toBeNull();
    const k = person(keep)!;
    expect(k.names[0].given).toBe('Juan');
    expect(raw(keep).children.find((c) => c.tag === 'BIRT')!.children.find((c) => c.tag === 'DATE')!.value).toBe('1900');
    expect(k.events.find((e) => e.type === 'BIRT')!.date).toBe('1900');
    // blanks filled: sex and the death record with its source
    expect(k.sex).toBe('M');
    expect(raw(keep).children.filter((c) => c.tag === 'SEX').map((c) => c.value)).toEqual(['M']);
    expect(raw(keep).children.find((c) => c.tag === 'DEAT')!.children.map((c) => c.tag)).toEqual(['DATE', 'SOUR']);
    expect(k.events.find((e) => e.type === 'DEAT')!.date).toBe('1970');
    expect(raw(keep).children.filter((c) => c.tag === 'NAME').map((c) => c.value)).toEqual(['Juan /Cruz/', 'Juanito /Cruz/']);
  });

  it('combine-adds-sources-to-the-same-event', () => {
    const keep = mk('Juan', 'M', '1900');
    const drop = mk('Juan', 'M', '1900');
    raw(drop).children.find((c) => c.tag === 'BIRT')!.children.push(n(2, 'SOUR', '@S2@'));
    raw(drop).children.push(n(1, 'OCCU', 'Farmer'), n(1, 'NOTE', 'From the other record'));
    service.combinePeople(keep, drop);
    const birt = raw(keep).children.filter((c) => c.tag === 'BIRT');
    expect(birt).toHaveLength(1);
    expect(birt[0].children.map((c) => `${c.tag} ${c.value}`)).toEqual(['DATE 1900', 'SOUR @S2@']);
    expect(tags(keep)).toContain('OCCU');
    expect(tags(keep)).toContain('NOTE');
  });

  it('combine-never-takes-the-other-id', () => {
    const keep = mk('Juan');
    const drop = mk('Juan');
    raw(drop).children.push(n(1, '_UID', 'ABC'), n(1, 'RIN', '7'));
    service.combinePeople(keep, drop);
    expect(tags(keep)).not.toContain('_UID');
    expect(tags(keep)).not.toContain('RIN');
  });

  it('combine-moves-family-links', () => {
    const keep = mk('Juan');
    const drop = mk('Juan');
    const father = mk('Pedro');
    const wife = mk('Maria', 'F');
    service.addParentChild(father, drop);
    service.linkSpouses(drop, wife);
    service.combinePeople(keep, drop);
    expect(store.unions().find((u) => u.spouseIds.includes(father))!.childLinks.map((c) => c.childId)).toEqual([keep]);
    const fam = store.unions().find((u) => u.spouseIds.includes(wife))!;
    expect([...fam.spouseIds].sort()).toEqual([keep, wife].sort());
    expect(person(keep)!.unions.map((r) => r.unionId)).toEqual([fam.id]);
  });

  it('combine-merges-the-same-couple', () => {
    const keep = mk('Juan');
    const drop = mk('Juan');
    const wife = mk('Maria', 'F');
    service.linkSpouses(keep, wife);
    service.linkSpouses(drop, wife);
    const kidA = service.addChild(keep, { given: 'Ana', surname: 'Cruz', sex: 'F' });
    const famDrop = store.unions().find((u) => u.spouseIds.includes(drop))!;
    const kidB = mk('Ben');
    service.addParentChild(drop, kidB, true, famDrop.id);
    service.combinePeople(keep, drop);
    const fams = store.unions().filter((u) => u.spouseIds.includes(wife));
    expect(fams).toHaveLength(1);
    expect(fams[0].childLinks.map((c) => c.childId)).toEqual([kidA, kidB]);
    expect(person(wife)!.unions).toHaveLength(1);
  });

  it('combine-one-link-when-both-were-children', () => {
    const keep = mk('Juan');
    const drop = mk('Juan');
    const father = mk('Pedro');
    service.addParentChild(father, keep);
    const fam = store.unions().find((u) => u.spouseIds.includes(father))!;
    service.addParentChild(father, drop, true, fam.id);
    service.combinePeople(keep, drop);
    expect(store.unions().find((u) => u.id === fam.id)!.childLinks.map((c) => c.childId)).toEqual([keep]);
  });

  it('combine-keeps-the-photos', () => {
    const keep = mk('Juan');
    const drop = mk('Juan');
    store.upsertIndividual({ ...person(drop)!, mediaIds: ['m1'] });
    service.combinePeople(keep, drop);
    expect(person(keep)!.mediaIds).toEqual(['m1']);
  });

  it('combine-refuses-self-partners-and-ancestors', () => {
    const a = mk('Juan');
    expect(service.combinePeople(a, a)).not.toBeNull();
    const wife = mk('Maria', 'F');
    service.linkSpouses(a, wife);
    expect(service.combinePeople(a, wife)?.message).toMatch(/partners/);
    const kid = mk('Kid');
    service.addParentChild(a, kid);
    const grandkid = mk('Grandkid');
    service.addParentChild(kid, grandkid);
    expect(service.combinePeople(grandkid, a)?.kind).toBe('cycle');
    expect(service.combinePeople(a, grandkid)?.kind).toBe('cycle');
    expect(person(grandkid)).toBeDefined();
  });
  it('combine-leaves-other-couples-alone', () => {
    const keep = mk('Juan');
    const drop = mk('Juan');
    const a = mk('Pedro');
    const b = mk('Rosa', 'F');
    service.linkSpouses(a, b);
    // a second family record of the same unrelated couple, as some files have
    const fam = store.unions().find((u) => u.spouseIds.includes(a))!;
    store.upsertUnion({ ...fam, id: 'fam-copy', sourceXref: '@F2@', childLinks: [] });
    service.combinePeople(keep, drop);
    expect(store.unions().filter((u) => u.spouseIds.includes(a))).toHaveLength(2);
  });

  it('combine-keeps-a-different-spelling-as-another-name', () => {
    const keep = mk('Juan');
    const drop = mk('Juanito');
    const same = mk('Juan');
    service.combinePeople(keep, drop);
    expect(raw(keep).children.filter((c) => c.tag === 'NAME').map((c) => c.value)).toEqual(['Juan /Cruz/', 'Juanito /Cruz/']);
    expect(person(keep)!.names.map((x) => x.full)).toEqual(['Juan Cruz', 'Juanito Cruz']);
    service.combinePeople(keep, same);
    expect(raw(keep).children.filter((c) => c.tag === 'NAME')).toHaveLength(2);
    expect(person(keep)!.names).toHaveLength(2);
  });

  it('combine-repoints-links-to-the-other-record', () => {
    const keep = mk('Juan');
    const drop = mk('Juan');
    const friend = mk('Pedro');
    store.upsertIndividual({ ...person(keep)!, sourceXref: '@I1@' });
    store.upsertIndividual({ ...person(drop)!, sourceXref: '@I2@' });
    const link = (tag: string, pointer: string): GedcomNode => ({ level: 1, tag, pointer, children: [] });
    raw(friend).children.push(link('ASSO', '@I2@'));
    raw(keep).children.push(link('ALIA', '@I2@')); // "the same person as @I2@": said by the combine itself now
    service.combinePeople(keep, drop);
    expect(raw(friend).children.find((c) => c.tag === 'ASSO')!.pointer).toBe('@I1@');
    expect(tags(keep)).not.toContain('ALIA');
  });
});
