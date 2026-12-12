// The id of this browser tab for live updates (docs/35 п. 13): `rawFetch`
// sends it as `X-Tab-Id` on mutating requests, the api echoes it as `origin`
// of the `invalidate` event, and the author tab skips its own echo.
//
// One uuid per JS realm, held in memory. NOT `sessionStorage`: «Duplicate tab»
// copies sessionStorage, and two tabs sharing an id would skip each other's
// events. A reload gets a new id — harmless, the old one dies with the page.
//
// The api accepts only uuid-shaped values (anything else becomes
// `origin: null`), so the fallback below must produce a real v4 uuid.

/** The bits of `Crypto` this module uses (injectable for tests). */
export type UuidCrypto = Pick<Crypto, 'getRandomValues'> & {
  randomUUID?: () => string;
};

/**
 * A v4 uuid. `crypto.randomUUID` exists only in secure contexts (https,
 * localhost) — on plain http over a LAN address it is `undefined`, so fall
 * back to `getRandomValues`, which every browser exposes everywhere.
 */
export function createUuidV4(source: UuidCrypto = globalThis.crypto): string {
  if (typeof source.randomUUID === 'function') return source.randomUUID();
  const bytes = new Uint8Array(16);
  source.getRandomValues(bytes);
  // RFC 9562 §5.4: version 4 in the high nibble of byte 6, variant 10xx in byte 8.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let tabId: string | null = null;

/** This tab's id — created on first use, stable for the life of the page. */
export function getTabId(): string {
  if (tabId === null) tabId = createUuidV4();
  return tabId;
}
