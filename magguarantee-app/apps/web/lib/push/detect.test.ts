// docs/14 §24.3 S3 and §24.4 — push support and the browser behind the
// unblock steps.

import { describe, expect, it } from 'vitest';

import {
  blockedStepsFor,
  detectBrowser,
  isPushSupported,
  pushEnvironment,
  type BrowserKind,
  type BrowserNavigator,
} from './detect';

const UA = {
  chromeWin:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  edgeWin:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  firefoxWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
  operaWin:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  chromeIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
  edgeIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/130.0.0.0 Mobile/15E148 Safari/605.1.15',
};

function brands(...names: string[]) {
  return { brands: [...names.map((brand) => ({ brand })), { brand: 'Not?A_Brand' }] };
}

describe('pushEnvironment / isPushSupported', () => {
  const full = { navigator: { serviceWorker: {} }, PushManager: class {}, Notification: class {} };

  it('all three present → supported', () => {
    expect(isPushSupported(pushEnvironment(full))).toBe(true);
  });

  it.each([
    ['no navigator.serviceWorker (http on a LAN IP, Firefox private window)', { ...full, navigator: {} }],
    ['navigator.serviceWorker null', { ...full, navigator: { serviceWorker: null } }],
    ['no navigator at all (server render)', { PushManager: class {}, Notification: class {} }],
    ['no PushManager (iOS outside an installed PWA)', { ...full, PushManager: undefined }],
    ['no Notification', { ...full, Notification: undefined }],
  ])('%s → unsupported (S3)', (_label, g) => {
    expect(isPushSupported(pushEnvironment(g))).toBe(false);
  });
});

describe('detectBrowser', () => {
  const cases: Array<[string, BrowserNavigator, BrowserKind]> = [
    ['Chrome by brands', { userAgent: UA.chromeWin, userAgentData: brands('Chromium', 'Google Chrome') }, 'chrome'],
    ['Edge by brands', { userAgent: UA.edgeWin, userAgentData: brands('Chromium', 'Microsoft Edge') }, 'edge'],
    ['Brave by brands', { userAgent: UA.chromeWin, userAgentData: brands('Chromium', 'Brave') }, 'brave'],
    ['Brave by navigator.brave (older Brave: Chromium brand only)', { userAgent: UA.chromeWin, userAgentData: brands('Chromium'), brave: {} }, 'brave'],
    ['Opera by brands → other, not Chrome', { userAgent: UA.operaWin, userAgentData: brands('Chromium', 'Opera') }, 'other'],
    ['Vivaldi / plain Chromium (brands without Chrome) → other', { userAgent: UA.chromeWin, userAgentData: brands('Chromium') }, 'other'],
    ['Chrome by UA (no client hints: insecure context)', { userAgent: UA.chromeWin }, 'chrome'],
    ['Edge by UA', { userAgent: UA.edgeWin }, 'edge'],
    ['Firefox by UA (no client hints)', { userAgent: UA.firefoxWin }, 'firefox'],
    ['Firefox with an empty brands list', { userAgent: UA.firefoxWin, userAgentData: { brands: [] } }, 'firefox'],
    ['Opera by UA → other', { userAgent: UA.operaWin }, 'other'],
    ['Safari → other', { userAgent: UA.safariMac }, 'other'],
    ['Chrome on iOS (CriOS) → other', { userAgent: UA.chromeIos }, 'other'],
    ['Edge on iOS (EdgiOS) → other', { userAgent: UA.edgeIos }, 'other'],
    ['nothing known', {}, 'other'],
    ['userAgentData null', { userAgent: UA.firefoxWin, userAgentData: null }, 'firefox'],
  ];

  it.each(cases)('%s', (_label, nav, expected) => {
    expect(detectBrowser(nav)).toBe(expected);
  });
});

describe('blockedStepsFor (§24.4 table)', () => {
  it.each([
    ['chrome', 'chrome'],
    ['brave', 'chrome'],
    ['edge', 'edge'],
    ['firefox', 'firefox'],
    ['other', 'other'],
  ] as const)('%s → %s steps', (browser, steps) => {
    expect(blockedStepsFor(browser)).toBe(steps);
  });
});
