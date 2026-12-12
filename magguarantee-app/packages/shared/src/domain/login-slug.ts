// Driver login slug — `firstname.lastname` (docs/04-data-model.md
// `Driver.loginSlug`). Lives in shared since docs/36 (2026-11-18) so the api
// (`POST /drivers`) and the one-off carrier import (tools/carrier-import, which
// writes drivers straight through Prisma) build the SAME slug. Collision
// handling (`-2`, `-3`, …) stays with the caller — the api repository / the
// import — not here.
//
// Pure TypeScript — no Zod, Nest, Next or Prisma.

/**
 * Build a `firstname.lastname` slug from a Polish-language pair.
 *
 * Mirrors the legacy `Code.gs` helper that the carrier UI relied on for
 * creating driver logins, but rewritten — ad-hoc string ops replaced with a
 * pure transform we can unit-test.
 *
 * Steps:
 *   1. Strip diacritics (ł → l, ą → a, ż → z, …) so the slug stays ASCII.
 *   2. Lowercase, replace whitespace with dot.
 *   3. Trim non `[a-z0-9.-]` runs to a single hyphen.
 *
 * Both names empty (or nothing ASCII left) → `'driver'`.
 */
export function buildLoginSlug(firstName: string, lastName: string): string {
  const cleaned = `${firstName.trim()}.${lastName.trim()}`
    .normalize('NFD')
    // Remove combining marks (NFD splits accented letters into base+mark).
    .replace(/\p{Diacritic}/gu, '')
    // Polish-specific letters that don't decompose into base+mark via NFD.
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .replace(/\s+/g, '.')
    .replace(/[^a-z0-9.-]+/g, '-')
    // Collapse repeats and trim ends.
    .replace(/-+/g, '-')
    .replace(/\.+/g, '.')
    .replace(/(^[.\-]+|[.\-]+$)/g, '');
  if (!cleaned) return 'driver';
  return cleaned;
}
