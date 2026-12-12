// The «Przewoźnik» option of a <SearchSelect> (docs/14 §26.7, docs/41 §6.1
// п. 4 / п. 8) — ONE builder for every carrier picker (the fleet create forms
// since stage 4, the list filters in stage 5c), so the two lines read the same
// everywhere:
//
//   label        — `carrierDisplayLabel` (firma → nazwa → login), the shared
//                  rule the api sorts `/lookups/carriers` by;
//   description  — «login · NIP 1234563218» (`searchSelect.nip`); no NIP — the
//                  login alone;
//   keywords     — the nazwa when it is not the label (a carrier shown by its
//                  firma is still found by the person's name);
//   searchDigits — the NIP: «PL 123-456-32-18» finds it (the digit path);
//   badge        — the static «Do uzupełnienia» when `hasPendingMarks` (own
//                  marks or the fleet's, as the carriers list badge).
//
// The order is the caller's (the api's). React-free — the translated text
// and the badge element come from the caller — so it runs in node tests.

import { carrierDisplayLabel, type LookupCarrierDto } from '@magguarantee/shared';
import type { ReactNode } from 'react';

import type { SearchSelectOption } from '@/components/ui/SearchSelect';

export interface CarrierOptionTexts {
  /** `searchSelect.nip` — «NIP {nip}». */
  nip: (nip: string) => string;
  /** The bare, static `<PendingDataBadge />` — one element for every marked carrier. */
  pendingBadge: ReactNode;
}

/** One carrier as a `<SearchSelect>` option (value — the carrier id). */
export function carrierOption(
  carrier: LookupCarrierDto,
  texts: CarrierOptionTexts,
): SearchSelectOption {
  const label = carrierDisplayLabel(carrier);
  const nip = carrier.nip.trim();
  const name = carrier.name?.trim();
  return {
    value: carrier.id,
    label,
    description: nip ? `${carrier.login} · ${texts.nip(nip)}` : carrier.login,
    ...(name && name !== label ? { keywords: [name] } : {}),
    ...(nip ? { searchDigits: nip } : {}),
    ...(carrier.hasPendingMarks ? { badge: texts.pendingBadge } : {}),
  };
}

/** The options of a carrier list, in its order. */
export function carrierOptions(
  carriers: readonly LookupCarrierDto[],
  texts: CarrierOptionTexts,
): SearchSelectOption[] {
  return carriers.map((carrier) => carrierOption(carrier, texts));
}
