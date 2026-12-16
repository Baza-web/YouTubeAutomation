import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { isPhotoMimeType, looksLikePhoto, photoToClip, PHOTO_CLIP_SECONDS, PHOTO_Q } from './photo-to-clip.js';

const run = promisify(execFile);

test('photos are told apart from videos by their content', () => {
  assert.equal(looksLikePhoto(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), true);
  assert.equal(looksLikePhoto(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), true);
  assert.equal(looksLikePhoto(Buffer.from('RIFF0000WEBPVP8 ', 'latin1')), true);
  assert.equal(looksLikePhoto(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom0000', 'latin1')])), false); // an MP4
  assert.equal(isPhotoMimeType('image/jpeg'), true);
  assert.equal(isPhotoMimeType('image/heic'), false);
  assert.equal(isPhotoMimeType('video/mp4'), false);
  assert.match(PHOTO_Q, /image\/jpeg/);
});

test('a photo becomes a 7-second 9:16 clip with a sound track', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'photo-test-'));
  try {
    const ffmpeg = await resolveFfmpegPath();
    const png = join(dir, 'in.png');
    await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1200x900:rate=1', '-frames:v', '1', png]);
    const photo = await readFile(png);
    assert.equal(looksLikePhoto(photo), true);
    const clip = await photoToClip(photo);
    assert.ok(clip && clip.length > 10_000, 'made a clip');
    const out = join(dir, 'out.mp4');
    await writeFile(out, clip!);
    const probe = await run(ffmpeg, ['-hide_banner', '-i', out]).catch((err: { stderr: string }) => ({ stderr: err.stderr }));
    assert.match(probe.stderr, /1080x1920/);
    assert.match(probe.stderr, /Audio: aac/);
    assert.match(probe.stderr, new RegExp(`Duration: 00:00:0${PHOTO_CLIP_SECONDS}\\.`));
    // Something that is not a picture gives nothing back, rather than a broken clip.
    assert.equal(await photoToClip(Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5, 6, 7, 8, 9])), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
