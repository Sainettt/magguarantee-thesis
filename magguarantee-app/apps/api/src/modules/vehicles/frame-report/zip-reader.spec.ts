// The bounded zip reader behind the Frame import (docs/34 decision 20): it
// reads what a well-formed .xlsx needs and refuses — with 422
// FRAME_IMPORT_NOT_XLSX — every archive that could make it allocate without
// limit or read outside the buffer.

import { UnprocessableEntityException } from '@nestjs/common';

import { buildZip } from './testing/xlsx-fixture';
import { ZipReader, type ZipLimits } from './zip-reader';

const LIMITS: ZipLimits = { maxEntries: 8, maxEntryBytes: 64 * 1024, maxTotalBytes: 96 * 1024 };

/** The 422 a refusal throws, with its `extensions`. */
function refusal(fn: () => unknown): { code: unknown; reason: string } {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    const body = (err as UnprocessableEntityException).getResponse() as {
      extensions: { code: unknown; reason: string };
    };
    return body.extensions;
  }
  throw new Error('expected a refusal');
}

describe('ZipReader', () => {
  it('reads deflated and stored parts, case-insensitively; a missing part is null', () => {
    const zip = ZipReader.open(
      buildZip([
        { name: 'xl/workbook.xml', data: '<workbook/>' },
        { name: 'xl/Stored.txt', data: 'plain', method: 'stored' },
      ]),
      LIMITS,
    );
    expect(zip.read('xl/workbook.xml')?.toString()).toBe('<workbook/>');
    expect(zip.read('XL/stored.TXT')?.toString()).toBe('plain');
    expect(zip.read('xl/nope.xml')).toBeNull();
  });

  it('zip bomb: a part that inflates past its declared size stops at that size', () => {
    // 4 MB of zeros deflate to ~4 KB; the entry claims 100 bytes.
    const bomb = buildZip([{ name: 'xl/sheet.xml', data: Buffer.alloc(4 * 1024 * 1024), declaredSize: 100 }]);
    expect(bomb.length).toBeLessThan(10 * 1024);
    const zip = ZipReader.open(bomb, { ...LIMITS, maxEntryBytes: 8 * 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024 });
    const { code, reason } = refusal(() => zip.read('xl/sheet.xml'));
    expect(code).toBe('FRAME_IMPORT_NOT_XLSX');
    expect(reason).toMatch(/does not inflate within its declared 100 bytes/);
  });

  it('zip bomb: a part declaring more than the per-part limit is refused before inflating', () => {
    const zip = ZipReader.open(
      buildZip([{ name: 'xl/sheet.xml', data: Buffer.alloc(LIMITS.maxEntryBytes + 1) }]),
      LIMITS,
    );
    expect(refusal(() => zip.read('xl/sheet.xml')).reason).toMatch(/over the limit/);
  });

  it('the total budget spans parts: two parts within the per-part limit but over the total', () => {
    const part = Buffer.alloc(60 * 1024, 0x61);
    const zip = ZipReader.open(
      buildZip([
        { name: 'a.xml', data: part },
        { name: 'b.xml', data: part },
      ]),
      LIMITS,
    );
    expect(zip.read('a.xml')?.length).toBe(part.length);
    expect(refusal(() => zip.read('b.xml')).reason).toMatch(/over the limit/);
  });

  it('a part that inflates to LESS than declared is refused too', () => {
    const zip = ZipReader.open(buildZip([{ name: 'a.xml', data: 'short', declaredSize: 50 }]), LIMITS);
    expect(refusal(() => zip.read('a.xml')).reason).toMatch(/size does not match/);
  });

  it('too many entries are refused before any part is read', () => {
    const entries = Array.from({ length: LIMITS.maxEntries + 1 }, (_, i) => ({ name: `p${i}.xml`, data: 'x' }));
    expect(refusal(() => ZipReader.open(buildZip(entries), LIMITS)).reason).toMatch(/more than 8/);
  });

  it('a zip64 entry-count marker is refused', () => {
    const zip = buildZip([{ name: 'a.xml', data: 'x' }], { declaredEntryCount: 0xffff });
    expect(refusal(() => ZipReader.open(zip, { ...LIMITS, maxEntries: 100_000 })).reason).toMatch(/zip64/);
  });

  it('encrypted parts and unknown compression methods are refused', () => {
    const encrypted = ZipReader.open(buildZip([{ name: 'a.xml', data: 'x', flags: 0x0001 }]), LIMITS);
    expect(refusal(() => encrypted.read('a.xml')).reason).toMatch(/encrypted/);
    const lzma = ZipReader.open(buildZip([{ name: 'a.xml', data: 'x', methodCode: 14 }]), LIMITS);
    expect(refusal(() => lzma.read('a.xml')).reason).toMatch(/compression method 14/);
  });

  it('a stored part whose sizes disagree is refused', () => {
    const zip = ZipReader.open(
      buildZip([{ name: 'a.xml', data: 'plain', method: 'stored', declaredSize: 4 }]),
      LIMITS,
    );
    expect(refusal(() => zip.read('a.xml')).reason).toMatch(/stored size/);
  });

  it('no end record / a truncated archive / garbage', () => {
    expect(refusal(() => ZipReader.open(Buffer.from('PK\u0003\u0004 not really'), LIMITS)).reason).toMatch(
      /end of central directory/,
    );
    const whole = buildZip([{ name: 'a.xml', data: 'x' }]);
    expect(refusal(() => ZipReader.open(whole.subarray(0, whole.length - 30), LIMITS)).code).toBe(
      'FRAME_IMPORT_NOT_XLSX',
    );
    expect(refusal(() => ZipReader.open(Buffer.alloc(0), LIMITS)).code).toBe('FRAME_IMPORT_NOT_XLSX');
  });

  it('a central directory pointing outside the archive is refused', () => {
    const zip = buildZip([{ name: 'a.xml', data: 'x' }]);
    const eocd = zip.length - 22;
    zip.writeUInt32LE(zip.length, eocd + 16); // directory offset past the end
    expect(refusal(() => ZipReader.open(zip, LIMITS)).reason).toMatch(/out of bounds/);
  });

  it('a local header offset outside the data is refused when the part is read', () => {
    const zip = buildZip([{ name: 'a.xml', data: 'x' }]);
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt32LE(0x00ffffff, central + 42);
    const reader = ZipReader.open(zip, LIMITS);
    expect(refusal(() => reader.read('a.xml')).reason).toMatch(/no local header/);
  });

  it('duplicate entry names are refused', () => {
    expect(
      refusal(() =>
        ZipReader.open(
          buildZip([
            { name: 'a.xml', data: 'x' },
            { name: 'A.XML', data: 'y' },
          ]),
          LIMITS,
        ),
      ).reason,
    ).toMatch(/duplicate/);
  });
});
