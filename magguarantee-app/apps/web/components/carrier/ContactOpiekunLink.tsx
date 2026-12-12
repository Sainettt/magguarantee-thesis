'use client';

// «Skontaktuj się z opiekunem» (docs/14 §27.13, docs/42 §6.1 п. 9, stage 7) —
// a `mailto:` to the carrier's REAL opiekun (`useMyOpiekun()`), subject
// «MAGGuarantee — {firma}», `title` «{imię} · {e-mail}». Replaces the shared
// `opiekun@example.com` box, which is gone from the portal (decision Y6).
//
// Renders NOTHING while `GET /carriers/me` loads or failed, for a carrier
// without an opiekun, and for a non-carrier (admin previewing the shell — the
// read is idle for him). The text of the message above it stays as it is: the
// link is its own line under the text (never `t.rich` inside it).
//
// Where it stands — under each block whose text ends with «skontaktuj się
// (ze swoim) z opiekunem»: the «Flota» header and its empty tabs, the blocked /
// awaiting / unavailable screens of «Nowy wyjazd», the claim and reklamacja
// gates, `allDisabledBody` of the weekly breakdown, the carrier's auto-cancel
// note and the «Załadowany» case of «Wyjazd zgłoszony po terminie». Never in
// toasts, field hints, <SearchSelect> second lines or badge titles (§27.13).

import { Mail } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { opiekunLinkTitle, opiekunMailtoHref } from '@/lib/carrier/opiekunContact';
import { useMyOpiekun } from '@/lib/hooks/useMyOpiekun';
import { cn } from '@/lib/utils';

export interface ContactOpiekunLinkProps {
  /** Placement in the host (`self-start`, a margin…). */
  className?: string;
}

export function ContactOpiekunLink({ className }: ContactOpiekunLinkProps) {
  const t = useTranslations('carrier.opiekun');
  const contact = useMyOpiekun();
  if (!contact) return null;

  return (
    <a
      href={opiekunMailtoHref(
        contact.email,
        contact.company ? t('mailSubject', { company: contact.company }) : undefined,
      )}
      title={opiekunLinkTitle(contact)}
      className={cn(
        // 44 px tall on a phone (§27.15.4), a plain text line from `md`.
        'inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-medium text-brand hover:underline md:min-h-0',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
        className,
      )}
    >
      <Mail size={14} aria-hidden />
      {t('contact')}
    </a>
  );
}
