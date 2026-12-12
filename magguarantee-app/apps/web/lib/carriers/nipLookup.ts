// NIP lookup → carrier-form autofill (docs/14 § Field validation badge).
//
// A complete Polish NIP in the carrier form asks Biała Lista MF (and VIES as
// the fallback) for the company name, address and bank accounts. This module
// is the pure part: which NIP is worth a lookup, what the answer writes into
// «Firma» / «Adres firmy» / «Konto EUR», and how the field's source line
// reads afterwards. The hook `useCarrierNipLookup` owns timing (debounce,
// request sequence, the field lock) and calls `planNipAutofill` once per
// lookup.
//
// Rules (decided 2026-11-09):
//   - A new NIP replaces «Firma» and «Adres firmy» with the registry data,
//     even when someone typed them by hand before — the registry is the
//     truth for that NIP. Without registry data the values the PREVIOUS
//     lookup wrote are cleared (they belong to another company); hand-typed
//     ones stay.
//   - «Konto EUR» is money: the registry fills it only when it is empty (or
//     still holds the previous NIP's autofill). Two or more MF accounts → the
//     picker, never a guess.
//   - Biała Lista MF wins. VIES fills only when MF has no record (foreign
//     VAT-UE registry, MF down).

import type {
  ViesLookupResponse,
  WhiteListSearchResponse,
} from '@magguarantee/shared';

export const NIP_AUTOFILL_FIELDS = [
  'company',
  'companyAddress',
  'accountEur',
] as const;
export type NipAutofillField = (typeof NIP_AUTOFILL_FIELDS)[number];

export type NipLookupSource = 'whitelist' | 'vies';

/** Typing pause before a complete NIP is looked up without leaving the field. */
export const NIP_LOOKUP_DEBOUNCE_MS = 400;
/**
 * Longest the autofilled fields stay locked. The api waits up to 10 s per
 * upstream attempt (`http-fetch.ts`); the form gives up earlier and lets the
 * user type — a late answer is dropped by the request sequence.
 */
export const NIP_LOOKUP_TIMEOUT_MS = 6_000;

/** What the registry says about one field, and where that came from. */
export interface NipRegistryField {
  value: string;
  source: NipLookupSource;
  /** `dd.mm.rrrr` — the registry's own date of the answer. */
  asOf: string;
}
export type NipRegistry = Partial<Record<NipAutofillField, NipRegistryField>>;

export type NipAutofillValues = Record<NipAutofillField, string>;

/** Strip whitespace and hyphens — the same cleanup as the NIP input. */
export function normalizeNip(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/[\s-]/g, '') : '';
}

/**
 * The 10 digits to look up, or `null` when the value is not a complete
 * Polish NIP (still typing, a foreign tax id, empty). A `PL` prefix is
 * accepted — people paste the VAT-UE form.
 */
export function lookupNipOf(raw: unknown): string | null {
  const nip = normalizeNip(raw).replace(/^PL/i, '');
  return /^\d{10}$/.test(nip) ? nip : null;
}

/**
 * Key of the NIP value for "did it change since the last lookup": the 10
 * digits for a Polish NIP, the cleaned text otherwise.
 */
export function nipKeyOf(raw: unknown): string {
  return lookupNipOf(raw) ?? normalizeNip(raw);
}

export const LOOKUP_TIMED_OUT = Symbol('LOOKUP_TIMED_OUT');
export type LookupTimedOut = typeof LOOKUP_TIMED_OUT;

/** Resolve with `LOOKUP_TIMED_OUT` when `promise` takes longer than `ms`. */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | LookupTimedOut> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(LOOKUP_TIMED_OUT), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * `dd.mm.rrrr` from a registry timestamp. MF sends `dd-mm-yyyy HH:mm:ss`,
 * VIES an ISO date; anything else → `null` (caller falls back to today).
 */
export function formatRegistryDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const mf = /^(\d{2})-(\d{2})-(\d{4})/.exec(raw);
  if (mf) return `${mf[1]}.${mf[2]}.${mf[3]}`;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (iso) return `${iso[3]}.${iso[2]}.${iso[1]}`;
  return null;
}

/** Today as `dd.mm.rrrr` in the browser's zone. */
export function todayRegistryDate(now: Date = new Date()): string {
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${now.getFullYear()}`;
}

/** Single-line registry text; VIES `'---'` (country does not disclose) → null. */
function cleanText(raw: string | null | undefined): string | null {
  const v = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!v || /^-+$/.test(v)) return null;
  return v;
}

function cleanAccount(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s/g, '').replace(/^PL/i, '');
}

/** Same value for the field's purposes (whitespace / account formatting aside). */
export function sameFieldValue(
  field: NipAutofillField,
  a: string,
  b: string,
): boolean {
  if (field === 'accountEur') return cleanAccount(a) === cleanAccount(b);
  return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
}

export interface PlanNipAutofillInput {
  /** Biała Lista answer; `null` = unavailable / timed out. */
  whitelist: WhiteListSearchResponse | null;
  /** VIES answer; `null` = unavailable / timed out / not needed. */
  vies: ViesLookupResponse | null;
  /** The three fields as they are in the form right now. */
  current: NipAutofillValues;
  /** Registry data of the previous lookup (another NIP) — stale if untouched. */
  previous: NipRegistry;
  /**
   * `replace` — the NIP changed: the registry overwrites «Firma» / «Adres».
   * `restore` — a reopened draft: only empty fields are filled, nothing the
   * user already has is touched.
   */
  mode: 'replace' | 'restore';
  /** `dd.mm.rrrr` used when the registry sends no date. */
  today: string;
}

export interface NipAutofillPlan {
  /** Field → new value ('' clears). Only fields that change are listed. */
  writes: Partial<NipAutofillValues>;
  /** Registry data per field — drives the source line under the field. */
  registry: NipRegistry;
  /** ≥2 MF accounts and «Konto EUR» empty → the picker under the field. */
  accountChoices: string[];
}

export function planNipAutofill(input: PlanNipAutofillInput): NipAutofillPlan {
  const { whitelist, vies, current, previous, mode, today } = input;
  const wl = whitelist?.found ? whitelist : null;
  const viesOk = vies?.valid ? vies : null;
  const wlAsOf = formatRegistryDate(wl?.requestDateTime) ?? today;
  const viesAsOf = formatRegistryDate(viesOk?.requestDate) ?? today;

  const registry: NipRegistry = {};
  const writes: Partial<NipAutofillValues> = {};

  // Value of a field once the previous NIP's untouched autofill is dropped.
  const baseOf = (field: NipAutofillField): string => {
    const prev = previous[field];
    const cur = current[field] ?? '';
    return prev && sameFieldValue(field, cur, prev.value) ? '' : cur;
  };
  const setTarget = (field: NipAutofillField, target: string) => {
    if (target !== (current[field] ?? '')) writes[field] = target;
  };

  // ── «Firma» / «Adres firmy» — MF first, VIES only without an MF record ──
  const textFields = [
    ['company', wl?.name, viesOk?.name],
    ['companyAddress', wl?.address, viesOk?.address],
  ] as const;
  for (const [field, fromWl, fromVies] of textFields) {
    const wlValue = wl ? cleanText(fromWl) : null;
    const viesValue = !wl && viesOk ? cleanText(fromVies) : null;
    if (wlValue) {
      registry[field] = { value: wlValue, source: 'whitelist', asOf: wlAsOf };
    } else if (viesValue) {
      registry[field] = { value: viesValue, source: 'vies', asOf: viesAsOf };
    }
    const base = baseOf(field);
    const reg = registry[field];
    if (!reg) {
      setTarget(field, base);
    } else if (mode === 'replace') {
      setTarget(field, reg.value);
    } else {
      setTarget(field, base.trim() ? base : reg.value);
    }
  }

  // ── «Konto EUR» — fill an empty field only; ≥2 accounts → picker ──
  const accounts = wl
    ? wl.accountNumbers.map(cleanAccount).filter((a) => a.length > 0)
    : [];
  const accountBase = baseOf('accountEur');
  let accountChoices: string[] = [];
  let accountTarget = accountBase;
  const onList = accounts.find((a) => a === cleanAccount(accountBase));
  if (accountBase.trim() && onList) {
    registry.accountEur = { value: accountBase, source: 'whitelist', asOf: wlAsOf };
  } else if (!accountBase.trim() && accounts.length === 1 && accounts[0]) {
    accountTarget = accounts[0];
    registry.accountEur = { value: accounts[0], source: 'whitelist', asOf: wlAsOf };
  } else if (!accountBase.trim() && accounts.length >= 2) {
    accountChoices = accounts;
  }
  setTarget('accountEur', accountTarget);

  return { writes, registry, accountChoices };
}

/**
 * How the source line under an autofillable field reads:
 *   - `registry` — the value is what the registry answered,
 *   - `edited`   — the registry answered, but the value was changed by hand,
 *   - `null`     — no registry data for this field (or the field is empty).
 */
export function fieldProvenance(
  field: NipAutofillField,
  value: string | null | undefined,
  reg: NipRegistryField | undefined,
): 'registry' | 'edited' | null {
  const v = value ?? '';
  if (!reg || !v.trim()) return null;
  return sameFieldValue(field, v, reg.value) ? 'registry' : 'edited';
}
