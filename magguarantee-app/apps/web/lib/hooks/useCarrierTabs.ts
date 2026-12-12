'use client';

// The carrier sections as both navs see them (docs/14 §27.2, §27.4, docs/42
// stage 4): the visible sections for this viewer, the current path and the
// section badges. One source for <CarrierTabs> (desktop strip) and
// <CarrierBottomNav> (phone bar), so the two can never disagree.
//
// «Dokumenty» follows the EFFECTIVE permissions of `/auth/me`
// (`carrierDocumentsCarrierId`), «Moja firma» the own-company right
// (`canReadMyCarrier`); both re-check on their pages. The «Porozumienie» badge
// reads the SAME cached `GET /guarantee-compliance/me` query as the strip and
// the cards (`GUARANTEE_KEY`), so a reported wyjazd shrinks it on the next
// refetch with no extra request; hidden while loading and at 0 (§12.3.1).

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';

import {
  CARRIER_COMPANY_READY,
  CARRIER_START_READY,
  carrierTabsFor,
  porozumienieBadge,
  type CarrierNavBadges,
  type CarrierTab,
} from '@/components/carrier/carrierTabsConfig';
import { carrierDocumentsCarrierId } from '@/lib/auth/carrierDocuments';
import { canReadMyCarrier } from '@/lib/auth/myCarrier';
import { useAuth } from '@/lib/hooks/useAuth';
import { useMyGuaranteeCompliance } from '@/lib/hooks/useGuarantee';

export interface CarrierTabsState {
  pathname: string;
  /** The visible sections, in order. */
  tabs: readonly CarrierTab[];
  /** Counts on sections — today only «Porozumienie». */
  badges: CarrierNavBadges;
  /** The visible label of a section. */
  labelOf: (tab: CarrierTab) => string;
  /**
   * The accessible name of a section that shows a count — the count in words
   * («Porozumienie, {count} pilnych», §12.3.1); `undefined` without a count
   * (the visible label is the name).
   */
  badgeAriaOf: (tab: CarrierTab) => string | undefined;
}

export function useCarrierTabs(): CarrierTabsState {
  const t = useTranslations();
  const tGuarantee = useTranslations('guarantee.tab');
  const pathname = usePathname();
  const { user } = useAuth();
  const documents = user !== null && carrierDocumentsCarrierId(user) !== null;
  const company = canReadMyCarrier(user);
  const tabs = useMemo(
    () =>
      carrierTabsFor({
        documents,
        company,
        startReady: CARRIER_START_READY,
        companyReady: CARRIER_COMPANY_READY,
      }),
    [documents, company],
  );

  const { data, isLoading } = useMyGuaranteeCompliance();
  const badges = useMemo<CarrierNavBadges>(() => {
    const porozumienie = isLoading ? null : porozumienieBadge(data?.summary);
    return porozumienie ? { porozumienie } : {};
  }, [isLoading, data]);

  const labelOf = useCallback((tab: CarrierTab) => t(tab.labelKey), [t]);
  const badgeAriaOf = useCallback(
    (tab: CarrierTab) => {
      const badge = badges[tab.key];
      if (!badge) return undefined;
      return tab.key === 'porozumienie'
        ? tGuarantee('badgeAria', { count: badge.count })
        : `${t(tab.labelKey)}, ${badge.count}`;
    },
    [badges, t, tGuarantee],
  );

  return { pathname, tabs, badges, labelOf, badgeAriaOf };
}
