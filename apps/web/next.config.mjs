/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@baza/api', '@baza/shared'],
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  // ffmpeg-static computes its binary's path from `__dirname` at require
  // time; webpack bundles modules into .next/server/chunks/ and rewrites
  // __dirname to that fake location, which breaks the binary path (seen in
  // production as "spawn .../.next/server/chunks/ffmpeg ENOENT"). Keeping
  // it external means it's require()'d at runtime with its real
  // node_modules path intact, which outputFileTracingIncludes below
  // ensures actually exists in the deployed function.
  // text2wav's WASM glue code mounts a Node filesystem passthrough at
  // `path.join(__dirname, "..")` to find its ~11MB espeak-ng-data
  // directory — the exact same __dirname-based resolution that broke
  // ffmpeg-static above under webpack bundling. Externalizing it
  // preemptively avoids repeating that bug in production.
  serverExternalPackages: ['@prisma/client', 'ffmpeg-static', 'text2wav'],
  // FfmpegVideoRenderer shells out to the ffmpeg-static binary, reads a
  // bundled font directory directly from disk, and (via text2wav) mounts
  // espeak-ng's data/wasm directly from disk — none of that goes through
  // `require`/`import`/`fs.readFile` on a static path, so Next's automatic
  // file tracing never discovers any of it; it has to be included
  // explicitly or the deployed function is missing it at runtime.
  outputFileTracingIncludes: {
    // Only the two routes that actually call FfmpegVideoRenderer need
    // these bundled — every other function would otherwise carry the
    // ~80MB ffmpeg binary and ~11MB speech data for no reason.
    '/api/cron/brainstorm': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../../node_modules/text2wav/**',
      '../api/assets/fonts/**',
    ],
    '/brands/[slug]': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../../node_modules/text2wav/**',
      '../api/assets/fonts/**',
    ],
    // Temporary: the debug route below also calls into ffmpeg-static (for
    // Edge TTS's mp3->wav step) to verify it from Vercel's real network.
    // Remove this entry when that route is removed.
    '/api/debug/edge-tts': ['../../node_modules/ffmpeg-static/**'],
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
