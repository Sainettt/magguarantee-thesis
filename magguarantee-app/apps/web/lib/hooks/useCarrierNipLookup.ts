'use client';

// Timing side of the carrier form's NIP lookup (docs/14 § Field validation
// badge). The pure rules — what an answer writes, the source line — live in
// `lib/carriers/nipLookup.ts`.
//
// Why a hook of its own (2026-11-09): the lookup used to fire on NIP blur
// only, write into empty fields only and had no request order, so
//   - people typed into «Firma» / «Adres» while it ran and the answer landed
//     half in one field and not in another,
//   - NIP A → NIP B could end with A's company (A answered after B started),
//   - nobody could tell whether a value came from MF, VIES or a colleague.
// Now:
//   - a complete Polish NIP is looked up as soon as it is typed or pasted
//     (short debounce) or when the field is left — and only when it changed
//     since the last lookup;
//   - while the lookup runs the three autofilled fields are locked (`loading`)
//     for at most `NIP_LOOKUP_TIMEOUT_MS`;
//   - every lookup gets a sequence number; an answer of an older one (or of a
//     closed / cleared dialog) is dropped;
//   - the answer is written once, by `planNipAutofill`, and `registry` keeps
//     where each value came from.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import type {
  ViesLookupResponse,
  WhiteListSearchResponse,
} from '@magguarantee/shared';

import {
  checkVies,
  checkWhitelistSearch,
  INTEGRATION_UNAVAILABLE,
  type IntegrationUnavailable,
} from '@/lib/api/integrations';
import type { CarrierFormValues } from '@/lib/carriers/carrierForm';
import {
  LOOKUP_TIMED_OUT,
  lookupNipOf,
  NIP_AUTOFILL_FIELDS,
  NIP_LOOKUP_DEBOUNCE_MS,
  NIP_LOOKUP_TIMEOUT_MS,
  nipKeyOf,
  planNipAutofill,
  todayRegistryDate,
  withTimeout,
  type LookupTimedOut,
  type NipAutofillField,
  type NipAutofillPlan,
  type NipAutofillValues,
  type NipRegistry,
} from '@/lib/carriers/nipLookup';

export type WhitelistLookupState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'found'; name: string | null; statusVat: string | null }
  | { kind: 'notFound' }
  | { kind: 'unavailable' };

export type ViesLookupState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'valid' }
  | { kind: 'invalid' }
  | { kind: 'unavailable' };

type Answer<T> = T | IntegrationUnavailable | LookupTimedOut;

function answerOf<T>(res: Answer<T>): T | null {
  return res === INTEGRATION_UNAVAILABLE || res === LOOKUP_TIMED_OUT ? null : res;
}

function viesStateOf(res: ViesLookupResponse | null): ViesLookupState {
  if (!res) return { kind: 'unavailable' };
  return res.valid ? { kind: 'valid' } : { kind: 'invalid' };
}

interface Options {
  form: UseFormReturn<CarrierFormValues>;
  /** Called with the fields the lookup just wrote (e.g. to reset a badge). */
  onFieldsWritten?: (fields: NipAutofillField[]) => void;
}

export function useCarrierNipLookup({ form, onFieldsWritten }: Options) {
  /** Lookup in flight → «Firma» / «Adres» / «Konto EUR» are locked. */
  const [loading, setLoading] = useState(false);
  const [whitelist, setWhitelist] = useState<WhitelistLookupState>({ kind: 'idle' });
  const [vies, setVies] = useState<ViesLookupState>({ kind: 'idle' });
  const [registry, setRegistryState] = useState<NipRegistry>({});
  const [accountChoices, setAccountChoices] = useState<string[]>([]);

  const seqRef = useRef(0);
  /** NIP key of the last lookup (or of the last non-lookup value); null = none. */
  const lastNipRef = useRef<string | null>(null);
  const registryRef = useRef<NipRegistry>({});
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadingRef = useRef(false);
  const onWrittenRef = useRef(onFieldsWritten);
  onWrittenRef.current = onFieldsWritten;

  const setRegistry = useCallback((next: NipRegistry) => {
    registryRef.current = next;
    setRegistryState(next);
  }, []);

  const setLocked = useCallback((on: boolean) => {
    loadingRef.current = on;
    setLoading(on);
  }, []);

  const clearDebounce = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  useEffect(() => clearDebounce, [clearDebounce]);

  const readCurrent = useCallback((): NipAutofillValues => {
    const out = {} as NipAutofillValues;
    for (const f of NIP_AUTOFILL_FIELDS) out[f] = String(form.getValues(f) ?? '');
    return out;
  }, [form]);

  const applyPlan = useCallback(
    (plan: NipAutofillPlan) => {
      const written = Object.keys(plan.writes) as NipAutofillField[];
      for (const field of written) {
        const value = plan.writes[field] ?? '';
        form.setValue(field, value, {
          shouldDirty: true,
          // A cleared required field must not shout «Uzupełnij pole» before
          // the user even got to it.
          shouldValidate: value !== '',
        });
      }
      setRegistry(plan.registry);
      setAccountChoices(plan.accountChoices);
      if (written.length > 0) onWrittenRef.current?.(written);
    },
    [form, setRegistry],
  );

  /**
   * Forget everything (dialog open / close, «Wyczyść»). `knownNip` is the NIP
   * the form starts with and that must not trigger a lookup by itself (edit
   * mode: the stored NIP). Any lookup still in flight is dropped.
   */
  const reset = useCallback(
    (knownNip: string | null = null) => {
      seqRef.current += 1;
      clearDebounce();
      setLocked(false);
      setWhitelist({ kind: 'idle' });
      setVies({ kind: 'idle' });
      setRegistry({});
      setAccountChoices([]);
      lastNipRef.current = knownNip === null ? null : nipKeyOf(knownNip);
    },
    [clearDebounce, setLocked, setRegistry],
  );

  const lookup = useCallback(
    async (nip: string, mode: 'replace' | 'restore') => {
      const seq = ++seqRef.current;
      clearDebounce();
      lastNipRef.current = nip;
      setLocked(true);
      setAccountChoices([]);
      setWhitelist({ kind: 'loading' });
      setVies({ kind: 'loading' });
      const isCurrent = () => seq === seqRef.current;

      const viesP = withTimeout(checkVies('PL', nip), NIP_LOOKUP_TIMEOUT_MS).catch(
        (): Answer<ViesLookupResponse> => INTEGRATION_UNAVAILABLE,
      );
      const wlP = withTimeout(checkWhitelistSearch(nip), NIP_LOOKUP_TIMEOUT_MS).catch(
        (): Answer<WhiteListSearchResponse> => INTEGRATION_UNAVAILABLE,
      );

      // The VIES badge lands on its own, whenever VIES answers.
      void viesP.then((res) => {
        if (isCurrent()) setVies(viesStateOf(answerOf(res)));
      });

      const wl = answerOf(await wlP);
      if (!isCurrent()) return;
      setWhitelist(
        !wl
          ? { kind: 'unavailable' }
          : wl.found
            ? { kind: 'found', name: wl.name, statusVat: wl.statusVat }
            : { kind: 'notFound' },
      );

      // MF has the record → write now and unlock; VIES is a fallback only.
      let viesAnswer: ViesLookupResponse | null = null;
      if (!wl?.found) {
        viesAnswer = answerOf(await viesP);
        if (!isCurrent()) return;
      }

      applyPlan(
        planNipAutofill({
          whitelist: wl,
          vies: viesAnswer,
          current: readCurrent(),
          previous: registryRef.current,
          mode,
          today: todayRegistryDate(),
        }),
      );
      // Nothing came back at all → leaving the NIP field again retries.
      if (!wl && !viesAnswer) lastNipRef.current = null;
      setLocked(false);
    },
    [applyPlan, clearDebounce, readCurrent, setLocked],
  );

  /** NIP input `onChange`: a complete NIP starts the lookup after a pause. */
  const onNipChange = useCallback(
    (raw: unknown) => {
      clearDebounce();
      const key = nipKeyOf(raw);
      if (loadingRef.current && key !== lastNipRef.current) {
        // The NIP being looked up was edited — its answer no longer applies.
        seqRef.current += 1;
        lastNipRef.current = null;
        setLocked(false);
        setWhitelist({ kind: 'idle' });
        setVies({ kind: 'idle' });
      }
      const nip = lookupNipOf(raw);
      if (nip && nip !== lastNipRef.current) {
        debounceRef.current = setTimeout(() => {
          debounceRef.current = null;
          void lookup(nip, 'replace');
        }, NIP_LOOKUP_DEBOUNCE_MS);
      }
    },
    [clearDebounce, lookup, setLocked],
  );

  /** NIP input `onBlur`: look up now, or drop the old NIP's data. */
  const onNipBlur = useCallback(() => {
    clearDebounce();
    const raw = form.getValues('nip');
    const key = nipKeyOf(raw);
    if (key === lastNipRef.current) return;
    const nip = lookupNipOf(raw);
    if (nip) {
      void lookup(nip, 'replace');
      return;
    }
    // Empty or a foreign tax id — no registry to ask. What the previous
    // NIP's lookup wrote belongs to another company: clear it (hand-typed
    // values stay).
    seqRef.current += 1;
    lastNipRef.current = key;
    setLocked(false);
    setWhitelist({ kind: 'idle' });
    setVies({ kind: 'idle' });
    applyPlan(
      planNipAutofill({
        whitelist: null,
        vies: null,
        current: readCurrent(),
        previous: registryRef.current,
        mode: 'replace',
        today: todayRegistryDate(),
      }),
    );
  }, [applyPlan, clearDebounce, form, lookup, readCurrent, setLocked]);

  /**
   * Reopened create draft: look the stored NIP up again to bring back the
   * badges, source lines and account picker — without touching what the
   * draft already holds.
   */
  const restore = useCallback(() => {
    const raw = form.getValues('nip');
    const nip = lookupNipOf(raw);
    if (nip) void lookup(nip, 'restore');
    else lastNipRef.current = nipKeyOf(raw);
  }, [form, lookup]);

  /** Account picked from the MF list — it is registry data too. */
  const pickAccount = useCallback(
    (account: string) => {
      form.setValue('accountEur', account, { shouldDirty: true, shouldValidate: true });
      const asOf =
        registryRef.current.company?.asOf ??
        registryRef.current.companyAddress?.asOf ??
        todayRegistryDate();
      setRegistry({
        ...registryRef.current,
        accountEur: { value: account, source: 'whitelist', asOf },
      });
      setAccountChoices([]);
    },
    [form, setRegistry],
  );

  const dismissAccountChoices = useCallback(() => setAccountChoices([]), []);

  return {
    loading,
    whitelist,
    vies,
    registry,
    accountChoices,
    onNipChange,
    onNipBlur,
    restore,
    reset,
    pickAccount,
    dismissAccountChoices,
  };
}
