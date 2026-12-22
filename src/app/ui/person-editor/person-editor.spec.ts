import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { extractDetails, factLabel, PersonEditorComponent } from './person-editor';
import { TreeStore } from '../../core/tree-store/tree.store';
import { EditService, isDnaTested } from '../../core/edit/edit.service';
import { PersistenceService } from '../../core/db/persistence.service';
import { ExportService } from '../../export/export.service';
import { GedcomNode, Individual } from '../../core/model/types';

const n = (tag: string, value?: string, children: GedcomNode[] = []): GedcomNode => ({
  level: 0, tag, value, children, xref: undefined, pointer: undefined,
});

function person(...rawChildren: GedcomNode[]): Individual {
  return {
    id: 'p1', names: [{ full: 'Test Person' }], events: [], unions: [],
    mediaIds: [], notes: [], rawRef: n('INDI', undefined, rawChildren),
  };
}

describe('factLabel', () => {
  it('maps known social URLs to friendly labels', () => {
    expect(factLabel('', 'https://facebook.com/x')).toBe('Facebook');
    expect(factLabel('', 'https://twitter.com/x')).toBe('Twitter / X');
    expect(factLabel('', 'https://x.com/x')).toBe('Twitter / X');
    expect(factLabel('', 'https://instagram.com/x')).toBe('Instagram');
    expect(factLabel('', 'https://www.linkedin.com/in/x')).toBe('LinkedIn');
  });

  it('falls back to the fact type, then "Fact"', () => {
    expect(factLabel('Occupation', 'https://example.com')).toBe('Occupation');
    expect(factLabel('', 'https://example.com')).toBe('Fact');
  });
});

describe('extractDetails', () => {
  it('returns [] when there is no person or no raw subtree', () => {
    expect(extractDetails(null)).toEqual([]);
    expect(extractDetails({ ...person(), rawRef: undefined })).toEqual([]);
  });

  it('extracts EMAIL nested under RESI, un-escaping @@ and adding mailto:', () => {
    const indi = person(n('RESI', undefined, [n('EMAIL', 'andrew.loable@@gmail.com')]));
    const d = extractDetails(indi)[0];
    expect(d).toMatchObject({ label: 'Email', value: 'andrew.loable@gmail.com', href: 'mailto:andrew.loable@gmail.com' });
  });

  it('extracts PHON as a tel: link with whitespace stripped', () => {
    const d = extractDetails(person(n('PHON', '+63 917 555 1234')))[0];
    expect(d.label).toBe('Phone');
    expect(d.href).toBe('tel:+639175551234');
  });

  it('extracts WWW as a website link', () => {
    const d = extractDetails(person(n('WWW', 'https://loable.tech')))[0];
    expect(d).toMatchObject({ label: 'Website', value: 'https://loable.tech', href: 'https://loable.tech' });
  });

  it('labels an EVEN whose value is a social URL and keeps it as a link', () => {
    const indi = person(n('EVEN', 'https://www.facebook.com/andrew.loable', [n('TYPE', 'Fact 1')]));
    const d = extractDetails(indi)[0];
    expect(d.label).toBe('Facebook');
    expect(d.href).toBe('https://www.facebook.com/andrew.loable');
  });

  it('labels a non-URL EVEN by its TYPE with no link', () => {
    const indi = person(n('EVEN', 'Carpenter', [n('TYPE', 'Occupation')]));
    const d = extractDetails(indi)[0];
    expect(d).toMatchObject({ label: 'Occupation', value: 'Carpenter', href: undefined });
  });

  it('de-duplicates identical details', () => {
    const indi = person(n('EMAIL', 'a@b.com'), n('EMAIL', 'a@b.com'));
    expect(extractDetails(indi)).toHaveLength(1);
  });
});

describe('PersonEditorComponent large trims', () => {
  // P is the child of A + B; A is one of 21 children of GA + GB. Trimming P's ancestors removes A, B, GA, GB and
  // A's 20 siblings (24 people); `siblings` controls how many there are.
  function setup(siblings: number) {
    const exportFn = vi.fn(async () => 'ged' as const);
    TestBed.configureTestingModule({
      imports: [PersonEditorComponent],
      providers: [
        { provide: PersistenceService, useValue: { scheduleWrite: vi.fn(), estimateQuota: vi.fn(async () => null) } },
        { provide: ExportService, useValue: { export: exportFn } },
      ],
    });
    const store = TestBed.inject(TreeStore);
    store.setTreeId('trim-test');
    const sibs = Array.from({ length: siblings }, (_, i) => `S${i}`);
    const ids = ['P', 'A', 'B', 'GA', 'GB', ...sibs];
    store.setIndividuals(ids.map((id) => ({ id, names: [{ full: id }], events: [], unions: [], mediaIds: [], notes: [] })));
    store.setUnions([
      { id: 'U0', spouseIds: ['A', 'B'], events: [], childLinks: [{ childId: 'P', citations: [], notes: [] }] },
      { id: 'U1', spouseIds: ['GA', 'GB'], events: [], childLinks: ['A', ...sibs].map((childId) => ({ childId, citations: [], notes: [] })) },
    ]);
    const f = TestBed.createComponent(PersonEditorComponent);
    f.componentInstance.open('P');
    f.detectChanges();
    const c = f.componentInstance;
    c.confirmingTrim.set(c.trimOptions().find((o) => o.side === 'ancestors')!);
    f.detectChanges();
    const text = () => (f.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
    const button = (label: string) => [...(f.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent!.trim() === label);
    return { f, exportFn, text, button };
  }
  afterEach(() => TestBed.resetTestingModule());

  it('a large trim asks for a backup and names the count on the button', () => {
    const { text, button } = setup(20);
    expect(text()).toContain('Download a backup first?');
    expect(button('Delete 24 people')).toBeDefined();
    expect(button('Download backup')).toBeDefined();
  });

  it('Download backup calls export once and says so', async () => {
    const { f, exportFn, text, button } = setup(20);
    button('Download backup')!.click();
    await f.whenStable();
    f.detectChanges();
    expect(exportFn).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Backup downloaded');
  });

  it('a small trim keeps the short confirm', () => {
    const { text, button } = setup(0);
    expect(text()).toContain('Trim ancestors: delete 4 people permanently?');
    expect(button('Download backup')).toBeUndefined();
    expect(button('Trim')).toBeDefined();
  });

  it('always shows both trim buttons; a side with nobody on it is disabled with the reason', () => {
    const { f } = setup(0); // P has parents, no children
    f.componentInstance.confirmingTrim.set(null);
    f.detectChanges();
    const btn = (side: string) => [...(f.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith('Trim ' + side)) as HTMLButtonElement | undefined;
    expect(btn('ancestors')).toBeDefined();
    expect(btn('ancestors')!.disabled).toBe(false);
    expect(btn('descendants')).toBeDefined();
    expect(btn('descendants')!.disabled).toBe(true);
    expect(btn('descendants')!.textContent).toContain('no children recorded');
  });
});

describe('Order of children', () => {
  let store: TreeStore;
  let edit: EditService;
  let fixture: ComponentFixture<PersonEditorComponent>;
  const ids: Record<string, string> = {};
  const familyOf = (a: string, b: string) => store.unions().find((u) => u.spouseIds.includes(ids[a]) && u.spouseIds.includes(ids[b]))!;
  const mk = (name: string) => (ids[name] = edit.createIndividual({ given: name, surname: '', sex: 'U' }));
  const couple = (a: string, b: string, kids: string[]) => {
    mk(a); mk(b);
    edit.linkSpouses(ids[a], ids[b]);
    const f = familyOf(a, b).id;
    for (const k of kids) ids[k] = edit.addChild(ids[a], { given: k, surname: '', sex: 'U' }, f);
  };
  const host = () => fixture.nativeElement as HTMLElement;
  const openFor = async (name: string) => {
    fixture.componentInstance.open(ids[name]);
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const section = () => [...host().querySelectorAll('summary')].find((s) => s.textContent?.trim() === 'Order of children');
  const groups = () => [...host().querySelectorAll('h3.order-title')].map((h) => ({
    title: h.textContent!.trim(),
    rows: [...(h.nextElementSibling as HTMLElement).querySelectorAll('li .order-name')].map((n) => n.textContent!.replace(/\s+/g, ' ').trim()),
  }));
  const btn = (dir: 'up' | 'down', name: string, family = familyOf('P', 'M').id) =>
    host().querySelector<HTMLButtonElement>(`[data-move="${dir}-${family}-${ids[name]}"]`)!;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite: vi.fn() } }],
    });
    store = TestBed.inject(TreeStore);
    edit = TestBed.inject(EditService);
    store.setTreeId('order-ui');
    couple('P', 'M', ['A', 'B', 'C']);
    mk('S');
    edit.linkSpouses(ids['A'], ids['S']);
    for (const k of ['X', 'Y']) ids[k] = edit.addChild(ids['A'], { given: k, surname: '', sex: 'U' }, familyOf('A', 'S').id);
    mk('L');
    couple('Q', 'R', ['Z']);
    fixture = TestBed.createComponent(PersonEditorComponent);
    document.body.appendChild(fixture.nativeElement);
  });

  it('section-hidden-without-families-of-two', async () => {
    await openFor('L');
    expect(section()).toBeUndefined();
    await openFor('Q');
    expect(section()).toBeUndefined();
  });

  it('groups-for-parent', async () => {
    await openFor('P');
    expect(section()).toBeDefined();
    expect(groups()).toEqual([{ title: 'Children with M', rows: ['A', 'B', 'C'] }]);
  });

  it('groups-for-child', async () => {
    await openFor('A');
    expect(groups()).toEqual([
      { title: 'Children with S', rows: ['X', 'Y'] },
      { title: 'Siblings (children of P & M)', rows: ['A (this person)', 'B', 'C'] },
    ]);
  });

  it('ends-disabled', async () => {
    await openFor('P');
    expect(btn('up', 'A').disabled).toBe(true);
    expect(btn('down', 'C').disabled).toBe(true);
    expect([btn('down', 'A'), btn('up', 'B'), btn('down', 'B'), btn('up', 'C')].every((b) => !b.disabled)).toBe(true);
  });

  it('move-down-reorders', async () => {
    await openFor('P');
    btn('down', 'B').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(familyOf('P', 'M').childLinks.map((l) => l.childId)).toEqual([ids['A'], ids['C'], ids['B']]);
    expect(groups()[0].rows).toEqual(['A', 'C', 'B']);
  });

  it('status-and-focus', async () => {
    await openFor('P');
    btn('down', 'B').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(host().querySelector('[role="status"].sr-only')?.textContent?.trim()).toBe('B is now 3 of 3.');
    expect(document.activeElement).toBe(btn('up', 'B'));
  });

  it('focus-stays-in-the-family', async () => {
    // A and B are children of P+M (birth) and of N+O (adoptive), with C only in the adoptive family.
    mk('N'); mk('O');
    edit.linkSpouses(ids['N'], ids['O']);
    const f2 = familyOf('N', 'O');
    store.upsertUnion({ ...f2, childLinks: ['A', 'B'].map((k) => ({ childId: ids[k], citations: [], notes: [] })) });
    ids['C2'] = edit.addChild(ids['N'], { given: 'C2', surname: '', sex: 'U' }, f2.id);
    store.upsertUnion({ ...familyOf('P', 'M'), childLinks: ['A', 'B'].map((k) => ({ childId: ids[k], citations: [], notes: [] })) });
    await openFor('A');
    const marker = (dir: string, name: string, fam: string) => `[data-move="${dir}-${fam}-${ids[name]}"]`;
    const inF2 = host().querySelector<HTMLButtonElement>(marker('down', 'B', f2.id));
    expect(inF2).not.toBeNull();
    inF2!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(familyOf('N', 'O').childLinks.map((l) => l.childId)).toEqual([ids['A'], ids['C2'], ids['B']]);
    expect(document.activeElement).toBe(host().querySelector(marker('up', 'B', f2.id)));
  });

  it('aria-labels', async () => {
    await openFor('P');
    for (const n of ['A', 'B', 'C']) {
      expect(btn('up', n).getAttribute('aria-label')).toBe(`Move ${n} up`);
      expect(btn('down', n).getAttribute('aria-label')).toBe(`Move ${n} down`);
    }
  });
});

describe('DNA tested', () => {
  let store: TreeStore;
  let edit: EditService;
  let fixture: ComponentFixture<PersonEditorComponent>;
  const host = () => fixture.nativeElement as HTMLElement;
  const box = () => host().querySelector<HTMLInputElement>('input[name="dnaTested"]')!;
  const reopen = async (target: string) => {
    fixture.componentInstance.open(target);
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const tick = (on: boolean) => {
    box().checked = on;
    box().dispatchEvent(new Event('change'));
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite: vi.fn() } }],
    });
    store = TestBed.inject(TreeStore);
    edit = TestBed.inject(EditService);
    store.setTreeId('dna-ui');
    fixture = TestBed.createComponent(PersonEditorComponent);
    document.body.appendChild(fixture.nativeElement);
  });

  it('the checkbox shows the record, Save writes it, and unticking removes it', async () => {
    const id = edit.createIndividual({ given: 'Ana', surname: 'Cruz', sex: 'F' });
    const tested = () => isDnaTested(store.individuals().find((i) => i.id === id));
    await reopen(id);
    expect(box().checked).toBe(false);
    expect(box().closest('label')!.textContent!.trim()).toBe('DNA tested');
    tick(true);
    fixture.componentInstance.save();
    expect(tested()).toBe(true);
    await reopen(id);
    expect(box().checked).toBe(true);
    tick(false);
    fixture.componentInstance.save();
    expect(tested()).toBe(false);
  });

  it('a new person can be saved as DNA tested', async () => {
    await reopen('new');
    fixture.componentInstance.form.given = 'Lina';
    tick(true);
    fixture.componentInstance.save();
    expect(isDnaTested(store.individuals().find((i) => i.names[0].given === 'Lina'))).toBe(true);
  });
});

describe('Adopted', () => {
  let store: TreeStore;
  let edit: EditService;
  let fixture: ComponentFixture<PersonEditorComponent>;
  const host = () => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite: vi.fn() } }],
    });
    store = TestBed.inject(TreeStore);
    edit = TestBed.inject(EditService);
    store.setTreeId('adopted-ui');
    fixture = TestBed.createComponent(PersonEditorComponent);
    document.body.appendChild(fixture.nativeElement);
  });

  it('a tick beside the parents marks this person adopted by that family at once; unticking undoes it', async () => {
    const dad = edit.createIndividual({ given: 'Pedro', surname: 'Cruz', sex: 'M' });
    const kid = edit.addChild(dad, { given: 'Ana', surname: 'Cruz', sex: 'F' });
    const fam = store.unions().find((u) => u.childLinks.some((l) => l.childId === kid))!;
    fixture.componentInstance.open(kid);
    fixture.detectChanges();
    await fixture.whenStable();
    const box = host().querySelector<HTMLInputElement>(`input[name="adopted-${fam.id}"]`)!;
    expect(box.checked).toBe(false);
    expect(box.closest('label')!.textContent!.trim()).toBe('Adopted');
    expect(box.getAttribute('aria-label')).toBe('Adopted by Pedro Cruz'); // two families give two boxes: each names its family
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    const pedi = () => store.unions().find((u) => u.id === fam.id)!.childLinks.find((l) => l.childId === kid)!.pedi;
    expect(pedi()).toBe('adopted');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(pedi()).toBeUndefined();
  });
});

describe('Deceased', () => {
  let store: TreeStore;
  let edit: EditService;
  let fixture: ComponentFixture<PersonEditorComponent>;
  const host = () => fixture.nativeElement as HTMLElement;
  const box = () => host().querySelector<HTMLInputElement>('input[name="deceased"]')!;
  const reopen = async (target: string) => {
    fixture.componentInstance.open(target);
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const tick = (on: boolean) => {
    box().checked = on;
    box().dispatchEvent(new Event('change'));
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite: vi.fn() } }],
    });
    store = TestBed.inject(TreeStore);
    edit = TestBed.inject(EditService);
    store.setTreeId('deceased-ui');
    fixture = TestBed.createComponent(PersonEditorComponent);
    document.body.appendChild(fixture.nativeElement);
  });

  it('the checkbox shows the record, Save writes it, and unticking removes it', async () => {
    const id = edit.createIndividual({ given: 'Ana', surname: 'Cruz', sex: 'F' });
    const dead = () => store.individuals().find((i) => i.id === id)!.events.some((e) => e.type === 'DEAT');
    await reopen(id);
    expect(box().checked).toBe(false);
    expect(box().closest('label')!.textContent!.trim()).toBe('Deceased');
    tick(true);
    fixture.componentInstance.save();
    expect(dead()).toBe(true);
    await reopen(id);
    expect(box().checked).toBe(true);
    tick(false);
    fixture.componentInstance.save();
    expect(dead()).toBe(false);
  });

  it('a death record with sources or notes ticks the box, greys it out and says why', async () => {
    const id = edit.createIndividual({ given: 'Cora', surname: 'Cruz', sex: 'F' });
    edit.setDeceased(id, true);
    const deat = store.individuals().find((i) => i.id === id)!.rawRef!.children.find((c) => c.tag === 'DEAT')!;
    deat.children.push({ level: 2, tag: 'SOUR', value: undefined, xref: undefined, pointer: '@S1@', children: [] });
    await reopen(id);
    expect(box().checked).toBe(true);
    expect(box().disabled).toBe(true);
    const note = host().querySelector('#deceased-kept')!;
    expect(note.textContent!.trim()).toBe('The death record has sources or notes, so it stays.');
    expect(box().getAttribute('aria-describedby')).toBe('deceased-kept');
  });

  it('a bare death record leaves the box free and shows no note', async () => {
    const id = edit.createIndividual({ given: 'Dan', surname: 'Cruz', sex: 'M' });
    edit.setDeceased(id, true);
    await reopen(id);
    expect(box().disabled).toBe(false);
    expect(host().querySelector('#deceased-kept')).toBeNull();
  });

  it('a death date ticks the box and keeps it ticked', async () => {
    const id = edit.createIndividual({ given: 'Ben', surname: 'Cruz', sex: 'M', deathDate: '1999' });
    await reopen(id);
    expect(box().checked).toBe(true);
    expect(box().disabled).toBe(true);
  });
});

describe('Combine with…', () => {
  let store: TreeStore;
  let edit: EditService;
  let fixture: ComponentFixture<PersonEditorComponent>;
  const host = () => fixture.nativeElement as HTMLElement;
  const render = async () => { fixture.detectChanges(); await fixture.whenStable(); };
  const search = () => host().querySelector<HTMLInputElement>('input[name="combine-search"]')!;
  const pick = (name: string) =>
    [...host().querySelectorAll<HTMLButtonElement>('[data-combine] .connect-item')].find((b) => b.textContent!.includes(name))!;
  const button = (label: string) =>
    [...host().querySelectorAll<HTMLButtonElement>('[data-combine] button')].find((b) => b.textContent!.trim() === label)!;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite: vi.fn() } }],
    });
    store = TestBed.inject(TreeStore);
    edit = TestBed.inject(EditService);
    store.setTreeId('combine-ui');
    fixture = TestBed.createComponent(PersonEditorComponent);
    document.body.appendChild(fixture.nativeElement);
  });

  it('picks the other record, asks first, combines and shows the filled-in details', async () => {
    const keep = edit.createIndividual({ given: 'Juan', surname: 'Cruz', sex: 'M' });
    const drop = edit.createIndividual({ given: 'Juanito', surname: 'Cruz', sex: 'M', birthDate: '1901' });
    fixture.componentInstance.open(keep);
    await render();
    expect(search().getAttribute('aria-label')).toBe('Search the other record of this person');
    pick('Juanito').click();
    await render();
    // asked first: nothing is combined yet, Cancel comes first
    expect(store.individuals().some((i) => i.id === drop)).toBe(true);
    const labels = [...host().querySelectorAll('[data-combine] .relatives button')].map((b) => b.textContent!.trim());
    expect(labels).toEqual(['Cancel', 'Combine']);
    button('Combine').click();
    await render();
    expect(store.individuals().some((i) => i.id === drop)).toBe(false);
    expect(fixture.componentInstance.form.birthDate).toBe('1901');
    expect(fixture.componentInstance.form.given).toBe('Juan');
  });

  it('what was typed and not saved yet is saved with the combine', async () => {
    const keep = edit.createIndividual({ given: 'Juan', surname: 'Cruz', sex: 'M' });
    edit.createIndividual({ given: 'Juanito', surname: 'Cruz', sex: 'M', birthDate: '1901', deathDate: '1970' });
    const c = fixture.componentInstance;
    c.open(keep);
    await render();
    Object.assign(c.form, { notes: 'typed', birthDate: '1902' });
    c.dnaTested.set(true);
    pick('Juanito').click();
    await render();
    button('Combine').click();
    await render();
    expect(c.form).toMatchObject({ given: 'Juan', notes: 'typed', birthDate: '1902', deathDate: '1970' });
    expect(c.dnaTested()).toBe(true);
    expect(store.individuals()).toHaveLength(1);
    expect(store.individuals()[0].notes).toEqual(['typed']);
  });

  it('a refused combine saves nothing and leaves the typing in the form', async () => {
    const keep = edit.createIndividual({ given: 'Juan', surname: 'Cruz', sex: 'M' });
    edit.linkSpouses(keep, edit.createIndividual({ given: 'Maria', surname: 'Cruz', sex: 'F' }));
    const c = fixture.componentInstance;
    c.open(keep);
    await render();
    c.form.notes = 'typed';
    pick('Maria').click();
    await render();
    button('Combine').click();
    await render();
    expect(c.error()).toContain('partners');
    expect(c.form.notes).toBe('typed');
    expect(store.individuals().find((i) => i.id === keep)!.notes).toEqual([]);
  });

  it('something typed that is not valid stops the combine and says why', async () => {
    const keep = edit.createIndividual({ given: 'Juan', surname: 'Cruz', sex: 'M' });
    edit.createIndividual({ given: 'Juanito', surname: 'Cruz', sex: 'M' });
    const c = fixture.componentInstance;
    c.open(keep);
    await render();
    c.facebook.set('not a link');
    pick('Juanito').click();
    await render();
    button('Combine').click();
    await render();
    expect(c.error()).toBeTruthy();
    expect(store.individuals()).toHaveLength(2);
    expect(c.facebook()).toBe('not a link');
  });

  it('Cancel combines nothing', async () => {
    const keep = edit.createIndividual({ given: 'Juan', surname: 'Cruz', sex: 'M' });
    const drop = edit.createIndividual({ given: 'Juanito', surname: 'Cruz', sex: 'M' });
    fixture.componentInstance.open(keep);
    await render();
    pick('Juanito').click();
    await render();
    button('Cancel').click();
    await render();
    expect(store.individuals().some((i) => i.id === drop)).toBe(true);
    expect(search()).toBeTruthy();
  });

  it('a refusal is shown and nothing changes', async () => {
    const keep = edit.createIndividual({ given: 'Juan', surname: 'Cruz', sex: 'M' });
    const wife = edit.createIndividual({ given: 'Maria', surname: 'Cruz', sex: 'F' });
    edit.linkSpouses(keep, wife);
    fixture.componentInstance.open(keep);
    await render();
    pick('Maria').click();
    await render();
    button('Combine').click();
    await render();
    expect(fixture.componentInstance.error()).toMatch(/partners/);
    expect(store.individuals().some((i) => i.id === wife)).toBe(true);
  });

  it('Enter in the search box does not save the panel', async () => {
    const keep = edit.createIndividual({ given: 'Juan', surname: 'Cruz', sex: 'M' });
    fixture.componentInstance.open(keep);
    await render();
    const save = vi.spyOn(fixture.componentInstance, 'save');
    const ev = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true });
    search().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });
});
