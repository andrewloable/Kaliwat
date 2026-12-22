import { GedcomNode, Individual, PersonName } from '../model/types';
import { individualFacts, parseName, recordNotes } from '../../gedcom/normalize/normalizer';

// The export writes a person from their record (rawRef), so what the editor changes has to be written there too.

const line = (tag: string, value: string): GedcomNode => ({ level: 1, tag, value, xref: undefined, pointer: undefined, children: [] });

/**
 * Write a given name and surname into the first NAME line (added when there is none) and return that name as
 * an import would read it. What follows the surname stays, such as "Jr", but not a word that is already in the
 * name: some files put the given name there ("/Cruz/ Rosa"). The lines under it stay too.
 */
export function setName(record: GedcomNode, given: string, surname: string): PersonName {
  let own = record.children.find((c) => c.tag === 'NAME');
  if (!own) record.children.unshift(own = line('NAME', ''));
  const used = new Set(`${parseName(own).given ?? ''} ${given} ${surname}`.split(/\s+/));
  const rest = (own.value ?? '').split('/').slice(2).join('/').replace(/\S+/g, (w) => (used.has(w) ? '' : w));
  own.value = `${given} /${surname}/${rest.replace(/\s+/g, ' ')}`.trim();
  for (const [tag, value] of [['GIVN', given], ['SURN', surname]]) {
    const part = own.children.find((c) => c.tag === tag);
    if (part) part.value = value;
  }
  return parseName(own);
}

/**
 * The person's names as an import would read them. The app shows the first one, so NAME lines with text are put
 * before blank ones; a blank one that holds nothing else is dropped when there is a real name.
 */
export function namesWithTextFirst(record: GedcomNode): PersonName[] {
  const names = record.children.filter((c) => c.tag === 'NAME');
  const named = names.filter((c) => /[^\s/]/.test(c.value ?? ''));
  if (named.length) {
    const blank = names.filter((c) => !named.includes(c) && c.children.some((d) => d.value));
    record.children = [...named, ...blank, ...record.children.filter((c) => c.tag !== 'NAME')];
  }
  return individualFacts(record).names;
}

/** Set the SEX line; an unknown sex adds none. */
export function setSex(record: GedcomNode, sex: string): void {
  const own = record.children.find((c) => c.tag === 'SEX');
  if (own) own.value = sex;
  else if (sex === 'M' || sex === 'F') record.children.push(line('SEX', sex));
}

/**
 * Change the person's first note from `shown` (its text in the editor) to `text`; empty text removes it.
 * The lines under the note and the other notes stay. A shared note's own record is never changed: the
 * person gets a note of their own instead. A line that showed no text (the file lacks the shared note) stays too.
 */
export function setFirstNote(record: GedcomNode, shown: string, text: string): void {
  if (text === shown) return;
  const at = record.children.findIndex((c) => c.tag === 'NOTE');
  if (at < 0 || !shown) {
    if (text) record.children.splice(at < 0 ? record.children.length : at, 0, line('NOTE', text));
  } else if (text) {
    Object.assign(record.children[at], { value: text, pointer: undefined });
  } else {
    record.children.splice(at, 1);
  }
}

/**
 * Bring a stored person's record in step with edits made when the editor changed only the model: a sex the
 * record has no line for, and a typed or changed note. The editor's box was empty then for a 5.5.1 shared
 * note, so what was typed there is a note of its own (`shownThen` has the shared texts it did show).
 * The person's notes are then read from the record again, so the app shows what the export writes.
 */
export function catchUpRecord(person: Individual, shared: Map<string, string>, shownThen: Map<string, string>): void {
  const record = person.rawRef;
  if (!record) return;
  if (person.sex && !record.children.some((c) => c.tag === 'SEX')) setSex(record, person.sex);
  // That save left one note at most; a note that is in the record needs nothing.
  const [typed, ...more] = person.notes;
  if (typed && !more.length && !recordNotes(record, shared).includes(typed)) {
    setFirstNote(record, recordNotes(record, shownThen)[0] ?? '', typed);
  }
  person.notes = recordNotes(record, shared);
}
