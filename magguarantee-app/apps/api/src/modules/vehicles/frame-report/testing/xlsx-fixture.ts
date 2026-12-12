import { deflateRawSync } from 'node:zlib';

// Test-only builders of SYNTHETIC Frame reports (docs/34 stage 4). The real
// sample export carries company data and is NOT committed; these reproduce its
// structure (parts, rels, shared strings, the row layout of §1) with fake
// device numbers, plates and names, plus raw zip entries for the hostile cases
// (zip bombs, encryption, zip64 markers, …).

// ── zip writer ───────────────────────────────────────────

/** One archive entry. Everything past `name` / `data` exists to build broken archives. */
export interface ZipFixtureEntry {
  name: string;
  data: Buffer | string;
  /** `deflate` (default) or `stored`. */
  method?: 'deflate' | 'stored';
  /** Override the compression method number written to the headers. */
  methodCode?: number;
  /** Override the uncompressed size written to the headers (a lying entry). */
  declaredSize?: number;
  /** General-purpose flags (bit 0 = encrypted). */
  flags?: number;
}

export interface ZipFixtureOptions {
  /** Override the entry count in the end record (e.g. 0xffff = a zip64 marker). */
  declaredEntryCount?: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A PKZIP archive in memory (no data descriptors, no zip64). */
export function buildZip(entries: readonly ZipFixtureEntry[], options: ZipFixtureOptions = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const stored = entry.method === 'stored';
    const body = stored ? raw : deflateRawSync(raw);
    const method = entry.methodCode ?? (stored ? 0 : 8);
    const size = entry.declaredSize ?? raw.length;
    const flags = (entry.flags ?? 0) | 0x0800;
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  const count = options.declaredEntryCount ?? entries.length;
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// ── xlsx parts ───────────────────────────────────────────

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL_WORKSHEET = `${NS_REL}/worksheet`;
const REL_SHARED = `${NS_REL}/sharedStrings`;
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The parts of a minimal workbook; any of them may be replaced by a test. */
export interface XlsxParts {
  sheetXml: string;
  sharedStrings?: readonly string[];
  workbookXml?: string;
  workbookRelsXml?: string;
  /** Extra entries (e.g. a second sheet). */
  extra?: readonly ZipFixtureEntry[];
  /** Drop these part names from the archive. */
  omit?: readonly string[];
}

export function workbookXml(sheets: ReadonlyArray<{ name: string; relId: string }>): string {
  const list = sheets
    .map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="${s.relId}"/>`)
    .join('');
  return `${XML_DECL}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>${list}</sheets></workbook>`;
}

export function workbookRelsXml(
  rels: ReadonlyArray<{ id: string; type: 'worksheet' | 'sharedStrings'; target: string }>,
): string {
  const list = rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${r.type === 'worksheet' ? REL_WORKSHEET : REL_SHARED}" Target="${r.target}"/>`,
    )
    .join('');
  return `${XML_DECL}<Relationships xmlns="${NS_PKG_REL}">${list}</Relationships>`;
}

export function sharedStringsXml(strings: readonly string[]): string {
  const items = strings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('');
  return `${XML_DECL}<sst xmlns="${NS_MAIN}" count="${strings.length}" uniqueCount="${strings.length}">${items}</sst>`;
}

/** An .xlsx with one sheet (like Frame: rels rId3 = sharedStrings, rId4 = the sheet). */
export function buildXlsx(parts: XlsxParts): Buffer {
  const omit = new Set(parts.omit ?? []);
  const entries: ZipFixtureEntry[] = [
    { name: '[Content_Types].xml', data: `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` },
    {
      name: 'xl/workbook.xml',
      data: parts.workbookXml ?? workbookXml([{ name: 'Raport', relId: 'rId4' }]),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data:
        parts.workbookRelsXml ??
        workbookRelsXml([
          { id: 'rId3', type: 'sharedStrings', target: 'sharedStrings.xml' },
          { id: 'rId4', type: 'worksheet', target: 'worksheets/sheet1.xml' },
        ]),
    },
    { name: 'xl/sharedStrings.xml', data: sharedStringsXml(parts.sharedStrings ?? []) },
    { name: 'xl/worksheets/sheet1.xml', data: parts.sheetXml },
    ...(parts.extra ?? []),
  ];
  return buildZip(entries.filter((e) => !omit.has(e.name)));
}

// ── Frame report ─────────────────────────────────────────

/** A km cell: number → numeric `<v>`, string → shared string (e.g. `---`), null → no cell. */
export type FixtureKm = number | string | null;

export interface FrameFixtureRow {
  number: string;
  km: FixtureKm;
}

export interface FrameFixtureSpec {
  rows: readonly FrameFixtureRow[];
  /** The «Za okres …» line; default — one day, 2026-11-05. `null` → no such line. */
  period?: string | null;
  /** Header texts (default `Nr rejestracyjny` / `wg GPS [km]`). */
  numberHeader?: string;
  kmHeader?: string;
  /** Write texts as `inlineStr` cells instead of shared strings. */
  inlineStrings?: boolean;
  /** Write numeric km as shared-string text (`'632.7'`). */
  kmAsText?: boolean;
  /** Leave out the closing «Suma» row. */
  omitSum?: boolean;
  /** Rows appended after «Suma» (must be ignored). */
  afterSum?: readonly FrameFixtureRow[];
}

/** Default report day of the fixtures — safely in the past. */
export const FIXTURE_DAY = '2026-11-05';
export const fixturePeriod = (from: string, to = from): string =>
  `Za okres ${from} 00:00:00 -  ${to} 23:59:00`;

/**
 * A Frame «Raport eksploatacji pojazdów» with the sample's layout: title lines
 * in A1–A5, group row 7, header row 8, column numbers 1…6 in row 9, data from
 * row 10, «Suma» last. Fake company / author.
 */
export function frameReportXlsx(spec: FrameFixtureSpec): Buffer {
  const shared: string[] = [];
  const sharedIndex = (text: string): number => {
    const at = shared.indexOf(text);
    if (at >= 0) return at;
    shared.push(text);
    return shared.length - 1;
  };
  const text = (ref: string, value: string): string =>
    spec.inlineStrings
      ? `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`
      : `<c r="${ref}" t="s"><v>${sharedIndex(value)}</v></c>`;
  const num = (ref: string, value: number | string): string => `<c r="${ref}"><v>${value}</v></c>`;
  const km = (ref: string, value: FixtureKm): string => {
    if (value === null) return '';
    if (typeof value === 'string') return text(ref, value);
    return spec.kmAsText ? text(ref, String(value)) : num(ref, value);
  };
  const row = (r: number, cells: string): string => `<row r="${r}" spans="1:6">${cells}</row>`;

  const out: string[] = [];
  const titles = [
    'Raport eksploatacji pojazdów',
    'Firma TESTOWA',
    'Wygenerowano przez Jan Testowy',
    'Data wygenerowania 2026-11-06 15:05:38',
  ];
  titles.forEach((t, i) => out.push(row(i + 1, text(`A${i + 1}`, t))));
  if (spec.period !== null) out.push(row(5, text('A5', spec.period ?? fixturePeriod(FIXTURE_DAY))));
  out.push(row(7, text('A7', 'Szczegóły pojazdu') + text('F7', 'Km')));
  const headers = ['Nr', 'Marka', 'Typ pojazdu', spec.numberHeader ?? 'Nr rejestracyjny', 'Liczba osi pojazdu', spec.kmHeader ?? 'wg GPS [km]'];
  out.push(row(8, headers.map((h, i) => text(`${'ABCDEF'[i]}8`, h)).join('')));
  out.push(row(9, [1, 2, 3, 4, 5, 6].map((n, i) => num(`${'ABCDEF'[i]}9`, n)).join('')));

  let r = 10;
  const dataRow = (d: FrameFixtureRow, i: number): string =>
    row(
      r,
      text(`A${r}`, String(i + 1)) +
        text(`B${r}`, 'TESTMARKA') +
        text(`C${r}`, 'Ciągnik siodłowy') +
        text(`D${r}`, d.number) +
        text(`E${r}`, '2') +
        km(`F${r}`, d.km),
    );
  spec.rows.forEach((d, i) => {
    out.push(dataRow(d, i));
    r += 1;
  });
  if (!spec.omitSum) {
    const total = spec.rows.reduce((s, d) => s + (typeof d.km === 'number' ? d.km : 0), 0);
    out.push(row(r, text(`A${r}`, 'Suma') + num(`F${r}`, total.toFixed(1))));
    r += 1;
  }
  (spec.afterSum ?? []).forEach((d, i) => {
    out.push(dataRow(d, i));
    r += 1;
  });

  const sheet = `${XML_DECL}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><dimension ref="A1:F${r}"/><sheetData>${out.join('')}</sheetData></worksheet>`;
  return buildXlsx({ sheetXml: sheet, sharedStrings: shared });
}
