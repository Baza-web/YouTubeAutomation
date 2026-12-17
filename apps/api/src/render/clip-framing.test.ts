import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFramingFilter, isPlainFraming, layoutClipInFrame, type ClipFraming } from './clip-framing.js';
import { polishDriveClip } from './drive-clip-polish.js';
import { resolveFfmpegPath } from './ffmpeg-path.js';

const run = promisify(execFile);

const centred: ClipFraming = { frame: '9:16', zoom: 1, offsetX: 0, offsetY: 0, background: 'blur' };

test('a square clip fits across a 9:16 frame, centred, with blurred space above and below', () => {
  const box = layoutClipInFrame({ width: 2160, height: 2160 }, { width: 1080, height: 1920 }, centred);
  assert.deepEqual(box, { width: 1080, height: 1080, left: 0, top: 420 });
  const filter = buildFramingFilter({ width: 2160, height: 2160 }, { width: 1080, height: 1920 }, centred);
  assert.match(filter, /boxblur/);
  assert.match(filter, /overlay=0:420\[framed\]$/);
});

test('zoomed in to fill, only the part that shows is cut out — no background needed', () => {
  const fill = { ...centred, zoom: 1920 / 1080 };
  const filter = buildFramingFilter({ width: 2160, height: 2160 }, { width: 1080, height: 1920 }, fill);
  assert.doesNotMatch(filter, /overlay|boxblur/);
  // 2160 tall source → 1920 canvas: the visible width is 1080/1920 of the source = 1215 px, centred.
  assert.match(filter, /^\[0:v\]crop=1215:2160:472:0,scale=1080:1920,setsar=1\[framed\]$/);
});

test('moved off centre and black background', () => {
  const moved: ClipFraming = { frame: '1:1', zoom: 0.5, offsetX: 0.25, offsetY: -0.25, background: 'black' };
  const box = layoutClipInFrame({ width: 1920, height: 1080 }, { width: 1080, height: 1080 }, moved);
  assert.equal(Math.round(box.left), 540);
  const filter = buildFramingFilter({ width: 1920, height: 1080 }, { width: 1080, height: 1080 }, moved);
  assert.match(filter, /drawbox=.*color=black/);
  assert.match(filter, /overlay=540:\d+\[framed\]$/);
});

test('the untouched editor setting keeps the old plain path', () => {
  assert.equal(isPlainFraming(undefined), true);
  assert.equal(isPlainFraming({ frame: 'original', zoom: 1, offsetX: 0, offsetY: 0, background: 'blur' }), true);
  assert.equal(isPlainFraming({ frame: 'original', zoom: 1.2, offsetX: 0, offsetY: 0, background: 'blur' }), false);
  assert.equal(isPlainFraming(centred), false);
});

test('a real render comes out tall 1080x1920 with the text on it', async () => {
  const ffmpeg = await resolveFfmpegPath();
  const dir = await mkdtemp(join(tmpdir(), 'framing-test-'));
  try {
    const input = join(dir, 'in.mp4');
    await run(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x640:rate=30:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', input,
    ]);
    const { bytes } = await polishDriveClip(await readFile(input), null, 'Look closer', false, undefined, {
      strict: true,
      framing: { frame: '9:16', zoom: 1.4, offsetX: 0.05, offsetY: 0, background: 'blur' },
    });
    const output = join(dir, 'out.mp4');
    await writeFile(output, bytes);
    const probe = await run(ffmpeg, ['-i', output]).catch((err: { stderr?: string }) => ({ stderr: err.stderr ?? '' }));
    assert.match(probe.stderr, /1080x1920/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
