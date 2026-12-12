'use client';

// «Pobierz CSV» of «Wnioski» (docs/14 §27.7.2, docs/42 §6.1 п. 12, §7.3,
// stage 7). Exports the CURRENT address filters across every page
// (`GET /claims`, 200 a page until `nextCursor` is null) and saves
// `wnioski-{RRRR-MM-DD}.csv`; the file itself is `lib/carrier/claimsCsv.ts`.
//
// `Button variant="outline" size="sm"` + `Download`; while exporting
// `disabled` + `Loader2 animate-spin` + `aria-busy`; a failure is the toast
// «Nie udało się pobrać pliku. Spróbuj ponownie.». `disabled` while the list
// of the current filters is empty (stage-7 decision 2 — no header-only file);
// the page passes `empty`.

import { useMutation } from '@tanstack/react-query';
import { Download, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { listClaims } from '@/lib/api/claims';
import {
  buildClaimsCsv,
  CLAIMS_CSV_COLUMNS,
  claimsCsvFileName,
  claimsCsvQuery,
  fetchAllPages,
  type ClaimsCsvColumn,
  type ClaimsCsvReklamacjaResult,
} from '@/lib/carrier/claimsCsv';
import type { CarrierClaimsListFilters } from '@/lib/carrier/listUrl';
import { cn } from '@/lib/utils';

/** «Reklamacja — wynik» (§27.27.5) — keys under `carrier.claims.csv`. */
const REKLAMACJA_RESULT_KEY = {
  pending: 'reklamacjaResultPending',
  UZNANA: 'reklamacjaResultUpheld',
  ODRZUCONA: 'reklamacjaResultRejected',
} as const satisfies Record<ClaimsCsvReklamacjaResult, string>;

function saveFile(content: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked on the next task — some browsers read the URL after `click()`.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function ClaimsCsvButton({
  filters,
  empty,
  className,
}: {
  filters: CarrierClaimsListFilters;
  /** The list of the current filters has no claim (or is not loaded yet). */
  empty: boolean;
  className?: string;
}) {
  const t = useTranslations('carrier.claims');
  const tCsv = useTranslations('carrier.claims.csv');
  const tStatus = useTranslations('carrier.claims.status');

  const exportM = useMutation({
    mutationFn: async () => {
      const query = claimsCsvQuery(filters);
      const rows = await fetchAllPages((cursor) =>
        listClaims(cursor ? { ...query, cursor } : query),
      );
      const headers = Object.fromEntries(
        CLAIMS_CSV_COLUMNS.map((c) => [c, tCsv(c)]),
      ) as Record<ClaimsCsvColumn, string>;
      return buildClaimsCsv(rows, {
        headers,
        status: (s) => tStatus(s),
        reklamacjaResult: (r) => tCsv(REKLAMACJA_RESULT_KEY[r]),
      });
    },
    onSuccess: (csv) => saveFile(csv, claimsCsvFileName()),
    onError: () => {
      toast.error(t('exportError'));
    },
  });

  const busy = exportM.isPending;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn('w-full sm:w-auto', className)}
      disabled={empty || busy}
      aria-busy={busy || undefined}
      onClick={() => exportM.mutate()}
    >
      {busy ? (
        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
      ) : (
        <Download size={14} aria-hidden="true" />
      )}
      {t('exportCsv')}
    </Button>
  );
}
