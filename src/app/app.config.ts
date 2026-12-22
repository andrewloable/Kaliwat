import {
  ApplicationConfig, provideBrowserGlobalErrorListeners,
  provideZoneChangeDetection, APP_INITIALIZER, inject,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { routes } from './app.routes';
import { PersistenceService } from './core/db/persistence.service';
import { TreeStore } from './core/tree-store/tree.store';
import { addLinks, oneSidedLinks } from './gedcom/normalize/normalizer';

export function restoreTreeFactory(persistence: Pick<PersistenceService, 'loadLatestTreeId' | 'loadIndividuals' | 'loadUnions' | 'loadRawAst'>, store: TreeStore) {
  return async () => {
    const treeId = await persistence.loadLatestTreeId();
    if (!treeId) return;
    const [individuals, unions] = await Promise.all([
      persistence.loadIndividuals(treeId),
      persistence.loadUnions(treeId),
    ]);
    if (!individuals.length) return;
    // Trees stored before the import read these links lack them. Only for people of the imported file: for someone who
    // came in with a merge, a missing link can also mean that the user removed it.
    const missing = oneSidedLinks(individuals, unions);
    if (missing.length) {
      const inFile = new Set((await persistence.loadRawAst(treeId)).filter((n) => n.tag === 'INDI').map((n) => n.xref));
      addLinks(missing.filter((l) => inFile.has(l.child.sourceXref)));
    }
    store.setTreeId(treeId);
    store.setIndividuals(individuals);
    store.setUnions(unions);
    store.importStatus.set({ kind: 'success', treeId, total: individuals.length, skipped: 0, warnings: [] });
  };
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes),
    {
      provide: APP_INITIALIZER,
      useFactory: (p: PersistenceService, s: TreeStore) => restoreTreeFactory(p, s),
      deps: [PersistenceService, TreeStore],
      multi: true,
    },
  ],
};
