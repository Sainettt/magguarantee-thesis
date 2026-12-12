// Browser capabilities for «Powiadomienia w przeglądarce» (docs/14 §24.3 S3,
// §24.4). Pure functions over the bits of `window` / `navigator` they read, so
// the tables are unit-tested in node (`detect.test.ts`).

/** What `isPushSupported` reads — `pushEnvironment(window)` in the app. */
export interface PushEnvironment {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
}

/**
 * The bits of the global object `pushEnvironment` reads. `navigator.serviceWorker`
 * is absent outside a secure context (a LAN IP over http), in Firefox private
 * windows, and on iOS outside an installed PWA.
 */
export interface PushGlobal {
  navigator?: object;
  PushManager?: unknown;
  Notification?: unknown;
}

export function pushEnvironment(g: PushGlobal): PushEnvironment {
  const nav = g.navigator as { serviceWorker?: unknown } | undefined;
  const sw = nav?.serviceWorker;
  return {
    hasServiceWorker: sw !== undefined && sw !== null,
    hasPushManager: typeof g.PushManager !== 'undefined',
    hasNotification: typeof g.Notification !== 'undefined',
  };
}

/** docs/14 §24.8 R3: `serviceWorker` in navigator, `PushManager` and `Notification` in window. */
export function isPushSupported(env: PushEnvironment): boolean {
  return env.hasServiceWorker && env.hasPushManager && env.hasNotification;
}

/** Which unblock steps to show (§24.4) and whether to add the Brave hint (S9, S13b). */
export type BrowserKind = 'chrome' | 'edge' | 'firefox' | 'brave' | 'other';

/** The `navigator` fields `detectBrowser` reads. */
export interface BrowserNavigator {
  userAgent?: string;
  userAgentData?: { brands?: ReadonlyArray<{ brand: string }> } | null;
  /** Present only in Brave. */
  brave?: unknown;
}

/**
 * Best effort (§24.4). Brave first (`navigator.brave`, or its brand). Then the
 * User-Agent Client Hints brands — when the browser sends brands, they decide
 * alone, so Opera / Vivaldi (brands without Edge / Chrome) land in `other`
 * instead of passing as Chrome on their UA. Without brands (Firefox, Safari,
 * an insecure context): the UA string — `Edg/` → edge, `Firefox/` → firefox,
 * `Chrome/` → chrome unless it is Opera (`OPR/`). Everything else → `other`.
 */
export function detectBrowser(nav: BrowserNavigator): BrowserKind {
  if (nav.brave !== undefined && nav.brave !== null) return 'brave';
  const brands = (nav.userAgentData?.brands ?? []).map((b) => b.brand);
  if (brands.length > 0) {
    if (brands.includes('Brave')) return 'brave';
    if (brands.includes('Microsoft Edge')) return 'edge';
    if (brands.includes('Google Chrome')) return 'chrome';
    return 'other';
  }
  const ua = nav.userAgent ?? '';
  if (ua.includes('Edg/')) return 'edge';
  if (ua.includes('Firefox/')) return 'firefox';
  if (ua.includes('OPR/')) return 'other';
  if (ua.includes('Chrome/')) return 'chrome';
  return 'other';
}

/** The unblock steps (§24.4): Brave shares Chrome's menus. */
export type BlockedStepsKey = 'chrome' | 'edge' | 'firefox' | 'other';

export function blockedStepsFor(browser: BrowserKind): BlockedStepsKey {
  return browser === 'brave' ? 'chrome' : browser;
}
