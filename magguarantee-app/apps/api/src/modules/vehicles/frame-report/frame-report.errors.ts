import { UnprocessableEntityException } from '@nestjs/common';

import {
  FRAME_IMPORT_MULTI_DAY,
  FRAME_IMPORT_MULTI_DAY_MESSAGE,
  FRAME_IMPORT_NO_DATA,
  FRAME_IMPORT_NO_DATA_MESSAGE,
  FRAME_IMPORT_NOT_FRAME,
  FRAME_IMPORT_NOT_FRAME_MESSAGE,
  FRAME_IMPORT_NOT_PAST,
  FRAME_IMPORT_NOT_PAST_MESSAGE,
  FRAME_IMPORT_NOT_XLSX,
  FRAME_IMPORT_NOT_XLSX_MESSAGE,
} from '@magguarantee/shared';

// The 422 problems of the Frame import (docs/13 «Vehicle daily-km», docs/14
// §23.6). The web matches `extensions.code`; `detail` is the Polish fallback.
// `extensions.reason` (technical, English) says what exactly the reader
// refused — for support, never shown as the headline.

/** Not a readable .xlsx: not a zip, no workbook / sheet, a refused or broken part. */
export function notXlsx(reason: string): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: FRAME_IMPORT_NOT_XLSX_MESSAGE,
    extensions: { code: FRAME_IMPORT_NOT_XLSX, reason },
  });
}

/** An .xlsx without the Frame header row / «Za okres» line (or absurdly many rows). */
export function notFrame(reason: string): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: FRAME_IMPORT_NOT_FRAME_MESSAGE,
    extensions: { code: FRAME_IMPORT_NOT_FRAME, reason },
  });
}

/** «Za okres» spans several days — `from` / `to` are the two `YYYY-MM-DD` dates. */
export function multiDay(from: string, to: string): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: FRAME_IMPORT_MULTI_DAY_MESSAGE,
    extensions: { code: FRAME_IMPORT_MULTI_DAY, from, to },
  });
}

/** The report day is today or later (Europe/Warsaw). */
export function notPast(date: string): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: FRAME_IMPORT_NOT_PAST_MESSAGE,
    extensions: { code: FRAME_IMPORT_NOT_PAST, date },
  });
}

/** No data row with a km value. */
export function noData(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: FRAME_IMPORT_NO_DATA_MESSAGE,
    extensions: { code: FRAME_IMPORT_NO_DATA },
  });
}
