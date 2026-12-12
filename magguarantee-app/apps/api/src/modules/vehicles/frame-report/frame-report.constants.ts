// Safety limits of the Frame report reader (docs/34 decision 20). An .xlsx is
// a zip of XML parts; the upload itself is capped at FRAME_IMPORT_MAX_BYTES
// (2 MB, multer → 413), but 2 MB of deflate can unpack to gigabytes, so every
// part we inflate is bounded too. A real one-day report: 11 zip entries, the
// 196-row sheet unpacks to 44 KB, all four parts we read to ~55 KB.

/** Entries allowed in the zip central directory (a Frame report has 11). */
export const XLSX_MAX_ZIP_ENTRIES = 256;

/**
 * Unpacked size cap of ONE part (workbook, its rels, sharedStrings, the first
 * sheet). Inflation stops at the part's declared size and never above this.
 */
export const XLSX_MAX_PART_BYTES = 8 * 1024 * 1024;

/** Unpacked size cap of all parts read from one file together. */
export const XLSX_MAX_TOTAL_BYTES = 16 * 1024 * 1024;

/** Columns read per row — A…BL; cells further right are ignored (Frame uses A…F). */
export const XLSX_MAX_COLUMNS = 64;

/** Rows searched for the header row and the «Za okres» line (the header is row 8). */
export const FRAME_HEADER_SCAN_ROWS = 50;

/** Data rows accepted in one report (~200 trucks today); more → 422 not-a-Frame-report. */
export const FRAME_REPORT_MAX_ROWS = 2_000;
