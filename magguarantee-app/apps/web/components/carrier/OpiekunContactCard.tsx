'use client';

// «Twój opiekun» (docs/14 §27.13, docs/42 §6.1 п. 9, stages 5 and 7) — the
// carrier's real opiekun: initials, name, the e-mail as a `mailto:` link and
// «Napisz e-mail» with the subject «MAGGuarantee — {firma}». No phone (п. 9).
//
// Presentational: the caller feeds it from `GET /carriers/me` `opiekun` and
// renders NOTHING (Start) or «—» («Moja firma») when the carrier has no
// opiekun — no fallback address (decision Y6).
//
// Two faces of one body:
//   - <OpiekunContactCard> — the Start block (<SectionCard>, `h2`);
//   - <OpiekunContact> — the body alone, for the «Twój opiekun» section of
//     «Moja firma», which uses the section recipe of its neighbours (§27.26).
//
// The action is an `<a>` with the `outline` button look (`buttonClassName`) —
// a mail link, not a button; full width and 44 px tall on a phone.

import { Mail } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { buttonClassName } from '@/components/ui/Button';
import { InitialsAvatar } from '@/components/ui/InitialsAvatar';
import { opiekunDisplayName, opiekunMailtoHref } from '@/lib/carrier/opiekunContact';

import { SectionCard } from './SectionCard';

export interface OpiekunContactProps {
  /** `User.name` of the opiekun; `null` — the e-mail stands alone. */
  name: string | null;
  email: string;
  /** The carrier's company name — the mail subject. */
  company: string;
}

export interface OpiekunContactCardProps extends OpiekunContactProps {
  /** Placement in the parent grid. */
  className?: string;
}

/** Avatar, name, e-mail and «Napisz e-mail» — no frame, no heading. */
export function OpiekunContact({ name, email, company }: OpiekunContactProps) {
  const t = useTranslations('carrier.opiekun');
  const shownName = name?.trim() || null;

  return (
    <>
      <div className="flex items-center gap-3">
        <InitialsAvatar name={opiekunDisplayName({ name, email })} size="md" />
        <div className="min-w-0">
          {shownName ? (
            <p className="truncate text-sm font-semibold text-text">{shownName}</p>
          ) : null}
          <a
            href={opiekunMailtoHref(email)}
            className="block truncate rounded-sm text-sm text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            {email}
          </a>
        </div>
      </div>
      <a
        href={opiekunMailtoHref(email, t('mailSubject', { company }))}
        className={buttonClassName({
          variant: 'outline',
          className: 'mt-4 w-full sm:w-auto',
        })}
      >
        <Mail size={16} aria-hidden />
        {t('writeEmail')}
      </a>
    </>
  );
}

/** The Start block «Twój opiekun». */
export function OpiekunContactCard({ name, email, company, className }: OpiekunContactCardProps) {
  const t = useTranslations('carrier.opiekun');
  return (
    <SectionCard title={t('title')} className={className}>
      <OpiekunContact name={name} email={email} company={company} />
    </SectionCard>
  );
}
