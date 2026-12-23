import type { NextConfig } from 'next';
const config: NextConfig = {
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  transpilePackages: ['@docmind/shared'],
  async rewrites() {
    return {
      beforeFiles: [],
      afterFiles: [],
      fallback: [
        {
          source: '/api/:path*',
          destination: (process.env.API_ORIGIN ?? 'http://127.0.0.1:3001') + '/:path*',
        },
      ],
    };
  },
};
export default config;
