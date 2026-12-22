import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ExportService } from './export.service';
import { EditService, isDnaTested } from '../core/edit/edit.service';
import { PersistenceService } from '../core/db/persistence.service';
import { TreeStore } from '../core/tree-store/tree.store';
import { db } from '../core/db/kaliwat-db';
import { parseGedcomBytes } from '../gedcom/parser/gedcom-parser';
import { normalizeAst } from '../gedcom/normalize/normalizer';
import type { GedcomNode, Individual, Union } from '../core/model/types';

const TREE_ID = 'export-roundtrip';

// A small family: Rosa (with a _UID and a custom tag), her husband Pedro, and their child Juan.
const FILE = [
  '0 HEAD', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8',
  '0 @I1@ INDI', '1 _UID AAA-111', '1 NAME Rosa /Cruz/', '2 GIVN Rosa', '2 SURN Cruz', '1 SEX F', '1 _XYZ keep-me',
  '1 BIRT', '2 DATE 1930', '1 FAMS @F1@',
  '0 @I2@ INDI', '1 NAME Pedro /Cruz/', '1 SEX M', '1 FAMS @F1@',
  '0 @I3@ INDI', '1 NAME Juan /Cruz/', '1 SEX M', '1 FAMC @F1@',
  '0 @F1@ FAM', '1 HUSB @I2@', '1 WIFE @I1@', '1 CHIL @I3@',
  '0 TRLR',
].join('\n');

function load(text: string) {
  const parsed = parseGedcomBytes(new TextEncoder().encode(text));
  if (parsed.aborted) throw new Error('parse failed');
  return { ast: parsed.ast as GedcomNode[], model: normalizeAst(parsed.ast).model };
}

// jsdom's Blob has no text().
const readText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsText(blob);
  });

describe('export round trip', () => {
  let store: TreeStore;
  let edit: EditService;
  let exporter: ExportService;

  // Loads FILE the way the import does: the people and families go to the store, the parsed records to rawAst.
  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [{ provide: PersistenceService, useValue: { scheduleWrite: vi.fn(), estimateQuota: vi.fn(async () => null) } }],
    });
    store = TestBed.inject(TreeStore);
    edit = TestBed.inject(EditService);
    exporter = TestBed.inject(ExportService);
    const { ast, model } = load(FILE);
    store.setTreeId(TREE_ID);
    store.setIndividuals([...model.individuals.values()] as Individual[]);
    store.setUnions([...model.unions.values()] as Union[]);
    await db.rawAst.put({ treeId: TREE_ID, id: 'root', nodes: ast });
  });

  afterEach(async () => {
    await db.rawAst.delete([TREE_ID, 'root']);
    TestBed.resetTestingModule();
  });

  async function open(text: string) {
    const { ast, model } = load(text);
    store.setIndividuals([...model.individuals.values()]);
    store.setUnions([...model.unions.values()]);
    await db.rawAst.put({ treeId: TREE_ID, id: 'root', nodes: ast });
  }
  const exported = async () => (await readText((await exporter.buildFile())!.blob)).split('\n');
  const count = (lines: string[], line: string) => lines.filter((l) => l === line).length;
  const id = (given: string) => store.individuals().find((i) => i.names[0].given === given)!.id;

  it('buildFile returns a .ged without downloading when there are no photos', async () => {
    const download = vi.spyOn(exporter as unknown as { download(): void }, 'download').mockImplementation(() => undefined);

    const built = await exporter.buildFile();

    expect(built?.format).toBe('ged');
    expect(built?.name).toBe('family-tree.ged');
    expect(download).not.toHaveBeenCalled();
  });

  it('import, edit, export, re-import keeps the edits, the other records and the custom tags', async () => {
    const juan = store.individuals().find((i) => i.names[0].given === 'Juan')!;
    edit.updateIndividual(juan.id, { given: 'Juan Carlos', surname: 'Cruz', sex: 'M' });
    const lina = edit.createIndividual({ given: 'Lina', surname: 'Cruz', sex: 'F' });
    const pedro = store.individuals().find((i) => i.names[0].given === 'Pedro')!;
    expect(edit.linkSpouses(pedro.id, lina)).toBeNull();

    const built = await exporter.buildFile();
    const text = await readText(built!.blob);
    const back = load(text).model;

    const people = [...back.individuals.values()];
    expect(people.map((i) => i.names[0].full).sort()).toEqual(['Juan Carlos Cruz', 'Lina Cruz', 'Pedro Cruz', 'Rosa Cruz']);
    // Rosa's _UID and her custom tag are still in the file, untouched.
    expect(text).toContain('1 _UID AAA-111');
    expect(text).toContain('1 _XYZ keep-me');
    // Every person appears once.
    expect(text.match(/^0 @[^@]+@ INDI$/gm)).toHaveLength(4);
    // Two families with two spouses each (Rosa+Pedro, Pedro+Lina), and Juan Carlos is a child of exactly one.
    const families = [...back.unions.values()];
    expect(families.filter((u) => u.spouseIds.length === 2)).toHaveLength(2);
    const juanId = people.find((i) => i.names[0].given === 'Juan Carlos')!.id;
    expect(families.filter((u) => u.childLinks.some((c) => c.childId === juanId))).toHaveLength(1);
  });

  it('combine, reorder, adopted, deceased and DNA tested survive export and re-import, each once', async () => {
    const byName = (given: string) => store.individuals().find((i) => i.names[0].given === given)!;
    const pedro = byName('Pedro'), juan = byName('Juan'), rosa = byName('Rosa');
    // Pedro was entered twice; the second record has a custom tag, a sourced death and a wife and child of its own.
    const twin = edit.createIndividual({ given: 'Pedro', surname: 'Cruz', sex: 'M', deathDate: '1990' });
    const leaf = (level: number, tag: string, value: string): GedcomNode => ({ level, tag, value, children: [] });
    const twinRaw = store.individuals().find((i) => i.id === twin)!.rawRef!;
    twinRaw.children.push(leaf(1, '_ABC', 'from-the-twin'));
    twinRaw.children.find((c) => c.tag === 'DEAT')!.children.push(leaf(2, 'SOUR', 'Parish book'));
    edit.linkSpouses(twin, rosa.id);
    const twinFamily = store.unions().find((u) => u.spouseIds.includes(twin))!.id;
    const ana = edit.addChild(twin, { given: 'Ana', surname: 'Cruz', sex: 'F' }, twinFamily);

    expect(edit.combinePeople(pedro.id, twin)).toBeNull();
    const family = store.unions().find((u) => u.spouseIds.includes(pedro.id))!.id;
    edit.moveChild(family, ana, -1);
    edit.setAdopted(family, juan.id, true);
    edit.setDeceased(rosa.id, true);
    edit.setDnaTested(ana, true);

    const text = await readText((await exporter.buildFile())!.blob);
    const back = load(text).model;
    const people = [...back.individuals.values()];
    const got = (given: string) => people.find((i) => i.names[0].given === given)!;

    expect(people.map((i) => i.names[0].full).sort()).toEqual(['Ana Cruz', 'Juan Cruz', 'Pedro Cruz', 'Rosa Cruz']);
    const families = [...back.unions.values()];
    expect(families).toHaveLength(1);
    expect([...families[0].spouseIds].sort()).toEqual([got('Pedro').id, got('Rosa').id].sort());
    expect(families[0].childLinks.map((c) => [c.childId, c.pedi])).toEqual([[got('Ana').id, undefined], [got('Juan').id, 'adopted']]);
    for (const once of ['1 _ABC from-the-twin', '2 DATE 1990', '2 SOUR Parish book', '1 DEAT Y', '1 _DNA Y', '2 PEDI adopted', '1 _UID AAA-111', '1 _XYZ keep-me']) {
      expect(text.split('\n').filter((l) => l.trim() === once), once).toHaveLength(1);
    }
    expect(got('Rosa').events.some((e) => e.type === 'DEAT')).toBe(true);
    expect(isDnaTested(got('Ana'))).toBe(true);
  });

  describe('family links', () => {
    // Juan is adopted: his link to the family carries a two-line note, a sourced page and another app's own line.
    const LINK = ['2 PEDI adopted', '2 NOTE Adoption paper 12', '3 CONT page two', '2 SOUR @S1@', '3 PAGE 7', '2 _CUST x'];
    const ADOPTED = FILE.replace('1 FAMC @F1@', ['1 FAMC @F1@', ...LINK].join('\n')).replace('0 TRLR', '0 @S1@ SOUR\n1 TITL Court book\n0 TRLR');

    it('a child\'s link keeps its notes, sources and custom lines', async () => {
      await open(ADOPTED);

      const lines = await exported();

      const at = lines.indexOf('1 FAMC @F1@');
      expect(lines.slice(at + 1, at + 1 + LINK.length)).toEqual(LINK);
      for (const l of ['1 FAMC @F1@', ...LINK]) expect(count(lines, l), l).toBe(1);
      const link = [...load(lines.join('\n')).model.unions.values()][0].childLinks[0];
      expect(link).toMatchObject({ pedi: 'adopted', notes: ['Adoption paper 12\npage two'], citations: ['@S1@'] });
    });

    it('unticking adopted removes only that line from the link', async () => {
      await open(ADOPTED);
      edit.setAdopted(store.unions()[0].id, id('Juan'), false);

      const lines = await exported();

      expect(lines.some((l) => l.includes('PEDI'))).toBe(false);
      for (const l of LINK.slice(1)) expect(count(lines, l), l).toBe(1);
    });

    it('a child who left the family takes nothing of the old link to a new one', async () => {
      await open(ADOPTED);
      edit.removeChildLink(id('Juan'), store.unions()[0].id);
      const maria = edit.addParent(id('Juan'), { given: 'Maria', surname: 'Reyes', sex: 'F' });

      const lines = await exported();

      expect(store.unions().some((u) => u.spouseIds.includes(maria))).toBe(true);
      expect(lines.filter((l) => l.startsWith('1 FAMC'))).toHaveLength(1);
      expect(lines).not.toContain('1 FAMC @F1@');
      expect(lines.some((l) => l.includes('Adoption paper'))).toBe(false);
    });

    it('combining two records of a child keeps the link notes and sources of both', async () => {
      await open(ADOPTED
        .replace('0 @F1@ FAM', ['0 @I4@ INDI', '1 NAME Juanito /Cruz/', '1 SEX M', '1 FAMC @F1@', '2 NOTE Seen in the census', '2 NOTE @N1@', '2 SOUR @S2@', '0 @F1@ FAM'].join('\n'))
        .replace('1 CHIL @I3@', '1 CHIL @I3@\n1 CHIL @I4@')
        .replace('0 TRLR', '0 @S2@ SOUR\n1 TITL Census\n0 @N1@ NOTE Shared note\n0 TRLR'));
      expect(edit.combinePeople(id('Juan'), id('Juanito'))).toBeNull();

      const lines = await exported();

      for (const l of ['1 FAMC @F1@', '1 CHIL @I3@', ...LINK, '2 NOTE Seen in the census', '2 NOTE @N1@', '2 SOUR @S2@']) {
        expect(count(lines, l), l).toBe(1);
      }
    });

    // MyHeritage writes an adopted child so: the child names the family, the family does not list the child.
    const ONE_SIDED = FILE.replace('0 @F1@ FAM', '0 @I4@ INDI\n1 NAME Lito /Cruz/\n1 SEX M\n1 FAMC @F1@\n2 PEDI Adopted\n2 NOTE Paper 12\n0 @F1@ FAM');

    it('a child the family record does not list is read as a child, after the listed ones', async () => {
      await open(ONE_SIDED);

      expect(store.unions()[0].childLinks).toMatchObject([
        { childId: id('Juan'), pedi: undefined }, { childId: id('Lito'), pedi: 'Adopted', notes: ['Paper 12'] }]);
      const lines = await exported();
      for (const l of ['1 CHIL @I3@', '1 CHIL @I4@', '2 PEDI Adopted', '2 NOTE Paper 12']) expect(count(lines, l), l).toBe(1);
      expect(count(lines, '1 FAMC @F1@')).toBe(2);
    });

    it('a child who names their own family as their parents\' family is not made their own child', async () => {
      await open(FILE.replace('1 _XYZ keep-me', '1 _XYZ keep-me\n1 FAMC @F1@'));

      expect(store.unions()[0].childLinks.map((c) => c.childId)).toEqual([id('Juan')]);
    });

    it('no child link of the bundled real tree is lost', async () => {
      // @ts-expect-error node built-in: the project has no node types, the test runner still provides it
      const text: string = (await import('node:fs')).readFileSync('test/fixtures/sample-anon.ged', 'utf8');
      await open(text);
      const links = (t: string) => t.split('\n').filter((l) => /^(1 FAMC|2 PEDI)/.test(l)).map((l) => l.trim()).sort();

      expect(links((await exported()).join('\n'))).toEqual(links(text));
    });

    it('the lines under a husband, a wife and a child stay, and go with a child who is removed', async () => {
      await open(FILE.replace('1 HUSB @I2@', '1 HUSB @I2@\n2 AGE 30').replace('1 WIFE @I1@', '1 WIFE @I1@\n2 AGE 28')
        .replace('1 CHIL @I3@', '1 CHIL @I3@\n2 _FREL Natural\n2 _MREL Step'));
      const family = async () => { const l = await exported(); return l.slice(l.indexOf('0 @F1@ FAM') + 1, l.indexOf('0 TRLR')); };

      expect(await family()).toEqual(['1 HUSB @I2@', '2 AGE 30', '1 WIFE @I1@', '2 AGE 28', '1 CHIL @I3@', '2 _FREL Natural', '2 _MREL Step']);

      edit.removeChildLink(id('Juan'), store.unions()[0].id);
      expect(await family()).toEqual(['1 HUSB @I2@', '2 AGE 30', '1 WIFE @I1@', '2 AGE 28']);
    });

    it.each([
      ['ticking changes the family\'s copy', true, ['2 _FREL Natural', '2 _MREL Natural'], ['2 _FREL Adopted', '2 _MREL Adopted']],
      ['ticking leaves a copy that already says adopted by one parent', true, ['2 _FREL Adopted', '2 _MREL Natural'], ['2 _FREL Adopted', '2 _MREL Natural']],
      ['unticking removes what says adopted', false, ['2 _FREL ADOPTED', '2 _MREL Natural', '2 _CUST x'], ['2 _MREL Natural', '2 _CUST x']],
      ['ticking adds no copy when there is none', true, ['2 _CUST x'], ['2 _CUST x']],
    ])('adopted: %s', async (_case, on, before, after) => {
      await open(FILE.replace('1 CHIL @I3@', ['1 CHIL @I3@', ...before].join('\n')));
      edit.setAdopted(store.unions()[0].id, id('Juan'), on);

      const lines = await exported();

      const at = lines.indexOf('1 CHIL @I3@');
      expect(lines.slice(at + 1, lines.indexOf('0 TRLR'))).toEqual(after);
      expect(count(lines, '2 PEDI adopted')).toBe(on ? 1 : 0);
    });

    it('two families combined into one keep the lines under the children of both', async () => {
      await open(FILE.replace('1 CHIL @I3@', '1 CHIL @I3@\n2 _FREL Natural')
        .replace('1 FAMS @F1@\n0 @I2@', '1 FAMS @F1@\n1 FAMS @F2@\n0 @I2@')
        .replace('0 TRLR', ['0 @I5@ INDI', '1 NAME Pedrito /Cruz/', '1 SEX M', '1 FAMS @F2@', '0 @I6@ INDI', '1 NAME Ana /Cruz/', '1 SEX F', '1 FAMC @F2@',
          '0 @F2@ FAM', '1 HUSB @I5@', '1 WIFE @I1@', '1 CHIL @I6@', '2 _FREL Foster', '0 TRLR'].join('\n')));
      expect(edit.combinePeople(id('Pedro'), id('Pedrito'))).toBeNull();

      const lines = await exported();

      const at = lines.indexOf('1 CHIL @I3@');
      expect(lines.slice(at, at + 4)).toEqual(['1 CHIL @I3@', '2 _FREL Natural', '1 CHIL @I6@', '2 _FREL Foster']);
    });

    it.each(['U', 'M', 'F'] as const)('two partners who both have sex %s are still a couple after export and import', async (sex) => {
      const a = edit.createIndividual({ given: 'Alex', surname: 'Lim', sex });
      const b = edit.createIndividual({ given: 'Sam', surname: 'Go', sex });
      edit.linkSpouses(a, b);

      const back = load((await exported()).join('\n')).model;

      const names = [...back.unions.values()].map((u) => u.spouseIds.map((s) => back.individuals.get(s)!.names[0].given));
      expect(names).toContainEqual(['Alex', 'Sam']);
    });

    it('a husband and a wife are written once each, and a partner listed twice is read once', async () => {
      expect((await exported()).filter((l) => /^1 (HUSB|WIFE)/.test(l))).toEqual(['1 HUSB @I2@', '1 WIFE @I1@']);

      const twice = load(FILE.replace('1 HUSB @I2@', '1 HUSB @I2@\n1 HUSB @I2@')).model;
      expect([...twice.unions.values()][0].spouseIds).toHaveLength(2);
    });
  });

  it('a note of several lines is written with CONT lines and reads back the same', async () => {
    const text = FILE.replace('1 _XYZ keep-me', '1 _XYZ keep-me\n1 NOTE first\n2 CONT second\n2 CONT\n2 CONT after a blank');
    await open(text);

    const out = await readText((await exporter.buildFile())!.blob);

    expect(out).toContain('1 NOTE first\n2 CONT second\n2 CONT\n2 CONT after a blank\n');
    expect(parseGedcomBytes(new TextEncoder().encode(out)).report).toEqual([]);
    expect([...load(out).model.individuals.values()][0].notes).toEqual(['first\nsecond\n\nafter a blank']);
  });

  describe('notes and sex from the person editor', () => {
    const ROSA = { given: 'Rosa', surname: 'Cruz', sex: 'F' as const };
    /** FILE with these lines on Rosa's record. */
    const withRosa = (...lines: string[]) => FILE.replace('1 _XYZ keep-me', ['1 _XYZ keep-me', ...lines].join('\n'));
    const SHARED = ['0 @N1@ NOTE Shared text', '0 TRLR'].join('\n');
    /** The NOTE lines, with what is under them, of the person's exported record. */
    const notesOf = (lines: string[], given: string) => {
      const at = lines.findIndex((l) => l.startsWith(`1 NAME ${given} `));
      const end = lines.findIndex((l, i) => i > at && l.startsWith('0 '));
      let inNote = false;
      return lines.slice(at, end).filter((l) => (inNote = l.startsWith('1 ') ? l.startsWith('1 NOTE') : inNote));
    };

    it('a note typed for a new person is exported', async () => {
      edit.createIndividual({ given: 'Lina', surname: 'Reyes', sex: 'F', notes: 'typed\nsecond line' });

      const lines = await exported();

      expect(notesOf(lines, 'Lina')).toEqual(['1 NOTE typed', '2 CONT second line']);
      const back = [...load(lines.join('\n')).model.individuals.values()].find((i) => i.names[0].given === 'Lina')!;
      expect(back.notes).toEqual(['typed\nsecond line']);
    });

    it('a note typed for an imported person is exported, once however often it is saved', async () => {
      edit.updateIndividual(id('Rosa'), { ...ROSA, notes: 'typed' });
      edit.updateIndividual(id('Rosa'), { ...ROSA, notes: 'typed' });

      expect(notesOf(await exported(), 'Rosa')).toEqual(['1 NOTE typed']);
    });

    it('changing the note changes the first note only and keeps its source and the other notes', async () => {
      await open(withRosa('1 NOTE old', '2 SOUR Parish book', '1 NOTE another'));
      edit.updateIndividual(id('Rosa'), { ...ROSA, notes: 'changed' });

      expect(notesOf(await exported(), 'Rosa')).toEqual(['1 NOTE changed', '2 SOUR Parish book', '1 NOTE another']);
      expect(store.individuals().find((i) => i.id === id('Rosa'))!.notes).toEqual(['changed', 'another']);
    });

    it.each(['', '  \n '])('clearing the note (%j) removes the first note only', async (notes) => {
      await open(withRosa('1 NOTE old', '1 NOTE another'));
      edit.updateIndividual(id('Rosa'), { ...ROSA, notes });

      expect(notesOf(await exported(), 'Rosa')).toEqual(['1 NOTE another']);
      expect(store.individuals().find((i) => i.id === id('Rosa'))!.notes).toEqual(['another']);
    });

    // 5.5.1 writes a shared note as a NOTE record, version 7 as SNOTE.
    describe.each(['NOTE', 'SNOTE'])('a shared note (0 @N1@ %s)', (tag) => {
      const RECORD = [`0 @N1@ ${tag} Shared text`, '1 CONT line two'];
      const SHOWN = 'Shared text\nline two';
      const notes = () => store.individuals().find((i) => i.id === id('Rosa'))!.notes;
      /** Pedro has the same note. */
      const shared = () => open(withRosa('1 NOTE @N1@', '1 NOTE own').replace('1 NAME Pedro /Cruz/', '1 NAME Pedro /Cruz/\n1 NOTE @N1@').replace('0 TRLR', [...RECORD, '0 TRLR'].join('\n')));
      const recordKept = (lines: string[]) => expect(lines.join('\n')).toContain(RECORD.join('\n'));

      it('is shown, and exported as it was', async () => {
        await shared();
        expect(notes()).toEqual([SHOWN, 'own']);
        edit.updateIndividual(id('Rosa'), { ...ROSA, notes: SHOWN });

        const lines = await exported();

        expect(notesOf(lines, 'Rosa')).toEqual(['1 NOTE @N1@', '1 NOTE own']);
        recordKept(lines);
      });

      it.each([['changed', ['1 NOTE only Rosa', '1 NOTE own'], 'only Rosa'], ['cleared', ['1 NOTE own'], '']])('%s for one person, stays for the others', async (_case, left, text) => {
        await shared();
        edit.updateIndividual(id('Rosa'), { ...ROSA, notes: text });

        const lines = await exported();

        expect(notesOf(lines, 'Rosa')).toEqual(left);
        expect(notesOf(lines, 'Pedro')).toEqual(['1 NOTE @N1@']);
        recordKept(lines);
      });
    });

    it('a note typed where the shared note is missing from the file keeps the line', async () => {
      await open(withRosa('1 NOTE @N9@'));
      edit.updateIndividual(id('Rosa'), { ...ROSA, notes: 'typed' });

      expect(notesOf(await exported(), 'Rosa')).toEqual(['1 NOTE typed', '1 NOTE @N9@']);
      expect(store.individuals().find((i) => i.id === id('Rosa'))!.notes).toEqual(['typed', '']);
    });

    it('saving without a change alters no line', async () => {
      await open(withRosa('1 NOTE old', '2 CONT line two', '2 SOUR Parish book', '1 NOTE @N1@', '1 NOTE another').replace('0 TRLR', SHARED));
      const before = await exported();
      edit.updateIndividual(id('Rosa'), { ...ROSA, birthDate: '1930', notes: 'old\nline two' });

      expect(await exported()).toEqual(before);
      expect(store.individuals().find((i) => i.id === id('Rosa'))!.notes).toEqual(['old\nline two', 'Shared text', 'another']);
    });

    it.each(['1 NAME Rosa /Cruz/ Jr', '1 NAME Rosa', '1 NAME /Cruz/ Rosa', '1 NAME Rosa /Cruz/\n1 NAME Rosing /Cruz/'])('typing a note leaves the name as it was: %j', async (name) => {
      await open(FILE.replace('1 NAME Rosa /Cruz/\n2 GIVN Rosa\n2 SURN Cruz', name));
      const before = await exported();
      const rosa = store.individuals().find((i) => i.rawRef!.xref === '@I1@')!;
      const { given = '', surname = '' } = rosa.names[0];
      edit.updateIndividual(rosa.id, { given, surname, sex: 'F', birthDate: '1930', notes: 'typed' });

      expect((await exported()).filter((l) => l !== '1 NOTE typed')).toEqual(before);
      expect(store.individuals().find((i) => i.id === rosa.id)!.names).toEqual(rosa.names);
    });

    it('a sex set for a person whose record had none is exported; unknown adds no line', async () => {
      await open(FILE.replace('1 SEX F\n', ''));
      edit.updateIndividual(id('Rosa'), { ...ROSA, sex: 'U' });
      expect((await exported()).filter((l) => l.startsWith('1 SEX'))).toEqual(['1 SEX M', '1 SEX M']);

      edit.updateIndividual(id('Rosa'), ROSA);

      const back = load((await exported()).join('\n')).model;
      expect([...back.individuals.values()].map((i) => i.sex)).toEqual(['F', 'M', 'M']);
    });
  });

  describe('names from the person editor', () => {
    const NAME = '1 NAME Rosa /Cruz/\n2 GIVN Rosa\n2 SURN Cruz\n';
    const rosa = () => store.individuals().find((i) => i.rawRef!.xref === '@I1@')!;
    /** Opens FILE with these lines as Rosa's name, saves the form with this name, and returns her exported record. */
    async function rename(name: string, given: string, surname: string) {
      await open(FILE.replace(NAME, name && `${name}\n`));
      edit.updateIndividual(rosa().id, { given, surname, sex: 'F', birthDate: '1930' });
      const lines = await exported();
      // The app shows what a new import of the file would show.
      const back = [...load(lines.join('\n')).model.individuals.values()].find((i) => i.sourceXref === '@I1@')!;
      expect(rosa().names).toEqual(back.names);
      const at = lines.indexOf('0 @I1@ INDI');
      return lines.slice(at + 1, lines.findIndex((l, i) => i > at && l.startsWith('0 ')));
    }

    it('a new given name keeps the suffix, the lines under the name and the second name', async () => {
      const record = await rename('1 NAME Rosa /Cruz/ Jr\n2 GIVN Rosa\n2 SURN Cruz\n2 NSFX Jr\n2 _MARNM Lim\n1 NAME Rosing /Cruz/\n2 TYPE aka', 'Rosalia', 'Cruz');

      const at = record.indexOf('1 NAME Rosalia /Cruz/ Jr');
      expect(record.slice(at, at + 7)).toEqual([
        '1 NAME Rosalia /Cruz/ Jr', '2 GIVN Rosalia', '2 SURN Cruz', '2 NSFX Jr', '2 _MARNM Lim', '1 NAME Rosing /Cruz/', '2 TYPE aka']);
      expect(rosa().names.map((n) => n.full)).toEqual(['Rosalia Cruz Jr', 'Rosing Cruz']);
    });

    it.each([
      ['a plain name', '1 NAME Rosa /Cruz/', 'Rosalia', 'Reyes', '1 NAME Rosalia /Reyes/'],
      ['a suffix after a comma', '1 NAME Rosa /Cruz/, Jr.', 'Rosa', 'Reyes', '1 NAME Rosa /Reyes/, Jr.'],
      ['a suffix typed into the given name is not doubled', '1 NAME Rosa /Cruz/ Jr', 'Rosa Jr', 'Cruz', '1 NAME Rosa Jr /Cruz/'],
      ['a suffix typed into the surname is not doubled', '1 NAME Rosa /Cruz/ Jr', 'Rosa', 'Cruz Jr', '1 NAME Rosa /Cruz Jr/'],
      ['surname first, given name typed', '1 NAME /Cruz/ Rosa', 'Rosa', 'Cruz', '1 NAME Rosa /Cruz/'],
      ['surname first, given name changed', '1 NAME /Cruz/ Rosa Jr\n2 GIVN Rosa', 'Rosalia', 'Cruz', '1 NAME Rosalia /Cruz/ Jr'],
      ['surname first, only the surname changed', '1 NAME /Cruz/ Rosa', '', 'Reyes', '1 NAME /Reyes/ Rosa'],
      ['a record without a name', '', 'Rosalia', 'Cruz', '1 NAME Rosalia /Cruz/'],
    ])('%s', async (_case, name, given, surname, line) => {
      expect((await rename(name, given, surname)).filter((l) => l.startsWith('1 NAME'))).toEqual([line]);
    });
  });

  it('export still downloads the built file and returns its format', async () => {
    const download = vi.spyOn(exporter as unknown as { download(blob: Blob, name: string): void }, 'download').mockImplementation(() => undefined);

    const format = await exporter.export();

    expect(format).toBe('ged');
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0][1]).toBe('family-tree.ged');
  });
});
