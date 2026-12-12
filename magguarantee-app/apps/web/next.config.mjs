import createNextIntlPlugin from 'next-intl/plugin';

// next-intl plugin: tells the bundler where the request config lives so the
// locale (cookie-driven, no URL prefix) is resolved per request.
const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  async headers() {
    return [
      {
        // Web Push service worker (docs/35 stage 6). Browsers already bypass
        // the HTTP cache for the SW script itself; `no-cache` also keeps any
        // proxy in front of the app (prod nginx) from serving a stale copy,
        // which would pin users to an old worker.
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache' }],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
