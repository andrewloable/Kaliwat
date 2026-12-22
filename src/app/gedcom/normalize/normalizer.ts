import { GedcomNode, Individual, Union, MediaObject, PersonName, GedcomEvent, ChildLink, TreeModel, TreeMeta, UUID } from '../../core/model/types';
import { PointerTable } from '../../core/model/pointer-table';

export interface NormalizeReport {
  orphanPointers: string[];
  warnings: string[];
}

export interface NormalizeResult {
  model: TreeModel;
  pointerTable: PointerTable;
  report: NormalizeReport;
}

function findChildren(root: GedcomNode[], tag: string): GedcomNode[] {
  return root.filter((n) => n.tag === tag);
}

function childValue(node: GedcomNode, tag: string): string | undefined {
  return node.children.find((c) => c.tag === tag)?.value;
}

function childNodes(node: GedcomNode, tag: string): GedcomNode[] {
  return node.children.filter((c) => c.tag === tag);
}

function parseEvent(node: GedcomNode): GedcomEvent {
  const dateNode = node.children.find((c) => c.tag === 'DATE');
  // v7: DATE value may be empty; fall back to PHRASE subdirectory (human-readable text)
  const date = dateNode?.value || dateNode?.children.find((c) => c.tag === 'PHRASE')?.value;
  return {
    type: node.tag,
    date,
    place: childValue(node, 'PLAC'),
    citations: childNodes(node, 'SOUR').map((s) => s.pointer ?? s.value ?? ''),
    notes: childNodes(node, 'NOTE').map((n) => n.value ?? ''),
    ...(DESCRIBED_TAGS.has(node.tag) && node.value ? { description: node.value } : {}),
    raw: node,
  };
}

const EVENT_TAGS = new Set(['BIRT', 'DEAT', 'BURI', 'CREM', 'BAPM', 'CHR', 'CHRA', 'CONF', 'FCOM', 'ORDN', 'NATU', 'EMIG', 'IMMI', 'CENS', 'PROB', 'WILL', 'GRAD', 'RETI', 'EVEN', 'ADOP', 'OCCU', 'EDUC', 'RESI']);
// Records whose own value is meaningful text (not the usual "Y" flag)
const DESCRIBED_TAGS = new Set(['OCCU', 'EDUC', 'RESI', 'EVEN']);

export function parseName(node: GedcomNode): PersonName {
  const raw = node.value ?? '';
  const match = raw.match(/^([^/]*)\/?([^/]*)\/?(.*)$/);
  return {
    full: raw.replace(/\//g, '').trim(),
    given: match?.[1]?.trim() || childValue(node, 'GIVN'),
    surname: match?.[2]?.trim() || childValue(node, 'SURN'),
    prefix: childValue(node, 'NPFX'),
    suffix: childValue(node, 'NSFX'),
    type: childValue(node, 'TYPE'),
  };
}

/** The text of a file's shared notes by xref: NOTE records in 5.5.1, SNOTE in version 7. */
export function sharedNotes(records: GedcomNode[]): Map<string, string> {
  return new Map(records.flatMap((r) => ((r.tag === 'NOTE' || r.tag === 'SNOTE') && r.xref ? [[r.xref, r.value ?? ''] as const] : [])));
}

/** A person's notes, in the order of their record; a shared one gives its text ('' when the file does not have it). */
export function recordNotes(node: GedcomNode, shared: Map<string, string>): string[] {
  return childNodes(node, 'NOTE').map((n) => n.value ?? shared.get(n.pointer ?? '') ?? '');
}

/** A person's names, sex, events and notes, read from their INDI record. */
export function individualFacts(
  node: GedcomNode,
  shared: Map<string, string> = new Map(),
): Pick<Individual, 'names' | 'sex' | 'events' | 'notes'> {
  const names = childNodes(node, 'NAME').map(parseName);
  if (names.length === 0) names.push({ full: '' });
  const sex = childValue(node, 'SEX') ?? 'U';
  const events = node.children.filter((c) => EVENT_TAGS.has(c.tag)).map(parseEvent);
  return { names, sex, events, notes: recordNotes(node, shared) };
}

/** A family's events, read from its FAM record. */
export function unionEvents(node: GedcomNode): GedcomEvent[] {
  return node.children.filter((c) => c.tag === 'MARR' || c.tag === 'DIV' || EVENT_TAGS.has(c.tag)).map(parseEvent);
}

/** What a child's FAMC line says about the link. */
function famcDetails(famc: GedcomNode): Omit<ChildLink, 'childId'> {
  return {
    pedi: childValue(famc, 'PEDI'),
    status: childValue(famc, 'STAT'),
    citations: childNodes(famc, 'SOUR').map((s) => s.pointer ?? s.value ?? ''),
    notes: childNodes(famc, 'NOTE').map((n) => n.pointer ?? n.value ?? ''),
  };
}

export interface OneSidedLink { child: Individual; union: Union; famc: GedcomNode }

/** Links only the child's record has: a FAMC to a family whose record has no CHIL for them (MyHeritage writes adopted children so). */
export function oneSidedLinks(individuals: Iterable<Individual>, unions: Iterable<Union>): OneSidedLink[] {
  const byXref = new Map([...unions].map((u) => [u.sourceXref, u]));
  return [...individuals].flatMap((child) => (child.rawRef ? childNodes(child.rawRef, 'FAMC') : []).flatMap((famc) => {
    const union = famc.pointer ? byXref.get(famc.pointer) : undefined;
    const known = !union?.rawRef || union.spouseIds.includes(child.id) || union.childLinks.some((c) => c.childId === child.id)
      || childNodes(union.rawRef, 'CHIL').some((c) => c.pointer === child.sourceXref);
    return known ? [] : [{ child, union, famc }];
  }));
}

/** Makes each a child of the family. The CHIL line marks the link as known, so a child who is removed later stays removed. */
export function addLinks(links: OneSidedLink[]): void {
  for (const { child, union, famc } of links) {
    if (union.childLinks.some((c) => c.childId === child.id)) continue; // the same FAMC twice
    union.childLinks.push({ childId: child.id, ...famcDetails(famc) });
    union.rawRef!.children.push({ level: 1, tag: 'CHIL', pointer: child.sourceXref, children: [] });
  }
}

function crypto_uuid(): UUID {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  // ponytail: simple fallback for Node test env without WebCrypto
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function normalizeAst(ast: GedcomNode[]): NormalizeResult {
  const pt = new PointerTable();
  const report: NormalizeReport = { orphanPointers: [], warnings: [] };

  const indiNodes = findChildren(ast, 'INDI');
  const famNodes = findChildren(ast, 'FAM');
  const objeNodes = findChildren(ast, 'OBJE');
  const snoteNodes = findChildren(ast, 'SNOTE'); // v7 shared notes

  // First pass: allocate UUIDs for all records (including v7 SNOTE)
  for (const node of [...indiNodes, ...famNodes, ...objeNodes, ...snoteNodes]) {
    if (node.xref) {
      const id = crypto_uuid();
      pt.register(node.xref, id);
    }
  }

  const shared = sharedNotes(ast);

  // Resolve a pointer, reporting orphans
  const resolve = (xref: string | undefined): UUID | undefined => {
    if (!xref) return undefined;
    if (xref === '@VOID@') return undefined; // v7 explicitly-void pointer — not an orphan
    const id = pt.getUuid(xref);
    if (!id) {
      if (!report.orphanPointers.includes(xref)) {
        report.orphanPointers.push(xref);
      }
    }
    return id;
  };

  // Build MediaObjects from top-level OBJE records up front; inline OBJE
  // (no xref, FILE as a child — MyHeritage's form) are synthesized on demand.
  const media = new Map<UUID, MediaObject>();
  for (const node of objeNodes) {
    if (!node.xref) continue;
    const id = pt.getUuid(node.xref)!;
    media.set(id, {
      id, sourceXref: node.xref,
      form: childValue(node, 'FORM'),
      title: childValue(node, 'TITL'),
      file: childValue(node, 'FILE'),
      links: [], rawRef: node,
    });
  }

  // Resolve a record's child OBJE to a media id — pointer reference OR an
  // inline OBJE block (synthesize a MediaObject so the photo is linked).
  const objeId = (o: GedcomNode): UUID | undefined => {
    if (o.pointer) return resolve(o.pointer);
    const file = childValue(o, 'FILE') ?? o.value;
    if (!file) return undefined;
    const id = crypto_uuid();
    media.set(id, {
      id,
      form: childValue(o, 'FORM'),
      title: childValue(o, 'TITL'),
      file,
      links: [], rawRef: o,
    });
    return id;
  };

  // Build Individuals
  const individuals = new Map<UUID, Individual>();
  for (const node of indiNodes) {
    if (!node.xref) continue;
    const id = pt.getUuid(node.xref)!;
    const { names, sex, events, notes } = individualFacts(node, shared);
    const mediaIds = childNodes(node, 'OBJE')
      .map(objeId)
      .filter((id): id is UUID => id !== undefined);

    // Validate FAMS/FAMC pointers for orphan detection
    for (const tag of ['FAMS', 'FAMC']) {
      for (const c of childNodes(node, tag)) {
        resolve(c.pointer);
      }
    }

    // unions will be linked during FAM pass
    individuals.set(id, { id, sourceXref: node.xref, names, sex, events, unions: [], mediaIds, notes, rawRef: node });
  }

  // Build Unions from FAM records
  const unions = new Map<UUID, Union>();
  for (const node of famNodes) {
    if (!node.xref) continue;
    const id = pt.getUuid(node.xref)!;

    const spouseIds: UUID[] = [];
    for (const tag of ['HUSB', 'WIFE']) {
      // Every line: two partners of one sex, or of unknown sex, are two lines of the same tag.
      for (const c of childNodes(node, tag)) {
        const spouseId = resolve(c.pointer);
        if (spouseId && !spouseIds.includes(spouseId)) spouseIds.push(spouseId);
      }
    }

    const childLinks: ChildLink[] = childNodes(node, 'CHIL')
      .map((c) => {
        const childId = resolve(c.pointer);
        if (!childId) return null;
        return { childId, pedi: undefined, status: undefined, citations: [], notes: [] } as ChildLink;
      })
      .filter((c): c is ChildLink => c !== null);

    const events = unionEvents(node);

    const union: Union = { id, sourceXref: node.xref, spouseIds, events, childLinks, rawRef: node };
    unions.set(id, union);

    // Link spouses → this union
    for (const spouseId of spouseIds) {
      const indi = individuals.get(spouseId);
      if (indi && !indi.unions.some((u) => u.unionId === id)) {
        indi.unions.push({ unionId: id });
      }
    }

    // Update PEDI/STAT from FAMC in INDI records
    for (const childLink of childLinks) {
      const indi = individuals.get(childLink.childId);
      if (!indi) continue;
      const famcNode = indi.rawRef?.children.find(
        (c) => c.tag === 'FAMC' && c.pointer === node.xref,
      );
      if (famcNode) Object.assign(childLink, famcDetails(famcNode));
    }
  }
  addLinks(oneSidedLinks(individuals.values(), unions.values()));

  const headNode = ast.find((n) => n.tag === 'HEAD');
  const meta: TreeMeta = {
    gedcomVersion: headNode?.children.find((c) => c.tag === 'GEDC')?.children.find((c) => c.tag === 'VERS')?.value,
    charset: headNode?.children.find((c) => c.tag === 'CHAR')?.value,
    submitterName: undefined,
    source: headNode?.children.find((c) => c.tag === 'SOUR')?.value,
  };

  const model: TreeModel = {
    id: crypto_uuid(),
    meta,
    individuals,
    unions,
    media,
    documentAst: ast,
  };

  return { model, pointerTable: pt, report };
}
