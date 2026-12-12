// An IBAN as people read it (docs/14 §27.12 «Konto EUR (IBAN, моно, группами
// по 4)», docs/42 stage 7): the stored value without spaces, upper-cased, in
// groups of four — «PL61 1090 1014 0000 0712 1981 2874». Display only; the
// stored value is never rewritten.
//
// A value that is not letters and digits (after the spaces are gone) is
// shown as it is, trimmed — a typo in the data must stay visible, not get
// reshaped into something that looks valid. Blank → `''` (the caller prints
// «—»).
//
// Pure, framework-free, unit-tested (`iban.test.ts`).

export function formatIban(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '') return '';
  const compact = trimmed.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9]+$/.test(compact)) return trimmed;
  return compact.toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');
}
