/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@baza/api', '@baza/shared'],
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  serverExternalPackages: ['@prisma/client'],
  // FfmpegVideoRenderer shells out to the ffmpeg-static binary and reads a
  // bundled font directory directly from disk (not via `require`/`import`
  // or `fs.readFile` on a static path), so Next's automatic file tracing
  // never discovers either — they have to be included explicitly or the
  // deployed function is missing them at runtime.
  outputFileTracingIncludes: {
    // Only the two routes that actually call FfmpegVideoRenderer need
    // these bundled — every other function would otherwise carry the
    // ~80MB ffmpeg binary for no reason.
    '/api/cron/brainstorm': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../api/assets/fonts/**',
    ],
    '/brands/[slug]': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../api/assets/fonts/**',
    ],
  },
  webpack(config) {
    // @baza/api's source uses NodeNext-style ".js" import specifiers that
    // resolve to sibling ".ts" files (tsx/node handle this natively);
    // webpack needs to be told the same mapping explicitly.
    config.resolve.extensionAlias = {
      '.js': ['.js', '.ts'],
      '.jsx': ['.jsx', '.tsx'],
    };
    return config;
  },
};

export default nextConfig;
