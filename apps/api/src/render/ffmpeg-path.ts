import { chmod } from 'node:fs/promises';

/**
 * Shared by FfmpegVideoRenderer (video encode) and edge-tts-speech (mp3->wav
 * convert) — both need the same bundled ffmpeg binary, resolved the same way.
 */
export async function resolveFfmpegPath(): Promise<string> {
  try {
    const mod = await import('ffmpeg-static');
    const path = (mod as { default?: unknown }).default ?? mod;
    if (typeof path === 'string' && path.length > 0) {
      // Serverless packaging (Vercel's file tracing included this binary
      // via outputFileTracingIncludes) doesn't reliably preserve the
      // executable bit from node_modules, which makes execFile fail with
      // EACCES even though the file is right there. Cheap and safe to
      // force on every cold start; a failure here (e.g. read-only mount)
      // is ignored and the exec attempt below surfaces the real error.
      try {
        await chmod(path, 0o755);
      } catch {
        // ignore — see comment above
      }
      return path;
    }
  } catch {
    // ffmpeg-static not installed in this environment (e.g. a lean CLI
    // checkout) — fall back to whatever "ffmpeg" the system PATH has.
  }
  return 'ffmpeg';
}
