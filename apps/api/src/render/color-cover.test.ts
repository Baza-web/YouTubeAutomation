import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { buildColorFilter, suggestColorFromPixels, warmthMultipliers } from './color-grade.js';
import { coverFromVideo } from './cover-photo.js';
import { setFacebookVideoThumbnail } from '../integration/facebook-video-thumbnail.js';
import { resolveFfmpegPath } from './ffmpeg-path.js';

test('no colour change means no colour filter', () => {
  assert.equal(buildColorFilter({}), '');
  assert.equal(buildColorFilter({ brightness: 0, contrast: 0, saturation: 0, warmth: 0, sharpen: 0 }), '');
});

test('colour settings become the same sums the editor preview uses', () => {
  const f = buildColorFilter({ brightness: 0.1, contrast: 0.2, saturation: -1, warmth: 0.5, sharpen: 0.5 });
  assert.match(f, /lutrgb=r='clip\(\(clip\(val\*1\.1,0,255\)-127\.5\)\*1\.2\+127\.5,0,255\)'/);
  // saturate(0) = black and white: every row is the luminance weights.
  assert.match(f, /colorchannelmixer=rr=0\.213:rg=0\.715:rb=0\.072:gr=0\.213:gg=0\.715:gb=0\.072:br=0\.213:bg=0\.715:bb=0\.072/);
  assert.match(f, /colorchannelmixer=rr=1:gg=0\.97:bb=0\.91/);
  assert.match(f, /unsharp=5:5:0\.6:5:5:0,$/);
  assert.deepEqual(warmthMultipliers(-1), [0.82, 0.94, 1]);
});

test('touch-up leaves a well-exposed picture mostly alone and lifts a dull one', () => {
  const make = (fn: (i: number) => [number, number, number]) => {
    const buf = Buffer.alloc(64 * 64 * 3);
    for (let i = 0; i < 64 * 64; i++) buf.set(fn(i), i * 3);
    return buf;
  };
  const good = suggestColorFromPixels(make((i) => { const v = Math.round((i / 4095) * 255); return [v, v, Math.round(v * 0.97)]; }));
  assert.equal(good.color.brightness, 0);
  const dull = suggestColorFromPixels(make((i) => { const v = 40 + Math.round((i / 4095) * 100); return [v - 10, v, v + 15]; }));
  assert.ok(dull.color.brightness > 0.1, 'brightens dull footage');
  assert.ok(dull.color.contrast > 0.1, 'adds contrast to flat footage');
  assert.ok(dull.color.warmth > 0, 'takes out a blue tint');
});

test('a cover is cut from the finished video as a small JPEG', async () => {
  const ff = await resolveFfmpegPath();
  const video = execFileSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=360x640:rate=30:duration=2', '-pix_fmt', 'yuv420p', '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov', 'pipe:1'], { maxBuffer: 1 << 26 });
  const jpg = await coverFromVideo(ff, video, 1);
  assert.equal(jpg[0], 0xff);
  assert.equal(jpg[1], 0xd8);
  assert.ok(jpg.length < 2 * 1024 * 1024);
});

test('Facebook thumbnail: retried while processing, never throws, sign-in value stays out of messages', async () => {
  const calls: string[] = [];
  let n = 0;
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    if (String(url).startsWith('https://blob.example/')) return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200 });
    n++;
    assert.equal((init?.headers as Record<string, string>).Authorization, 'OAuth EAAsecrettokenvalue123456789012345');
    if (n < 2) return new Response(JSON.stringify({ error: { message: 'Video is still processing EAAsecrettokenvalue123456789012345' } }), { status: 400 });
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  }) as typeof fetch;
  const ok = await setFacebookVideoThumbnail(
    { videoId: '1234567890', pageToken: 'EAAsecrettokenvalue123456789012345', coverUrl: 'https://blob.example/c.jpg' },
    { fetch: fakeFetch, sleep: async () => {} },
  );
  assert.deepEqual(ok, { ok: true });
  assert.ok(calls.some((u) => u.endsWith('/1234567890/thumbnails')));

  const fail = await setFacebookVideoThumbnail(
    { videoId: '1234567890', pageToken: 'EAAsecrettokenvalue123456789012345', coverUrl: 'https://blob.example/c.jpg' },
    { fetch: (async (url: string) => String(url).startsWith('https://blob.example/') ? new Response('x') : new Response(JSON.stringify({ error: { message: 'No EAAsecrettokenvalue123456789012345' } }), { status: 400 })) as typeof fetch, sleep: async () => {}, attempts: 2 },
  );
  assert.equal(fail.ok, false);
  assert.ok(!String(fail.message).includes('EAAsecret'));
});
