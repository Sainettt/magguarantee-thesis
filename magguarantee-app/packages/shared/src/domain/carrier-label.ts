// The carrier's display label in pickers and its sort order (docs/41 §4.3,
// docs/14 §26.7) — the ONE rule for `GET /lookups/carriers` (api order) and the
// «Przewoźnik» `<SearchSelect>` option (web label), so the list the api sends
// and the label the web draws never disagree.
//
//   label = firma (`company`) → else nazwa (`name`) → else `login`
//           (a blank / whitespace-only text counts as missing);
//   order = label by Polish collation (case and accents of the same letter
//           ignored, «Ł» after «L», «Ś» after «S»), then `login`.
//
// Pure TypeScript: no Prisma, no Nest, no React.

/** The minimal carrier shape a label needs (`LookupCarrierDto`, `CarrierDto`, …). */
export interface CarrierLabelSource {
  login: string;
  name: string | null;
  company: string | null;
}

/** A trimmed text, or `null` when it is missing / blank. */
function nonBlank(text: string | null | undefined): string | null {
  const trimmed = text?.trim();
  return trimmed ? trimmed : null;
}

/**
 * The display label: `company`, else `name`, else `login`.
 *
 * `{ company: 'TRANS-POL Sp. z o.o.', name: 'Jan Kowalski', login: 'transpol' }`
 * → `'TRANS-POL Sp. z o.o.'`; no company → `'Jan Kowalski'`; neither →
 * `'transpol'`.
 */
export function carrierDisplayLabel(carrier: CarrierLabelSource): string {
  return nonBlank(carrier.company) ?? nonBlank(carrier.name) ?? carrier.login;
}

/**
 * Polish collation at base strength: «a» = «A», «ł» ≠ «l» (a letter of its
 * own, sorted after «l»). Built once — a collator per comparison is slow.
 */
const POLISH_COLLATOR = new Intl.Collator('pl', { sensitivity: 'base' });

/**
 * `Array.prototype.sort` comparator of the carriers picker: by
 * {@link carrierDisplayLabel} with Polish collation, ties broken by `login`
 * (unique, compared code-unit-wise so the order is total and stable).
 */
export function compareCarriersByLabel(a: CarrierLabelSource, b: CarrierLabelSource): number {
  const byLabel = POLISH_COLLATOR.compare(carrierDisplayLabel(a), carrierDisplayLabel(b));
  if (byLabel !== 0) return byLabel;
  if (a.login < b.login) return -1;
  return a.login > b.login ? 1 : 0;
}
