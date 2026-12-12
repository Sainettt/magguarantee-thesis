'use client';

// The carrier «Start» (docs/14 §27.5, docs/42 stage 5) — the first tab and the
// logo's target (`landingFor('przewoznik')` = `/carrier`). Full width in the
// portal frame (§27.3).
//
// Branches on the session first (<SessionGate> mounts pages only with a user,
// the guard keeps this total), so nothing flashes:
//   - a carrier with an own company (`canReadMyCarrier`) → <CarrierStart>:
//     «Wymaga uwagi», «Wnioski», «Teraz w trasie», «Twój opiekun»;
//   - anyone else in the carrier shell — the admin preview
//     (`requireRoleAccess(['admin','przewoznik'])`, §27.5.6) → only the «Podgląd
//     panelu przewoźnika» empty state (<CarrierPreviewNotice>, shared with
//     «Moja firma»); <CarrierStart> is not mounted, so no carrier read fires
//     (no 403 for `GET /carriers/me`).

import { useTranslations } from 'next-intl';

import { CarrierPage } from '@/components/carrier/CarrierPage';
import { CarrierPreviewNotice } from '@/components/carrier/CarrierPreviewNotice';
import { CarrierStart } from '@/components/carrier/start/CarrierStart';
import { canReadMyCarrier } from '@/lib/auth/myCarrier';
import { useAuth } from '@/lib/hooks/useAuth';

export default function CarrierStartPage() {
  const t = useTranslations('carrier.start');
  const { user } = useAuth();

  if (!user) return null;

  if (!canReadMyCarrier(user)) {
    return (
      <CarrierPage>
        <h1 className="text-2xl font-extrabold tracking-tight text-text">{t('title')}</h1>
        <CarrierPreviewNotice />
      </CarrierPage>
    );
  }

  return (
    <CarrierPage>
      <CarrierStart />
    </CarrierPage>
  );
}
