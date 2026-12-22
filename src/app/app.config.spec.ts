import { describe, it, expect, vi } from 'vitest';
import { restoreTreeFactory } from './app.config';
import { TreeStore } from './core/tree-store/tree.store';
import type { GedcomNode, Individual, Union } from './core/model/types';

const n = (level: number, tag: string, more: Partial<GedcomNode> = {}): GedcomNode => ({ level, tag, children: [], ...more });

describe('restoring the stored tree', () => {
  /** A tree as the older import stored it: Lito's record names the family, the family has no CHIL for him and no link. */
  function stored(fileHasLito: boolean, listed = false) {
    const famc = n(1, 'FAMC', { pointer: '@F1@', children: [n(2, 'PEDI', { value: 'Adopted' })] });
    const person = (id: string, xref: string, lines: GedcomNode[] = []): Individual => ({
      id, sourceXref: xref, names: [{ full: id }], sex: 'M', events: [], unions: [], mediaIds: [], notes: [],
      rawRef: n(0, 'INDI', { xref, children: [n(1, 'SEX', { value: 'M' }), ...lines] }),
    });
    const people = [person('Pedro', '@I1@'), person('Rosa', '@I2@'), person('Lito', '@I4@', [famc])];
    const family: Union = {
      id: 'F', sourceXref: '@F1@', spouseIds: ['Pedro', 'Rosa'], events: [], childLinks: [],
      rawRef: n(0, 'FAM', { xref: '@F1@', children: listed ? [n(1, 'CHIL', { pointer: '@I4@' })] : [] }),
    };
    return {
      loadLatestTreeId: async () => 'T',
      loadIndividuals: async () => people,
      loadUnions: async () => [family],
      loadRawAst: vi.fn(async () => [n(0, 'INDI', { xref: '@I1@' }), ...(fileHasLito ? [n(0, 'INDI', { xref: '@I4@' })] : [])]),
    };
  }

  it('a child only their own record links to the family becomes a child of it', async () => {
    const store = new TreeStore();
    await restoreTreeFactory(stored(true), store)();
    expect(store.unions()[0].childLinks).toEqual([{ childId: 'Lito', pedi: 'Adopted', status: undefined, citations: [], notes: [] }]);
  });

  it('a child the user removed stays removed, and the original file is not read for it', async () => {
    const store = new TreeStore();
    const db = stored(true, true);
    await restoreTreeFactory(db, store)();
    expect(store.unions()[0].childLinks).toEqual([]);
    expect(db.loadRawAst).not.toHaveBeenCalled();
  });

  it('someone who is not in the imported file is left as they are', async () => {
    const store = new TreeStore();
    await restoreTreeFactory(stored(false), store)();
    expect(store.unions()[0].childLinks).toEqual([]);
  });
});
