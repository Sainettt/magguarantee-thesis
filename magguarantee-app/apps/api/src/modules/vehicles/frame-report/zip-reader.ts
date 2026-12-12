import { inflateRawSync } from 'node:zlib';

import { notXlsx } from './frame-report.errors';

// A minimal, bounded zip reader for the Frame report (docs/34 decision 20):
// enough of PKWARE APPNOTE to pull a few named parts out of an .xlsx, and
// nothing that can be made to allocate without limit.
//
//  - The central directory is the only index (local headers are used just to
//    find where the data starts — their sizes may be zero with a data
//    descriptor). Zip64, multi-volume, encrypted entries and compression
//    other than stored / deflate are refused.
//  - Entry count is capped before anything is read.
//  - A part is inflated ONLY when asked for; its declared size must fit the
//    per-part limit and the remaining total budget, and `inflateRawSync` runs
//    with `maxOutputLength` = that declared size, so a part that lies about
//    its size (a zip bomb) stops at the first byte past it. The output must
//    then equal the declared size exactly.
//  - Every offset is bounds-checked against the buffer.
// Any refusal is a 422 FRAME_IMPORT_NOT_XLSX with a technical `reason`.
// CRCs are not verified: a corrupt deflate stream fails to inflate, and the
// parts are XML that is parsed (and validated) next.

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SIZE = 22;
const CENTRAL_HEADER_SIZE = 46;
const LOCAL_HEADER_SIZE = 30;
const MAX_ARCHIVE_COMMENT = 0xffff;
const ZIP64_MARKER_16 = 0xffff;
const ZIP64_MARKER_32 = 0xffffffff;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8_NAME = 0x0800;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

/** How much a reader may hold and unpack. */
export interface ZipLimits {
  /** Entries in the central directory. */
  maxEntries: number;
  /** Unpacked bytes of one part. */
  maxEntryBytes: number;
  /** Unpacked bytes of all parts read through one reader. */
  maxTotalBytes: number;
}

interface CentralEntry {
  flags: number;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

/** Read-only view of a zip held in memory. Part names are matched case-insensitively. */
export class ZipReader {
  private unpacked = 0;

  private constructor(
    private readonly buf: Buffer,
    /** Start of the central directory — no entry data may reach past it. */
    private readonly dataEnd: number,
    private readonly entries: ReadonlyMap<string, CentralEntry>,
    private readonly limits: ZipLimits,
  ) {}

  /** Parses the central directory. Throws 422 FRAME_IMPORT_NOT_XLSX on anything unusual. */
  static open(buf: Buffer, limits: ZipLimits): ZipReader {
    const eocd = findEndOfCentralDirectory(buf);
    if (eocd < 0) throw notXlsx('zip: end of central directory not found');
    const disk = buf.readUInt16LE(eocd + 4);
    const directoryDisk = buf.readUInt16LE(eocd + 6);
    const entriesOnDisk = buf.readUInt16LE(eocd + 8);
    const total = buf.readUInt16LE(eocd + 10);
    const directorySize = buf.readUInt32LE(eocd + 12);
    const directoryOffset = buf.readUInt32LE(eocd + 16);
    if (disk !== 0 || directoryDisk !== 0 || entriesOnDisk !== total) {
      throw notXlsx('zip: multi-volume archives are not supported');
    }
    if (
      total === ZIP64_MARKER_16 ||
      directorySize === ZIP64_MARKER_32 ||
      directoryOffset === ZIP64_MARKER_32
    ) {
      throw notXlsx('zip: zip64 is not supported');
    }
    if (total > limits.maxEntries) {
      throw notXlsx(`zip: ${total} entries, more than ${limits.maxEntries}`);
    }
    if (directoryOffset + directorySize > eocd) {
      throw notXlsx('zip: central directory out of bounds');
    }
    const entries = readCentralDirectory(buf, directoryOffset, directoryOffset + directorySize, total);
    return new ZipReader(buf, directoryOffset, entries, limits);
  }

  /** The unpacked bytes of `name`, or `null` when the archive has no such part. */
  read(name: string): Buffer | null {
    const entry = this.entries.get(name.toLowerCase());
    if (!entry) return null;
    if ((entry.flags & FLAG_ENCRYPTED) !== 0) throw notXlsx(`zip: ${name} is encrypted`);
    if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATE) {
      throw notXlsx(`zip: ${name} uses unsupported compression method ${entry.method}`);
    }
    const budget = Math.min(this.limits.maxEntryBytes, this.limits.maxTotalBytes - this.unpacked);
    if (entry.size > budget) {
      throw notXlsx(`zip: ${name} declares ${entry.size} unpacked bytes, over the limit`);
    }
    const data = this.compressedData(entry, name);
    const out = entry.method === METHOD_STORED ? data : inflateBounded(data, entry.size, name);
    if (out.length !== entry.size) throw notXlsx(`zip: ${name} unpacked size does not match`);
    this.unpacked += out.length;
    return out;
  }

  private compressedData(entry: CentralEntry, name: string): Buffer {
    const at = entry.localOffset;
    if (at + LOCAL_HEADER_SIZE > this.dataEnd || this.buf.readUInt32LE(at) !== LOCAL_SIGNATURE) {
      throw notXlsx(`zip: ${name} has no local header`);
    }
    const start = at + LOCAL_HEADER_SIZE + this.buf.readUInt16LE(at + 26) + this.buf.readUInt16LE(at + 28);
    const end = start + entry.compressedSize;
    if (end > this.dataEnd) throw notXlsx(`zip: ${name} data out of bounds`);
    if (entry.method === METHOD_STORED && entry.compressedSize !== entry.size) {
      throw notXlsx(`zip: ${name} stored size does not match`);
    }
    return this.buf.subarray(start, end);
  }
}

/** Offset of the end-of-central-directory record, scanning back over a possible comment; -1 if none. */
function findEndOfCentralDirectory(buf: Buffer): number {
  if (buf.length < EOCD_SIZE) return -1;
  const floor = Math.max(0, buf.length - EOCD_SIZE - MAX_ARCHIVE_COMMENT);
  for (let at = buf.length - EOCD_SIZE; at >= floor; at -= 1) {
    if (
      buf.readUInt32LE(at) === EOCD_SIGNATURE &&
      at + EOCD_SIZE + buf.readUInt16LE(at + 20) <= buf.length
    ) {
      return at;
    }
  }
  return -1;
}

function readCentralDirectory(
  buf: Buffer,
  start: number,
  end: number,
  total: number,
): Map<string, CentralEntry> {
  const entries = new Map<string, CentralEntry>();
  let at = start;
  for (let k = 0; k < total; k += 1) {
    if (at + CENTRAL_HEADER_SIZE > end || buf.readUInt32LE(at) !== CENTRAL_SIGNATURE) {
      throw notXlsx('zip: corrupt central directory');
    }
    const flags = buf.readUInt16LE(at + 8);
    const nameEnd = at + CENTRAL_HEADER_SIZE + buf.readUInt16LE(at + 28);
    const next = nameEnd + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (next > end) throw notXlsx('zip: corrupt central directory');
    const name = buf
      .toString((flags & FLAG_UTF8_NAME) !== 0 ? 'utf8' : 'latin1', at + CENTRAL_HEADER_SIZE, nameEnd)
      .toLowerCase();
    if (entries.has(name)) throw notXlsx(`zip: duplicate entry ${name}`);
    entries.set(name, {
      flags,
      method: buf.readUInt16LE(at + 10),
      compressedSize: buf.readUInt32LE(at + 20),
      size: buf.readUInt32LE(at + 24),
      localOffset: buf.readUInt32LE(at + 42),
    });
    at = next;
  }
  return entries;
}

/** Raw-deflate `data`, refusing to produce more than `declared` bytes. */
function inflateBounded(data: Buffer, declared: number, name: string): Buffer {
  try {
    // `maxOutputLength` must be ≥ 1; a declared-empty part that inflates to
    // one byte is caught by the size check after.
    return inflateRawSync(data, { maxOutputLength: Math.max(1, declared) });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw notXlsx(`zip: ${name} does not inflate within its declared ${declared} bytes (${why})`);
  }
}
