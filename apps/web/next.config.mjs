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
    // The hourly Drive-sync cron (app/api/cron/drive-sync/route.ts) is the
    // one that actually runs polishDriveClip for Drive Library brands — it
    // was missing from this map, so that function's deployed bundle never
    // had the ffmpeg binary or font dir on disk. execFileAsync then threw
    // ENOENT on every run, silently caught by polishDriveClip's own
    // best-effort fallback (original clip, musicAdded: false) — explaining
    // why Drive Library items ingested via the cron never got music or the
    // hook text burned in. No text2wav here — this route never does TTS.
    '/api/cron/drive-sync': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../api/assets/fonts/**',
    ],
    // The niche agent (app/api/cron/niche-agent/route.ts) pulls stills out
    // of every clip it judges and loads matching clips (the same polish
    // step as drive-sync), so it needs the same files on disk.
    '/api/cron/niche-agent': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../api/assets/fonts/**',
    ],
  },
  // Pro editor (PhotoCraft's official static web build in public/photocraft).
  // Its HOSTING.md asks for: wasm served as application/wasm, the gzipped
  // .part files served byte for byte, hashed files cached forever, and the
  // three files that keep their names revalidated.
  async headers() {
    const forever = { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' };
    const revalidate = { key: 'Cache-Control', value: 'no-cache' };
    return [
      { source: '/photocraft/:file*.wasm', headers: [{ key: 'Content-Type', value: 'application/wasm' }, forever] },
      { source: '/photocraft/:file*.js', headers: [forever] },
      // No Content-Type here: app/ also holds JS snippets, and the .part files
      // already get application/octet-stream (no compression) by default.
      { source: '/photocraft/app/:file*', headers: [forever] },
      { source: '/photocraft/app/photocraft-web.js', headers: [{ key: 'Content-Type', value: 'text/javascript' }, revalidate] },
      { source: '/photocraft/app/parts.txt', headers: [{ key: 'Content-Type', value: 'text/plain; charset=utf-8' }, revalidate] },
      { source: '/photocraft/index.html', headers: [revalidate] },
      // AI tools (app/photo-editor/ai-tools.tsx): engines in public/ai, models in
      // public/ai-models. Names never change for a given file, so cache for a year;
      // a new model version gets a new file name.
      { source: '/ai/:path*', headers: [forever] },
      { source: '/ai/:file*.wasm', headers: [{ key: 'Content-Type', value: 'application/wasm' }] },
      { source: '/ai/:file*.mjs', headers: [{ key: 'Content-Type', value: 'text/javascript' }] },
      { source: '/ai-models/:path*', headers: [forever] },
    ];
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
