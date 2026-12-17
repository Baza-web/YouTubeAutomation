import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { buildJoinFilter, keptParts } from './clip-parts.js';
import { polishDriveClip } from './drive-clip-polish.js';
import { resolveFfmpegPath } from './ffmpeg-path.js';

test('deleted parts leave the rest in order', () => {
  assert.deepEqual(keptParts(0, 10, []), [{ start: 0, end: 10 }]);
  assert.deepEqual(keptParts(0, 10, [{ start: 6, end: 8 }, { start: 2, end: 3 }]), [
    { start: 0, end: 2 },
    { start: 3, end: 6 },
    { start: 8, end: 10 },
  ]);
  // Overlapping cuts and cuts outside the trim are fine.
  assert.deepEqual(keptParts(1, 9, [{ start: 0, end: 2 }, { start: 1.5, end: 4 }, { start: 8.5, end: 12 }]), [{ start: 4, end: 8.5 }]);
  assert.deepEqual(keptParts(0, 5, [{ start: 0, end: 5 }]), []);
  assert.match(buildJoinFilter([{ start: 0, end: 1 }, { start: 2, end: 3 }], true), /concat=n=2:v=1:a=1\[cv\]\[ca\]$/);
});

function durationOf(ff: string, bytes: Buffer): number {
  let stderr = '';
  try {
    execFileSync(ff, ['-hide_banner', '-i', 'pipe:0'], { input: bytes, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    stderr = String((err as { stderr?: Buffer }).stderr ?? '');
  }
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN;
}

test('a clip with two parts deleted and a picture on top renders', { timeout: 120000 }, async () => {
  const ff = await resolveFfmpegPath();
  const clip = execFileSync(
    ff,
    ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x568:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-pix_fmt', 'yuv420p', '-shortest', '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov', 'pipe:1'],
    { maxBuffer: 1 << 26 },
  );
  const red = execFileSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=100x100', '-frames:v', '1', '-f', 'image2', '-c:v', 'png', 'pipe:1'], { maxBuffer: 1 << 24 });
  const result = await polishDriveClip(clip, null, '', false, undefined, {
    strict: true,
    maxSeconds: 180,
    cuts: [{ start: 1, end: 2 }, { start: 3, end: 4 }],
    overlay: { bytes: red, extension: 'png', kind: 'image', x: 0.5, y: 0.5, width: 0.5, start: 0, end: null },
  });
  const seconds = durationOf(ff, result.bytes);
  assert.ok(seconds > 3.7 && seconds < 4.3, `kept about 4 s, got ${seconds}`);
  // The middle of the frame is the red picture.
  const pixel = execFileSync(ff, ['-v', 'error', '-ss', '1', '-i', 'pipe:0', '-frames:v', '1', '-vf', 'crop=2:2:iw/2:ih/2,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: result.bytes });
  assert.ok(pixel[0] > 200 && pixel[1] < 60 && pixel[2] < 60, `centre is red, got ${[...pixel]}`);
});

test('cuts, a video on top, a new shape, colour, text and the song all work together', { timeout: 180000 }, async () => {
  const ff = await resolveFfmpegPath();
  const clip = execFileSync(
    ff,
    ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=480x480:rate=30:duration=8', '-f', 'lavfi', '-i', 'anoisesrc=amplitude=0.2:duration=8',
      '-pix_fmt', 'yuv420p', '-shortest', '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov', 'pipe:1'],
    { maxBuffer: 1 << 26 },
  );
  const small = execFileSync(
    ff,
    ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=160x90:rate=30:duration=2', '-pix_fmt', 'yuv420p', '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov', 'pipe:1'],
    { maxBuffer: 1 << 26 },
  );
  const result = await polishDriveClip(clip, null, 'Hello', true, { startSeconds: 1, endSeconds: 7 }, {
    strict: true,
    maxSeconds: 180,
    framing: { frame: '9:16', zoom: 1, offsetX: 0, offsetY: 0, background: 'blur' },
    color: { brightness: 0.1, saturation: 0.2 },
    cuts: [{ start: 2, end: 3 }],
    overlay: { bytes: small, extension: 'mp4', kind: 'video', x: 0.3, y: 0.2, width: 0.3, start: 1, end: 3 },
  });
  const seconds = durationOf(ff, result.bytes);
  assert.ok(seconds > 4.6 && seconds < 5.4, `kept about 5 s, got ${seconds}`);
});
