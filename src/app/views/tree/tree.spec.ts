import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { select } from 'd3-selection';
import { zoomIdentity, ZoomBehavior } from 'd3-zoom';
import { TreeViewComponent } from './tree';
import { TreeStore } from '../../core/tree-store/tree.store';
import type { Individual, Union } from '../../core/model/types';
import { CARD_W, CARD_H } from '../../layout/pedigree-layout';

const person = (id: string, name: string): Individual => ({
  id, names: [{ full: `${name} Cruz`, given: name, surname: 'Cruz' }], sex: 'U', events: [], unions: [], mediaIds: [], notes: [],
});

describe('TreeViewComponent', () => {
  beforeEach(() => TestBed.resetTestingModule());

  // The zoom is set up when the drawing is shown. It must not depend on the SVG's viewBox or width (jsdom and some
  // browsers do not give them), so the visible area is measured from the element instead.
  it('renders the drawing and sets up pan and zoom without an SVG viewBox', () => {
    TestBed.configureTestingModule({ imports: [TreeViewComponent] });
    const store = TestBed.inject(TreeStore);
    store.setTreeId('tree-view-test');
    store.setIndividuals([person('a', 'Rosa')]);
    const f = TestBed.createComponent(TreeViewComponent);
    expect(() => f.detectChanges()).not.toThrow();
    const svg = f.nativeElement.querySelector('svg.tree-svg') as SVGSVGElement;
    expect(svg).not.toBeNull();
    expect((svg as unknown as { __zoom?: unknown }).__zoom).toBeDefined();
  });

  // Rosa and Pedro are married with a child Juan. The layout follows each person's own list of families, so both
  // spouses name the family.
  function setupFamily() {
    TestBed.configureTestingModule({ imports: [TreeViewComponent] });
    const store = TestBed.inject(TreeStore);
    store.setTreeId('tree-click-test');
    const withFamily = (p: Individual): Individual => ({ ...p, unions: [{ unionId: 'F1' }] });
    store.setIndividuals([withFamily(person('a', 'Rosa')), withFamily(person('b', 'Pedro')), person('c', 'Juan')]);
    store.setUnions([{ id: 'F1', spouseIds: ['a', 'b'], events: [], childLinks: [{ childId: 'c', citations: [], notes: [] }] }]);
    const f = TestBed.createComponent(TreeViewComponent);
    f.detectChanges();
    const svg = f.nativeElement.querySelector('svg.tree-svg') as SVGSVGElement;
    svg.getBoundingClientRect = () => ({ width: 800, height: 600, x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 600, toJSON: () => ({}) });
    const card = (name: string) =>
      (Array.from(f.nativeElement.querySelectorAll('g.card-node')) as HTMLElement[]).find((c) => c.getAttribute('aria-label') === name)!;
    const expectCentredOnFocus = () => {
      const focus = f.componentInstance.layout().nodes.find((n) => n.isFocus)!;
      const m = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(svg.querySelector('g')!.getAttribute('transform')!)!;
      expect([+m[1], +m[2]]).toEqual([400 - (focus.x + CARD_W / 2), 300 - (focus.y + CARD_H / 2)]);
    };
    return { f, card, expectCentredOnFocus };
  }

  it('clicking a card focuses that person and centres the drawing on them', () => {
    const { f, card, expectCentredOnFocus } = setupFamily();
    card('Pedro Cruz').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    f.detectChanges();
    expect(f.componentInstance.focusId()).toBe('b');
    expectCentredOnFocus();
  });

  it('pressing Enter on a card centres it too', () => {
    const { f, card, expectCentredOnFocus } = setupFamily();
    card('Pedro Cruz').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    f.detectChanges();
    expect(f.componentInstance.focusId()).toBe('b');
    expectCentredOnFocus();
  });

  describe('centring on the focused person', () => {
    // The canvas is 800 x 600 for every element, so the first render already has a size to centre in.
    const rect = { width: 800, height: 600, x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 600, toJSON: () => ({}) } as DOMRect;
    beforeEach(() => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect));
    afterEach(() => vi.restoreAllMocks());

    const translate = (svg: SVGSVGElement) =>
      /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(svg.querySelector('g')!.getAttribute('transform')!)!.slice(1).map(Number);

    async function open() {
      TestBed.configureTestingModule({ imports: [TreeViewComponent] });
      const store = TestBed.inject(TreeStore);
      store.setTreeId('tree-centre-test');
      const withFamily = (p: Individual): Individual => ({ ...p, unions: [{ unionId: 'F1' }] });
      store.setIndividuals([withFamily(person('a', 'Rosa')), withFamily(person('b', 'Pedro')), person('c', 'Juan')]);
      store.setUnions([{ id: 'F1', spouseIds: ['a', 'b'], events: [], childLinks: [{ childId: 'c', citations: [], notes: [] }] }]);
      const f = TestBed.createComponent(TreeViewComponent);
      f.detectChanges();
      await f.whenStable();
      const svg = f.nativeElement.querySelector('svg.tree-svg') as SVGSVGElement;
      const centred = () => {
        const focus = f.componentInstance.layout().nodes.find((n) => n.isFocus)!;
        return [400 - (focus.x + CARD_W / 2), 300 - (focus.y + CARD_H / 2)];
      };
      return { f, svg, centred };
    }

    it('centres the first focused person when the tree opens', async () => {
      const { f, svg, centred } = await open();
      expect(f.componentInstance.focusId()).toBe('a');
      expect(translate(svg)).toEqual(centred());
    });

    it('Recenter returns to the focused person after the drawing was moved', async () => {
      const { f, svg, centred } = await open();
      const zoom = (f.componentInstance as unknown as { zoomBehavior: ZoomBehavior<SVGSVGElement, unknown> }).zoomBehavior;
      zoom.transform(select(svg), zoomIdentity.translate(-900, 750).scale(0.5)); // somewhere else entirely
      expect(translate(svg)).toEqual([-900, 750]);

      (f.nativeElement.querySelector('.recenter-btn') as HTMLButtonElement).click();

      expect(translate(svg)).toEqual(centred());
    });
  });

  it('names the person the tree is centred on, and follows a newly chosen card', () => {
    const { f, card } = setupFamily();
    const label = () => (f.nativeElement.querySelector('.tree-toolbar .focus-name-bar') as HTMLElement | null)?.textContent?.replace(/\s+/g, ' ').trim();
    expect(label()).toBe('Centred on Rosa Cruz');

    card('Pedro Cruz').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    f.detectChanges();

    expect(label()).toBe('Centred on Pedro Cruz');
  });

  // The marks on a card: what the drawing shows is also said in the card's label.
  describe('card marks', () => {
    const child = (childId: string, pedi?: string) => ({ childId, pedi, citations: [], notes: [] });
    const inFamilies = (p: Individual, ...ids: string[]): Individual => ({ ...p, unions: ids.map((unionId) => ({ unionId })) });
    function show(people: Individual[], unions: Union[] = []) {
      TestBed.configureTestingModule({ imports: [TreeViewComponent] });
      const store = TestBed.inject(TreeStore);
      store.setTreeId('tree-marks-test');
      store.setIndividuals(people);
      store.setUnions(unions);
      const f = TestBed.createComponent(TreeViewComponent);
      f.detectChanges();
      const cards = () => Array.from((f.nativeElement as HTMLElement).querySelectorAll<SVGGElement>('g.card-node'));
      const labelsWith = (mark: string) => cards().filter((c) => c.querySelector(mark)).map((c) => c.getAttribute('aria-label')).sort();
      return { f, cards, labelsWith };
    }

    it('DNA tested: the badge and the label, on that card only', () => {
      const rosa: Individual = { ...person('a', 'Rosa'), rawRef: { level: 0, tag: 'INDI', children: [{ level: 1, tag: '_DNA', value: 'Y', children: [] }] } };
      const { labelsWith, cards } = show([rosa, person('b', 'Pedro')]);
      expect(cards()).toHaveLength(2);
      expect(labelsWith('.dna-badge')).toEqual(['Rosa Cruz, DNA tested']);
    });

    it('deceased: a death record or a birth over 100 years ago gives the corner band; a living person has none', () => {
      const pedro: Individual = { ...person('b', 'Pedro'), events: [{ type: 'DEAT', citations: [], notes: [] }] };
      const lola: Individual = { ...person('c', 'Lola'), events: [{ type: 'BIRT', date: '1850', citations: [], notes: [] }] };
      const { labelsWith, cards } = show([person('a', 'Rosa'), pedro, lola]);
      expect(labelsWith('.deceased-band')).toEqual(['Lola Cruz, deceased', 'Pedro Cruz, deceased']);
      expect(cards().map((c) => c.getAttribute('aria-label'))).toContain('Rosa Cruz');
    });

    it('adopted: the badge on the child only, whatever the case of the file\'s PEDI value', () => {
      const { labelsWith } = show(
        [inFamilies(person('a', 'Rosa'), 'F1'), person('b', 'Juan'), person('c', 'Ana'), person('d', 'Luz')],
        [{ id: 'F1', spouseIds: ['a'], events: [], childLinks: [child('b', 'adopted'), child('c', 'ADOPTED'), child('d', 'birth')] }],
      );
      expect(labelsWith('.adopted-badge')).toEqual(['Ana Cruz, adopted', 'Juan Cruz, adopted']);
    });

    // Z has A and C; A has X, C has Y; the cousins X and Y are partners with child K.
    const cousins = () => show(
      [inFamilies(person('Z', 'Z'), 'U1'), inFamilies(person('A', 'A'), 'UA'), inFamilies(person('C', 'C'), 'UC'),
        inFamilies(person('X', 'X'), 'UXY'), inFamilies(person('Y', 'Y'), 'UXY'), person('K', 'K')],
      [
        { id: 'U1', spouseIds: ['Z'], events: [], childLinks: [child('A'), child('C')] },
        { id: 'UA', spouseIds: ['A'], events: [], childLinks: [child('X')] },
        { id: 'UC', spouseIds: ['C'], events: [], childLinks: [child('Y')] },
        { id: 'UXY', spouseIds: ['X', 'Y'], events: [], childLinks: [child('K')] },
      ],
    );

    it('cousins who married: both cards of a person carry one number in "One person\'s line", and none in "Everyone"', () => {
      const { f, cards, labelsWith } = cousins();
      expect(cards()).toHaveLength(6); // Everyone draws each person once
      expect(labelsWith('.repeat-badge')).toEqual([]);

      f.componentInstance.chooseScope('line');
      f.detectChanges();
      const of = (name: string) => cards().filter((c) => c.getAttribute('aria-label')!.startsWith(`${name} Cruz`));
      const marks = (name: string) => of(name).map((c) => c.querySelector('.repeat-badge text')?.textContent?.trim());
      expect(marks('X')).toHaveLength(2);
      expect(new Set(marks('X')).size).toBe(1);
      expect(new Set(marks('Y')).size).toBe(1);
      expect([marks('X')[0], marks('Y')[0]].sort()).toEqual(['1', '2']);
      expect(marks('K')).toEqual([undefined]);
      expect(of('X')[0].getAttribute('aria-label')).toBe(`X Cruz, same person as the other card marked ${marks('X')[0]}`);
    });

    it('pointing at one card outlines the other card of that person; choosing it clears the outline', () => {
      const { f, cards } = cousins();
      f.componentInstance.chooseScope('line');
      f.detectChanges();
      const outlined = () => cards().filter((c) => c.classList.contains('same-person')).map((c) => c.getAttribute('aria-label')![0]);
      const x = cards().find((c) => c.getAttribute('aria-label')!.startsWith('X Cruz'))!;
      x.dispatchEvent(new Event('mouseenter'));
      f.detectChanges();
      expect(outlined()).toEqual(['X', 'X']);
      x.dispatchEvent(new Event('mouseleave'));
      f.detectChanges();
      expect(outlined()).toEqual([]);
      x.dispatchEvent(new Event('mouseenter'));
      x.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      f.detectChanges();
      expect(outlined()).toEqual([]);
    });

    it('a person drawn once is not outlined when pointed at', () => {
      const { f, cards } = cousins();
      cards()[0].dispatchEvent(new Event('mouseenter'));
      f.detectChanges();
      expect(cards().some((c) => c.classList.contains('same-person'))).toBe(false);
    });
  });
});
