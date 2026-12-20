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
  // @hyperframes/producer (motion videos) reads its own runtime and worker
  // files from disk and spawns Chrome, and @sparticuz/chromium-min unpacks
  // Chrome into /tmp; both must stay real node_modules packages.
  serverExternalPackages: ['@prisma/client', 'ffmpeg-static', 'text2wav', '@hyperframes/producer', '@sparticuz/chromium-min', '@ffprobe-installer/linux-x64'],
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
    // The reach agent (app/api/cron/reach/route.ts) pulls the opening frames out of each waiting video.
    '/api/cron/reach': ['../../node_modules/ffmpeg-static/**'],
    '/api/cron/drive-sync': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../api/assets/fonts/**',
    ],
    // The niche agent (app/api/cron/niche-agent/route.ts) pulls stills out
    // of every clip it judges and loads matching clips (the same polish
    // step as drive-sync), so it needs the same files on disk.
    // Motion videos (app/api/motion-video/route.ts): ffmpeg for the encode
    // and sound mix, ffprobe for HyperFrames' check of the finished file, TTS for the voice, the bundled OFL fonts, and
    // HyperFrames' runtime/worker files, which it loads from disk. Chrome
    // itself is not bundled (it would push the function past Vercel's
    // 250 MB limit): @sparticuz/chromium-min downloads it into /tmp.
    '/api/motion-video': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../../node_modules/text2wav/**',
      '../../node_modules/@hyperframes/**',
      '../../node_modules/@ffprobe-installer/linux-x64/**',
      '../api/assets/motion-fonts/**',
    ],
    // AI Studio's Reshuffle makes its follow-up videos in these two routes
    // (app/api/drive-library/refill and app/api/cron/reshuffle-fill), and
    // Human Studio's refill polishes clips there. Both were missing from
    // this map when Reshuffle shipped, so their functions had no ffmpeg
    // binary and no speech data: a video made there would have come out
    // as the mock renderer's placeholder path instead of a real file.
    '/api/drive-library/refill': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../../node_modules/text2wav/**',
      '../api/assets/fonts/**',
    ],
    '/api/cron/reshuffle-fill': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/@vercel/blob/**',
      '../../node_modules/text2wav/**',
      '../api/assets/fonts/**',
    ],
    // Owner-only render check (app/api/render-check/route.ts): makes one
    // sample AI Studio video and returns the file, storing nothing.
    '/api/render-check': [
      '../../node_modules/ffmpeg-static/**',
      '../../node_modules/text2wav/**',
      '../api/assets/fonts/**',
    ],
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
