import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { TreeStore } from '../../core/tree-store/tree.store';
import { EditService } from '../../core/edit/edit.service';
import { PersistenceService } from '../../core/db/persistence.service';
import type { RelativeKind } from '../../core/edit/relative-defaults';
import { QuickAddRelativeComponent } from './quick-add-relative';

// Cousins who married: the relative is already in the tree, so the form picks them instead of making a new person.
describe('QuickAddRelativeComponent: existing person', () => {
  let store: TreeStore;
  let service: EditService;
  const mk = (given: string, sex: 'M' | 'F') => service.createIndividual({ given, surname: 'Cruz', sex });

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [QuickAddRelativeComponent],
      providers: [TreeStore, EditService, { provide: PersistenceService, useValue: { scheduleWrite: vi.fn() } }],
    });
    store = TestBed.inject(TreeStore);
    service = TestBed.inject(EditService);
    store.setTreeId('quickadd-ui');
  });

  function open(anchor: string, kind: RelativeKind) {
    const f: ComponentFixture<QuickAddRelativeComponent> = TestBed.createComponent(QuickAddRelativeComponent);
    f.componentRef.setInput('anchorId', anchor);
    f.componentRef.setInput('kind', kind);
    const done = vi.fn();
    f.componentInstance.done.subscribe(done);
    f.detectChanges();
    return { f, done };
  }
  const el = (f: ComponentFixture<unknown>) => f.nativeElement as HTMLElement;
  const chooseExisting = (f: ComponentFixture<unknown>) => {
    (el(f).querySelector('input[name="mode"][value="existing"]') as HTMLInputElement).click();
    f.detectChanges();
  };
  const pick = (f: ComponentFixture<unknown>, name: string) => {
    const b = (Array.from(el(f).querySelectorAll('button.connect-item')) as HTMLButtonElement[]).find((x) => x.textContent?.includes(name))!;
    b.click();
    f.detectChanges();
  };

  it('Add spouse can pick someone already in the tree: no new person, they become partners', () => {
    const x = mk('Xavier', 'M');
    const y = mk('Yolanda', 'F');
    const before = store.individuals().length;
    const { f, done } = open(x, 'spouse');
    chooseExisting(f);
    expect(el(f).querySelector('input[name="given"]')).toBeNull(); // the new-person fields are gone
    expect(Array.from(el(f).querySelectorAll('button.connect-item')).some((b) => b.textContent?.includes('Xavier'))).toBe(false); // not themselves
    pick(f, 'Yolanda');
    expect(store.individuals()).toHaveLength(before);
    expect(store.unions().some((u) => u.spouseIds.includes(x) && u.spouseIds.includes(y))).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it.each([['child', true], ['parent', false], ['spouse', false]] as const)('Add %s says that the person leaves their parents: %s', (kind, says) => {
    const { f } = open(mk('Xavier', 'M'), kind);
    expect(el(f).textContent).not.toContain('moved out'); // a new person has no parents to leave
    chooseExisting(f);
    expect(el(f).textContent!.includes('moved out of that family')).toBe(says);
  });

  it('Add child under the chosen family can pick an existing child', () => {
    const mother = mk('Mother', 'F');
    service.linkSpouses(mother, mk('Jose', 'M'));
    const pedro = mk('Pedro', 'M');
    service.linkSpouses(mother, pedro);
    const kid = mk('Kiddo', 'M');
    const { f, done } = open(mother, 'child');
    (el(f).querySelector('select[name="otherParent"]') as HTMLSelectElement).value =
      store.unions().find((u) => u.spouseIds.includes(pedro))!.id;
    el(f).querySelector('select[name="otherParent"]')!.dispatchEvent(new Event('change'));
    chooseExisting(f);
    pick(f, 'Kiddo');
    const fam = store.unions().find((u) => u.childLinks.some((c) => c.childId === kid))!;
    expect(fam.spouseIds).toContain(pedro);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('Add parent can pick an existing person as the second parent', () => {
    const x = mk('Xavier', 'M');
    const k = service.addChild(x, { given: 'Kid', surname: 'Cruz', sex: 'M' });
    const y = mk('Yolanda', 'F');
    const { f, done } = open(k, 'parent');
    chooseExisting(f);
    pick(f, 'Yolanda');
    const fam = store.unions().find((u) => u.childLinks.some((c) => c.childId === k))!;
    expect([...fam.spouseIds].sort()).toEqual([x, y].sort());
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('shows the refusal and stays open when the link is not allowed', () => {
    const x = mk('Xavier', 'M');
    const k = service.addChild(x, { given: 'Kid', surname: 'Cruz', sex: 'M' });
    const { f, done } = open(k, 'parent');
    chooseExisting(f);
    pick(f, 'Xavier'); // already their parent
    expect(el(f).querySelector('[role="alert"]')?.textContent).toContain('already linked');
    expect(done).not.toHaveBeenCalled();
  });

  it('offers no existing-person choice for a sibling', () => {
    const x = mk('Xavier', 'M');
    const { f } = open(x, 'sibling');
    expect(el(f).querySelector('input[name="mode"]')).toBeNull();
  });

  it('Enter in the search box does not create a new person', async () => {
    const x = mk('Xavier', 'M'); // a child of a man gets his surname filled in
    const { f, done } = open(x, 'child');
    await f.whenStable();
    chooseExisting(f);
    const before = store.individuals().length;
    el(f).querySelector('form')!.dispatchEvent(new Event('submit'));
    f.detectChanges();
    expect(store.individuals()).toHaveLength(before);
    expect(done).not.toHaveBeenCalled();
    expect(el(f).querySelector('[role="alert"]')).toBeNull();
  });
});
