'use client';

// Re-seed an edit form only when the dialog opens or switches to another
// record (docs/35 п. 30, rule in `lib/forms/reseed.ts`).
//
//   useReseedOnOpen(open, [vehicle?.id ?? null, isWizard], () => {
//     form.reset(vehicle ? fromVehicle(vehicle) : getDefaults());
//   });
//
// `key` holds primitives only — the record's id and whatever else picks WHAT
// the dialog shows — never the record object itself. `reseed` reads the
// current render's values, so it always seeds from the freshest record.
//
// The effect has no dependency list on purpose: it runs after every commit
// and compares with the previous (open, key) itself, which is what lets the
// key be a list without tripping `react-hooks/exhaustive-deps`. Call it where
// the old seeding `useEffect` stood, so effects keep their order.

import { useEffect, useRef } from 'react';

import { shouldReseed, type ReseedKey, type ReseedState } from '@/lib/forms/reseed';

export function useReseedOnOpen(open: boolean, key: ReseedKey, reseed: () => void): void {
  const prevRef = useRef<ReseedState | null>(null);
  useEffect(() => {
    const next: ReseedState = { open, key: [...key] };
    const go = shouldReseed(prevRef.current, next);
    prevRef.current = next;
    if (go) reseed();
  });
}
