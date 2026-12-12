// The carrier's opiekun as a contact (docs/14 §27.13, docs/42 stages 5 and 7):
// the real address of the carrier's opiekun (`GET /carriers/me` `opiekun`),
// never a shared box (decision Y6), with the subject «MAGGuarantee — {firma}».
//   - `opiekunMailtoHref` — the `mailto:` of «Napisz e-mail» (Start, «Moja
//     firma») and of «Skontaktuj się z opiekunem» (<ContactOpiekunLink>);
//   - `opiekunDisplayName` — the name the card prints;
//   - `opiekunContactOf` — what `useMyOpiekun()` hands every place of the
//     portal: the opiekun + the company for the subject, or `null` (nothing
//     to show — not loaded, no opiekun, no address);
//   - `opiekunLinkTitle` — the link's `title` «{imię} · {e-mail}».
//
// Pure, framework-free, unit-tested (`opiekunContact.test.ts`).

import type { MyCarrierDto } from '@magguarantee/shared';

/** `mailto:` — the address as it is, an encoded subject when there is one. */
export function opiekunMailtoHref(email: string, subject?: string): string {
  const to = `mailto:${email.trim()}`;
  return subject ? `${to}?subject=${encodeURIComponent(subject)}` : to;
}

/** The name the card prints — the e-mail stands in for an opiekun without a name. */
export function opiekunDisplayName(opiekun: { name: string | null; email: string }): string {
  const name = opiekun.name?.trim();
  return name ? name : opiekun.email;
}

/** The carrier's opiekun as every «Skontaktuj się z opiekunem» needs him. */
export interface OpiekunContact {
  /** `User.name`, trimmed; `null` — the e-mail stands alone. */
  name: string | null;
  /** Trimmed, never blank. */
  email: string;
  /** The carrier's company (`company ?? name`, trimmed; `''` when neither) — the mail subject. */
  company: string;
}

/**
 * The contact of `GET /carriers/me`, or `null`: the read has not answered
 * (loading, failed, not a carrier — the query is idle for admin), the carrier
 * has no opiekun (`opiekun: null`, decision Y6) or the opiekun has no address.
 */
export function opiekunContactOf(
  carrier: Pick<MyCarrierDto, 'opiekun' | 'company' | 'name'> | null | undefined,
): OpiekunContact | null {
  const opiekun = carrier?.opiekun;
  if (!carrier || !opiekun) return null;
  const email = opiekun.email.trim();
  if (email === '') return null;
  return {
    name: opiekun.name?.trim() || null,
    email,
    company: (carrier.company?.trim() || carrier.name?.trim()) ?? '',
  };
}

/** The link's `title` — «{imię} · {e-mail}», the bare e-mail without a name. */
export function opiekunLinkTitle(contact: Pick<OpiekunContact, 'name' | 'email'>): string {
  const name = contact.name?.trim();
  return name ? `${name} · ${contact.email}` : contact.email;
}
