import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { KaliwatDb } from './kaliwat-db';
import { PersistenceService } from './persistence.service';
import type { GedcomNode, Individual } from '../model/types';

let dbSeq = 0;

describe('PersistenceService.saveTree', () => {
  let testDb: KaliwatDb;
  let service: PersistenceService;

  beforeEach(() => {
    testDb = new KaliwatDb(`kaliwat-persist-test-${++dbSeq}`);
    service = new PersistenceService();
    // The service reads its database from a private field; give it this test's own database. (In the full test run the
    // module-level singleton is not reachable from the service's chunk, so relying on it fails there.)
    (service as unknown as { _db: KaliwatDb })._db = testDb;
  });

  afterEach(() => {
    service.ngOnDestroy();
    testDb.close();
  });

  it('keeps the stored meta when none is passed', async () => {
    await testDb.trees.put({ id: 'meta-keep', meta: { gedcomVersion: '5.5.1', charset: 'UTF-8' }, updatedAt: 1 });

    await service.saveTree('meta-keep');

    const row = (await testDb.trees.get('meta-keep'))!;
    expect(row.meta).toEqual({ gedcomVersion: '5.5.1', charset: 'UTF-8' });
    expect(row.updatedAt).toBeGreaterThan(1);
  });

  it('replaces the stored meta when meta is passed', async () => {
    await testDb.trees.put({ id: 'meta-keep', meta: { gedcomVersion: '5.5.1', charset: 'UTF-8' }, updatedAt: 1 });

    await service.saveTree('meta-keep', { gedcomVersion: '7.0' });

    expect((await testDb.trees.get('meta-keep'))!.meta).toEqual({ gedcomVersion: '7.0' });
  });

  it('stores empty meta for a tree that has none yet', async () => {
    await service.saveTree('brand-new');

    expect((await testDb.trees.get('brand-new'))!.meta).toEqual({});
  });
});

// Before the editor wrote notes and a missing sex to the person's record, they were stored in the model only.
describe('PersistenceService.loadIndividuals brings older edits into the record', () => {
  const TREE = 'older-edits';
  let testDb: KaliwatDb;
  let service: PersistenceService;

  beforeEach(() => {
    testDb = new KaliwatDb(`kaliwat-persist-test-${++dbSeq}`);
    service = new PersistenceService();
    (service as unknown as { _db: KaliwatDb })._db = testDb;
  });

  afterEach(() => {
    service.ngOnDestroy();
    testDb.close();
  });

  const n = (tag: string, value?: string, pointer?: string): GedcomNode => ({ level: 1, tag, value, pointer, children: [] });
  /** Stores one person and loads them back: their record's lines ("TAG value") and their notes. */
  async function reload(sex: string, notes: string[], record: GedcomNode[], ast: GedcomNode[] = []) {
    const person: Individual = {
      id: 'P', names: [{ full: 'Rosa' }], sex, events: [], unions: [], mediaIds: [], notes,
      rawRef: { level: 0, tag: 'INDI', xref: '@I1@', children: record },
    };
    await testDb.individuals.put({ treeId: TREE, id: 'P', data: person });
    await testDb.rawAst.put({ treeId: TREE, id: 'root', nodes: ast });
    const [back] = await service.loadIndividuals(TREE);
    return { lines: back.rawRef!.children.map((c) => `${c.tag} ${c.pointer ?? c.value ?? ''}`.trim()), notes: back.notes };
  }

  it('a typed note and a set sex that the record lacks are added', async () => {
    expect(await reload('F', ['typed'], [n('NAME', 'Rosa')])).toEqual({ lines: ['NAME Rosa', 'SEX F', 'NOTE typed'], notes: ['typed'] });
  });

  it('a changed note replaces the first one, and the notes the old save dropped are back', async () => {
    expect(await reload('F', ['changed'], [n('SEX', 'F'), n('NOTE', 'old'), n('NOTE', 'another')]))
      .toEqual({ lines: ['SEX F', 'NOTE changed', 'NOTE another'], notes: ['changed', 'another'] });
  });

  it('a note cleared in the older version is shown again: the file still has it', async () => {
    expect(await reload('F', [], [n('SEX', 'F'), n('NOTE', 'old')])).toEqual({ lines: ['SEX F', 'NOTE old'], notes: ['old'] });
  });

  const record = (tag: string): GedcomNode => ({ level: 0, tag, xref: '@N1@', value: 'Shared', children: [] });

  it('a note typed in the box that was empty next to a 5.5.1 shared note keeps the shared one', async () => {
    expect(await reload('F', ['typed'], [n('SEX', 'F'), n('NOTE', undefined, '@N1@')], [record('NOTE')]))
      .toEqual({ lines: ['SEX F', 'NOTE typed', 'NOTE @N1@'], notes: ['typed', 'Shared'] });
  });

  it('a note typed over the shown text of a version 7 shared note replaces it', async () => {
    expect(await reload('F', ['typed'], [n('SEX', 'F'), n('NOTE', undefined, '@N1@')], [record('SNOTE')]))
      .toEqual({ lines: ['SEX F', 'NOTE typed'], notes: ['typed'] });
  });

  it.each([['imported', ['', 'own']], ['saved once in the editor', []]])('a 5.5.1 shared note gets its text: %s', async (_case, stored) => {
    expect(await reload('F', stored, [n('SEX', 'F'), n('NOTE', undefined, '@N1@'), n('NOTE', 'own')], [record('NOTE')]))
      .toEqual({ lines: ['SEX F', 'NOTE @N1@', 'NOTE own'], notes: ['Shared', 'own'] });
  });

  it.each([
    ['a plain note', ['one'], [n('SEX', 'F'), n('NOTE', 'one')]],
    ['two notes', ['one', 'two'], [n('SEX', 'F'), n('NOTE', 'one'), n('NOTE', 'two')]],
    ['a shared note whose text is shown', ['Shared'], [n('SEX', 'F'), n('NOTE', undefined, '@N1@')]],
    ['no sex and no notes', [], [n('NAME', 'Rosa')]],
  ])('a record that is in step stays as it is: %s', async (_name, notes, own) => {
    const lines = own.map((c) => `${c.tag} ${c.pointer ?? c.value}`);
    for (const tag of ['NOTE', 'SNOTE']) expect(await reload(own[0].tag === 'SEX' ? 'F' : 'U', notes, own, [record(tag)])).toEqual({ lines, notes });
  });
});
