// `aria-describedby` of a control from several optional ids — the error first
// (docs/14 §26.3: the `<FormMessage>` id leads), then a hint, a «Do
// uzupełnienia» badge, a form-wide warning. Blank / missing ids are skipped;
// nothing left → `undefined` (no empty attribute).

export function joinDescribedBy(...ids: (string | null | undefined | false)[]): string | undefined {
  const joined = ids.filter((id): id is string => typeof id === 'string' && id.trim() !== '').join(' ');
  return joined === '' ? undefined : joined;
}
