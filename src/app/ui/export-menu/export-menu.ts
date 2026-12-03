import { Component, ElementRef, HostListener, Injector, afterNextRender, computed, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { ExportService } from '../../export/export.service';
import { MediaService } from '../../media/media.service';
import { TreeStore } from '../../core/tree-store/tree.store';
import type { PageFormat } from '../../export/chart-export';

type Kind = 'file' | 'pdf' | 'tarp' | 'packed' | 'svg' | 'jpg';
const LABEL: Record<Kind, string> = { file: 'file', pdf: 'PDF', tarp: 'tarpaulin PNG', packed: 'packed tarpaulin PNG', svg: 'SVG', jpg: 'JPG' };

/**
 * Drop-down under the top bar's Export button: the GEDCOM file, plus the tree
 * chart (whole drawing of the current tree view) as PDF, SVG or JPG.
 */
@Component({
  selector: 'app-export-menu',
  template: `
    @if (isOpen()) {
      <div class="menu-backdrop" (click)="close(true)" aria-hidden="true"></div>
      <div class="menu" role="group" aria-label="Export options">
        <button type="button" class="item" [disabled]="!!busy()" (click)="run('file')">
          <span class="title">Family tree file</span>
          <span class="hint">.gdz with photos, else .ged</span>
        </button>

        <div class="section">Chart · current tree view</div>
        @if (!exportService.chart()) {
          <p class="note">Open the Tree view to export the chart.</p>
        }
        <div class="pdf-row">
          <button type="button" class="item" [disabled]="!chartReady()" (click)="run('pdf')">
            <span class="title">PDF</span>
            <span class="hint">printable pages</span>
          </button>
          <select aria-label="PDF page size" [disabled]="!chartReady()"
            [value]="pdfSize()" (change)="pdfSize.set($any($event.target).value)">
            <option value="a4">A4</option>
            <option value="a3">A3</option>
            <option value="a2">A2</option>
            <option value="letter">Letter</option>
            <option value="legal">Legal</option>
            <option value="tabloid">Tabloid</option>
          </select>
        </div>
        <button type="button" class="item" [disabled]="!chartReady()" (click)="run('tarp')">
          <span class="title">Tarpaulin 6×8 ft</span>
          <span class="hint">this tree view on one tarp, as large as it fits (PNG)</span>
        </button>
        <button type="button" class="item" [disabled]="!chartReady()" (click)="run('packed')">
          <span class="title">Tarp, packed (6x8 ft, one panel)</span>
          <span class="hint">the people in this tree view, cards packed tight, large even text (PNG)</span>
        </button>
        <button type="button" class="item" [disabled]="!chartReady()" (click)="run('svg')">
          <span class="title">SVG image</span>
          <span class="hint">vector, sharp at any zoom</span>
        </button>
        <button type="button" class="item" [disabled]="!chartReady()" (click)="run('jpg')">
          <span class="title">JPG image</span>
          <span class="hint">high resolution, one image</span>
        </button>

        @if (busy()) {
          <!-- The family file waits for the photo links to be downloaded, so it carries the images. -->
          @if (busy() === 'file' && media.linkDownload()?.running) {
            <p class="note" role="status">Downloading photos {{ media.linkDownload()!.done + media.linkDownload()!.failed }} of {{ media.linkDownload()!.total }}…</p>
          } @else {
            <p class="note" role="status">Exporting {{ busy() }}…</p>
          }
        }
        @if (photoNote(); as p) {
          <div class="note warn" role="status">
            <p>Exported. The smallest text prints {{ p.textIn.toFixed(2) }} in tall.</p>
            @if (p.small) {
              <p>That is under the {{ p.minIn }} in that reads well on a tarp: this view holds too many people for one
                tarp. Choose One person's line for a smaller family, or a person further down the tree.</p>
            }
            @if (p.missing.length) {
              <p>{{ p.missing.length }} {{ p.missing.length === 1 ? 'person has a photo' : 'people have photos' }} not downloaded
                (or not an image), so the card prints initials: {{ list(p.missing) }}. Download the photos and export again.</p>
            }
            @if (p.soft.length) {
              <p>{{ p.soft.length }} photo{{ p.soft.length === 1 ? ' is' : 's are' }} smaller than the {{ p.needPx }} px
                the card needs, so {{ p.soft.length === 1 ? 'it' : 'they' }} will print soft: {{ list(p.soft) }}.</p>
            }
          </div>
        }
        @if (packedNote(); as p) {
          <div class="note warn" role="status">
            <p>Exported {{ p.cards }} people. Their text prints {{ p.textPt.toFixed(1) }} pt tall.</p>
            @if (!p.meetsTarget) {
              <p>Best effort: under the 16 pt that reads well on a wall. Choose One person's line for a smaller family.</p>
            }
            @if (p.missingPhotos) {
              <p>{{ p.missingPhotos }} {{ p.missingPhotos === 1 ? 'photo is' : 'photos are' }} not downloaded, so
                {{ p.missingPhotos === 1 ? 'that card prints' : 'those cards print' }} without one.</p>
            }
          </div>
        }
        @if (error()) {
          <p class="note error" role="alert">{{ error() }}</p>
        }
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .menu-backdrop { position: fixed; inset: 0; z-index: 90; }
    .menu {
      position: fixed; top: 60px; right: 0.75rem; z-index: 91;
      width: min(300px, calc(100vw - 1.5rem));
      display: flex; flex-direction: column; gap: 2px; padding: 0.4rem;
      background: var(--card); border: 1px solid var(--line); border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0,0,0,.12);
    }
    .item {
      display: flex; flex-direction: column; align-items: flex-start; gap: 1px; flex: 1;
      padding: 0.5rem 0.65rem; min-height: 44px; text-align: left;
      background: none; border: none; border-radius: 7px; cursor: pointer; color: var(--ink);
      &:hover:not(:disabled) { background: var(--paper-2); }
      &:disabled { opacity: .45; cursor: default; }
    }
    .title { font-size: 0.9375rem; }
    .hint { font-size: 0.75rem; color: var(--ink-soft); }
    .section {
      margin: 0.4rem 0.65rem 0.1rem; font-size: 0.6875rem; font-weight: 600;
      text-transform: uppercase; letter-spacing: .05em; color: var(--ink-soft);
    }
    .pdf-row { display: flex; align-items: center; gap: 0.4rem; }
    select {
      padding: 0.25rem 0.4rem; border: 1px solid var(--line); border-radius: 6px;
      background: var(--paper); color: var(--ink); font-size: 1rem;
    }
    .note { margin: 0.25rem 0.65rem; font-size: 0.8125rem; color: var(--ink-soft); }
    .error { color: #a23b2d; }
    .warn { max-height: 40vh; overflow-y: auto; p { margin: 0 0 0.35rem; } }
  `],
})
export class ExportMenuComponent {
  protected readonly exportService = inject(ExportService);
  protected readonly media = inject(MediaService);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly store = inject(TreeStore);
  private readonly injector = inject(Injector);
  // The button that opened the menu: Escape and an outside click give focus back to it.
  private opener: HTMLElement | null = null;

  readonly isOpen = signal(false);
  readonly busy = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  /** After a tarp export: text that prints too small, photos that print soft or as initials (the menu stays open). */
  readonly photoNote = signal<{ textIn: number; small: boolean; minIn: number; soft: { name: string; px: number }[]; missing: string[]; needPx: number } | null>(null);
  /** After a packed tarp export: how large the text prints (the menu stays open to say so). */
  readonly packedNote = signal<{ textPt: number; meetsTarget: boolean; cards: number; missingPhotos: number } | null>(null);

  /** Up to 12 names, then a count; a photo's pixels in brackets. */
  list(items: (string | { name: string; px: number })[]): string {
    const names = items.slice(0, 12).map((x) => (typeof x === 'string' ? x : `${x.name} (${x.px} px)`));
    return names.join(', ') + (items.length > 12 ? ` and ${items.length - 12} more` : '');
  }
  readonly pdfSize = signal<PageFormat>('a4');
  readonly chartReady = computed(() => !!this.exportService.chart() && !this.busy());

  toggle(): void {
    this.error.set(null);
    this.photoNote.set(null);
    this.packedNote.set(null);
    if (this.isOpen()) return this.close();
    this.opener = document.activeElement as HTMLElement | null;
    this.isOpen.set(true);
    afterNextRender(() => (this.host.nativeElement as HTMLElement).querySelector<HTMLElement>('.menu button:not([disabled])')?.focus(), { injector: this.injector });
  }

  close(restoreFocus = false): void {
    this.isOpen.set(false);
    if (restoreFocus) this.opener?.focus();
    this.opener = null;
  }

  // Escape closes the menu wherever focus is (it is not modal, so focus may have left it).
  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.isOpen()) this.close(true);
  }

  async run(kind: Kind): Promise<void> {
    const chart = this.exportService.chart();
    if (this.busy() || (kind !== 'file' && !chart)) return;
    this.busy.set(LABEL[kind]);
    this.error.set(null);
    this.photoNote.set(null);
    this.packedNote.set(null);
    try {
      if (kind === 'file') {
        await this.exportService.export();
      } else {
        const chartExport = await import('../../export/chart-export'); // lazy: only when used
        if (kind === 'pdf') await chartExport.exportTreePdf(chart!, this.pdfSize());
        else if (kind === 'tarp') {
          const r = await chartExport.exportTreeTarp(chart!);
          const small = r.textIn < chartExport.TARP_MIN_TEXT_IN;
          // keep the menu open to show what will print badly
          if (small || r.soft.length || r.missing.length) return this.photoNote.set({ ...r, small, minIn: chartExport.TARP_MIN_TEXT_IN });
        }
        else if (kind === 'packed') {
          const { exportPackedTarp } = await import('../../export/tarp-render');
          const shown = new Set(this.exportService.shownPeople?.() ?? []);
          const treeId = this.store.currentTreeId();
          const r = await exportPackedTarp({
            individuals: new Map(this.store.individuals().filter((i) => shown.has(i.id)).map((i) => [i.id, i])),
            unions: new Map(this.store.unions().map((u) => [u.id, u])),
            gen: this.store.generations(),
            photoUrl: (m) => (treeId ? this.media.getThumbUrl(treeId, m) : Promise.resolve(null)),
          });
          return this.packedNote.set(r);
        }
        else if (kind === 'svg') await chartExport.exportTreeSvg(chart!);
        else await chartExport.exportTreeJpg(chart!);
      }
      this.close();
    } catch (e) {
      this.error.set(`Export failed: ${(e as Error).message || e}`);
    } finally {
      this.busy.set(null);
    }
  }
}
