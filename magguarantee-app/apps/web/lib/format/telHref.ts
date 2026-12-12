// A `tel:` link for a phone number as people type it («+48 600 100 200»,
// «600-100-200», «(22) 123 45 67»): only the digits stay, plus a leading «+».
// Nothing dialable left → `null` (the caller shows the text without a link).
// Used by the driver card of the carrier's «Flota» (docs/14 §27.10).

export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits === '') return null;
  return `tel:${trimmed.startsWith('+') ? '+' : ''}${digits}`;
}
