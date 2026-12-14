import type { NextConfig } from 'next';

/** The Express API. In development the browser talks only to Next, which proxies /api. */
const API_ORIGIN = process.env.API_ORIGIN || 'http://localhost:5000';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_ORIGIN}/api/:path*` }];
  },
};

export default config;
