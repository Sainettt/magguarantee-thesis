'use client';

// The value of the trailer row «Certyfikat XL» in the cards (docs/14 §19.15.4,
// owner decisions 2026-11-23) — `TrailerDetailModal` (staff and the carrier's
// own card) and the read-only `FleetTrailerDetailModal`:
//
//   none    «Brak»            plain text
//   valid   «Jest, ważny»     plain text
//   invalid «Jest, nieważny»  red `danger` badge with a warning icon — the
//                             text carries the meaning, not the colour
//   present «Jest»            plain text, no tone: `certXl` true without an
//                             answer (the DB CHECK forbids it) — never guessed
//
// «Jest, nieważny» shows ONLY here and in the form (D5): no table column, no
// alert, no departure block. The `certXlFile` badge stays the card's business
// (`markedAfter`, after this value).

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { trailerCertXlState } from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';

interface Props {
  certXl: boolean | null | undefined;
  certXlValid: boolean | null | undefined;
}

export function CertXlValue({ certXl, certXlValid }: Props) {
  const t = useTranslations('trailers.certXl');
  const state = trailerCertXlState({ certXl, certXlValid });
  if (state === 'invalid') {
    return (
      <Badge variant="danger" className="gap-1">
        <AlertTriangle size={12} aria-hidden />
        {t('invalid')}
      </Badge>
    );
  }
  return <span>{t(state)}</span>;
}
