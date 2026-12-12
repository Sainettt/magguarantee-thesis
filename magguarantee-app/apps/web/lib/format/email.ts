// An e-mail as shown on screen (docs/36 §3.1 p. 10, docs/14 §19.10.1): the
// import's placeholder address `brak+<login>@myfloat.invalid` is NEVER shown —
// to staff it is «Do uzupełnienia» where the DTO carries `pendingFields`,
// elsewhere (and always to the carrier himself) it is as good as no address.

import { isPlaceholderEmail } from '@magguarantee/shared';

/** The address to show, or `null` for none — blank, or an import placeholder. */
export function displayEmail(email: string | null | undefined): string | null {
  if (typeof email !== 'string') return null;
  const trimmed = email.trim();
  if (trimmed === '' || isPlaceholderEmail(trimmed)) return null;
  return email;
}

/** The value a form input is seeded with — `''` instead of a placeholder. */
export function emailFormSeed(email: string | null | undefined): string {
  return displayEmail(email) ?? '';
}
