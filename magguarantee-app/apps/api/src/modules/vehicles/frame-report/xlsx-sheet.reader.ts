import { XMLParser } from 'fast-xml-parser';

import {
  XLSX_MAX_COLUMNS,
  XLSX_MAX_PART_BYTES,
  XLSX_MAX_TOTAL_BYTES,
  XLSX_MAX_ZIP_ENTRIES,
} from './frame-report.constants';
import { notXlsx } from './frame-report.errors';
import { ZipReader } from './zip-reader';

// The FIRST worksheet of an .xlsx as rows of trimmed cell texts (docs/34
// decision 20). Reads exactly four parts: `xl/workbook.xml`, its rels, the
// shared strings (when the workbook has them) and the first sheet — no
// styles, themes, drawings or macros.
//
// XML safety: `fast-xml-parser` with entity processing OFF and any
// `<!DOCTYPE` / `<!ENTITY` refused before parsing (no DTD is legal in OOXML),
// so there is no entity expansion at all. The five predefined XML entities
// and numeric character references in the texts we read are decoded here, in
// one non-recursive pass. Values stay strings (`parseTagValue: false`) — the
// caller decides what is a number.

/** One sheet row: 1-based `rowNumber` (the `r` attribute) and cell texts by 0-based column. */
export interface SheetRow {
  rowNumber: number;
  /** Trimmed texts, `''` for an empty / missing cell; at most XLSX_MAX_COLUMNS. */
  cells: readonly string[];
}

const WORKBOOK_PART = 'xl/workbook.xml';
const WORKBOOK_RELS_PART = 'xl/_rels/workbook.xml.rels';
const WORKBOOK_DIR = 'xl/';
const SHARED_STRINGS_REL_SUFFIX = '/sharedStrings';
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const DTD_PATTERN = /<!(?:DOCTYPE|ENTITY)/i;

/** Tags that may repeat — always parsed as arrays (attributes never). */
const ARRAY_TAGS: ReadonlySet<string> = new Set(['sheet', 'Relationship', 'si', 'r', 'row', 'c']);

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: false,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  isArray: (tagName: string, _path: unknown, _leaf: boolean, isAttribute: boolean) =>
    !isAttribute && ARRAY_TAGS.has(tagName),
});

/** Reads the first worksheet. Throws 422 FRAME_IMPORT_NOT_XLSX when the file is not a usable .xlsx. */
export function readFirstSheet(file: Buffer): SheetRow[] {
  if (file.length < 4 || file.readUInt32LE(0) !== ZIP_LOCAL_SIGNATURE) {
    throw notXlsx('not a zip archive');
  }
  const zip = ZipReader.open(file, {
    maxEntries: XLSX_MAX_ZIP_ENTRIES,
    maxEntryBytes: XLSX_MAX_PART_BYTES,
    maxTotalBytes: XLSX_MAX_TOTAL_BYTES,
  });
  const workbook = parsePart(zip, WORKBOOK_PART);
  const rels = relationships(parsePart(zip, WORKBOOK_RELS_PART));
  const sheetPath = firstSheetPath(workbook, rels.byId);
  const shared = rels.sharedStrings === null ? [] : sharedStrings(parsePart(zip, rels.sharedStrings));
  return sheetRows(parsePart(zip, sheetPath), shared);
}

// ── parts ────────────────────────────────────────────────

function parsePart(zip: ZipReader, part: string): Record<string, unknown> {
  const bytes = zip.read(part);
  if (bytes === null) throw notXlsx(`${part} is missing`);
  let text = bytes.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (DTD_PATTERN.test(text)) throw notXlsx(`${part}: DTD / entity declarations are not allowed`);
  let doc: unknown;
  try {
    doc = xml.parse(text, true);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw notXlsx(`${part}: malformed XML (${why})`);
  }
  if (!isRecord(doc)) throw notXlsx(`${part}: empty XML`);
  return doc;
}

function relationships(doc: Record<string, unknown>): {
  byId: Map<string, string>;
  sharedStrings: string | null;
} {
  const byId = new Map<string, string>();
  let shared: string | null = null;
  for (const rel of list(child(doc.Relationships, 'Relationship'))) {
    const id = attr(rel, 'Id');
    const target = attr(rel, 'Target');
    if (!id || !target || attr(rel, 'TargetMode') === 'External') continue;
    const path = resolvePartPath(target);
    byId.set(id, path);
    if (attr(rel, 'Type')?.endsWith(SHARED_STRINGS_REL_SUFFIX)) shared = path;
  }
  return { byId, sharedStrings: shared };
}

function firstSheetPath(workbook: Record<string, unknown>, byId: ReadonlyMap<string, string>): string {
  const first = list(child(child(workbook.workbook, 'sheets'), 'sheet'))[0];
  // `r:id` — the namespace prefix is removed by the parser.
  const relId = attr(first, 'id');
  const path = relId === undefined ? undefined : byId.get(relId);
  if (path === undefined) throw notXlsx('workbook: no first worksheet');
  return path;
}

function sharedStrings(doc: Record<string, unknown>): string[] {
  return list(child(doc.sst, 'si')).map((si) => richText(si));
}

function sheetRows(doc: Record<string, unknown>, shared: readonly string[]): SheetRow[] {
  const out: SheetRow[] = [];
  let previousRow = 0;
  for (const row of list(child(child(doc.worksheet, 'sheetData'), 'row'))) {
    const rowNumber = positiveInt(attr(row, 'r')) ?? previousRow + 1;
    previousRow = rowNumber;
    const cells: string[] = [];
    let previousColumn = -1;
    for (const cell of list(child(row, 'c'))) {
      const column = columnIndex(attr(cell, 'r')) ?? previousColumn + 1;
      previousColumn = column;
      if (column < XLSX_MAX_COLUMNS) cells[column] = cellText(cell, shared);
    }
    out.push({ rowNumber, cells: Array.from(cells, (c) => c ?? '') });
  }
  return out;
}

/** Text of a `<c>`: shared string, inline string, or the raw `<v>` (numbers, formulas' results). */
function cellText(cell: unknown, shared: readonly string[]): string {
  const type = attr(cell, 't');
  if (type === 'inlineStr') return richText(child(cell, 'is')).trim();
  const value = textOf(child(cell, 'v')).trim();
  if (type !== 's') return value;
  const index = Number(value);
  return Number.isInteger(index) && index >= 0 ? (shared[index] ?? '').trim() : '';
}

// ── XML helpers ──────────────────────────────────────────

/** `<si>` / `<is>`: a plain `<t>` plus the `<t>` of every rich-text run `<r>` (phonetic runs ignored). */
function richText(node: unknown): string {
  if (!isRecord(node)) return textOf(node);
  return textOf(node.t) + list(node.r).map((run) => textOf(child(run, 't'))).join('');
}

function textOf(node: unknown): string {
  if (typeof node === 'string') return decodeXmlEntities(node);
  if (typeof node === 'number' || typeof node === 'boolean') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isRecord(node)) return textOf(node['#text']);
  return '';
}

function attr(node: unknown, name: string): string | undefined {
  const value = child(node, `@_${name}`);
  return typeof value === 'string' ? decodeXmlEntities(value) : undefined;
}

function child(node: unknown, key: string): unknown {
  return isRecord(node) ? node[key] : undefined;
}

function list(node: unknown): unknown[] {
  if (Array.isArray(node)) return node;
  return node === undefined ? [] : [node];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};
const ENTITY_PATTERN = /&(?:(lt|gt|amp|quot|apos)|#(\d{1,7})|#x([0-9a-fA-F]{1,6}));/g;

/** One pass over the predefined entities and character references — nothing is re-expanded. */
export function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY_PATTERN, (match: string, named?: string, dec?: string, hex?: string) => {
    if (named !== undefined) return NAMED_ENTITIES[named] ?? match;
    const codePoint = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex ?? '', 16);
    const valid =
      codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff);
    return valid ? String.fromCodePoint(codePoint) : match;
  });
}

/** OPC target → zip part name: absolute (`/xl/…`) or relative to `xl/`, `.` / `..` folded. */
function resolvePartPath(target: string): string {
  const raw = target.startsWith('/') ? target.slice(1) : `${WORKBOOK_DIR}${target}`;
  const segments: string[] = [];
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(segment);
  }
  return segments.join('/');
}

/** `F10` → 5 (A = 0); `undefined` for a missing / malformed reference. */
function columnIndex(ref: string | undefined): number | undefined {
  const letters = ref === undefined ? null : /^([A-Za-z]{1,3})\d+$/.exec(ref)?.[1];
  if (!letters) return undefined;
  let index = 0;
  for (const ch of letters.toUpperCase()) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function positiveInt(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,7}$/.test(value)) return undefined;
  const n = Number(value);
  return n > 0 ? n : undefined;
}
