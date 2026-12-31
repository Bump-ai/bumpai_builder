// File: next.config.js
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  allowedDevOrigins: ['127.0.0.1'],
  // The local environment badge identifies this mode; keep Next's floating
  // indicator clear of the builder's mobile tabs. Error overlays still work.
  ...(process.env.BUMP_LOCAL_MODE === 'true' ? { devIndicators: false } : {}),
  // Allows CI/validation builds to avoid clobbering an active local dev server.
  // Production keeps Next's standard `.next` directory when unset.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  turbopack: {}, 
  // Local Auth settings recreate Docker services; keep the browser proxy alive
  // beyond the credential broker's 180-second apply/rollback deadline.
  ...(process.env.BUMP_LOCAL_MODE === 'true' ? { experimental: { proxyTimeout: 210_000 } } : {}),

  async headers() {
    return [
      {
        source: '/:path*',
        headers: [{ key: 'X-Studio-Lineage', value: 'arc-7b299f05-1de3' }],
      },
    ];
  },

  async rewrites() {
    return [
      ...(process.env.BUMP_LOCAL_MODE === 'true' ? [{
        source: '/api/api-key/:path*',
        destination: `${process.env.CREDENTIAL_BROKER_INTERNAL_URL}/api/api-key/:path*`,
      }] : []),
      {
        source: '/api/:path((?!auth|local/auth).*)',
        destination: `${process.env.BUMP_API_PROXY_TARGET || 'http://localhost:3001'}/api/:path*`
      },
      {
        source: '/@:username',
        destination: '/profile/:username'
      }
    ];
  },

  images: {
    remotePatterns: [
      // 1. Localhost (for dev)
      {
        protocol: 'http',
        hostname: 'localhost',
      },
      // 2. Google User Content (Gmail Avatars)
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
      },
      // 3. Google Cloud Storage (User Uploads in Prod)
      {
        protocol: 'https',
        hostname: 'storage.googleapis.com',
      },
      // 4. (Optional) If you use a custom CDN later
      // { protocol: 'https', hostname: 'cdn.builder.example.com' }
    ]
  },

  webpack: (config) => {
    config.externals.push({
      'utf-8-validate': 'commonjs utf-8-validate',
      'bufferutil': 'commonjs bufferutil',
    });
    return config;
  },
};

module.exports = nextConfig;
