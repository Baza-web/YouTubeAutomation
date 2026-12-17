import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { checkClipSound, decideClipSound, parseSoundProbe } from './clip-sound.js';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { automaticEditorState } from './library-music.js';

const run = promisify(execFile);

async function makeClip(ffmpeg: string, dir: string, name: string, audio: string[] | null, metadata: string[] = []) {
  const out = join(dir, `${name}.mp4`);
  await run(ffmpeg, [
    '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=3',
    ...(audio ?? []),
    ...metadata,
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...(audio ? ['-c:a', 'aac'] : []),
    out,
  ]);
  return readFile(out);
}

test('decisions: silent and raw camera clips get the song in place of their sound; finished edits keep theirs', () => {
  assert.deepEqual(
    [decideClipSound({ hasAudio: false, meanDb: null, flatness: null, camera: null })].map((d) => [d.kind, d.addSong, d.originalVolume]),
    [['silent', true, 0]],
  );
  const camera = decideClipSound({ hasAudio: true, meanDb: -46, flatness: 0.1, camera: 'Apple iPhone 17 Pro Max' });
  assert.equal(camera.kind, 'camera');
  assert.equal(camera.addSong, true);
  assert.equal(camera.originalVolume, 0);
  const noise = decideClipSound({ hasAudio: true, meanDb: -40, flatness: 0.12, camera: null });
  assert.equal(noise.kind, 'noise');
  assert.equal(noise.addSong, true);
  const finished = decideClipSound({ hasAudio: true, meanDb: -18, flatness: 0.03, camera: null });
  assert.equal(finished.kind, 'finished');
  assert.equal(finished.addSong, false);
  assert.equal(finished.originalVolume, 1);
  // A loud, noisy-sounding track with no camera tags is treated as a real soundtrack.
  assert.equal(decideClipSound({ hasAudio: true, meanDb: -15, flatness: 0.2, camera: null }).addSong, false);
});

test('reads the camera tags ffmpeg prints, and ignores the output section', () => {
  const stderr = `Input #0, mov,mp4, from 'clip':
  Metadata:
    com.apple.quicktime.make: Apple
    com.apple.quicktime.model: iPhone 17 Pro Max
  Stream #0:0[0x1](und): Video: hevc
  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo
  Stream #0:2[0x3](und): Audio: none (apac / 0x63617061)
Stream mapping:
[Parsed_volumedetect_0 @ 0x1] mean_volume: -46.4 dB`;
  assert.deepEqual(parseSoundProbe(stderr), { hasAudio: true, meanDb: -46.4, camera: 'Apple iPhone 17 Pro Max' });
  const noAudio = parseSoundProbe(`Input #0\n  Stream #0:0: Video: h264\nOutput #0, null\n  Stream #0:0: Audio: pcm`);
  assert.equal(noAudio.hasAudio, false);
  assert.equal(parseSoundProbe(`Input #0\n    com.android.version: 14\n  Stream #0:1: Audio: aac`).camera, 'an Android phone');
});

test('real files: silent, phone-tagged room noise, quiet hiss, and a finished music track', async () => {
  const ffmpeg = await resolveFfmpegPath();
  const dir = await mkdtemp(join(tmpdir(), 'clip-sound-test-'));
  try {
    const silent = await makeClip(ffmpeg, dir, 'silent', null);
    const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3,volume=0.5'];
    const hiss = ['-f', 'lavfi', '-i', 'anoisesrc=d=3:c=pink:a=0.04'];
    const phone = await makeClip(ffmpeg, dir, 'phone', hiss, ['-metadata', 'com.apple.quicktime.make=Apple', '-metadata', 'com.apple.quicktime.model=iPhone 17 Pro Max', '-movflags', 'use_metadata_tags']);
    const quietHiss = await makeClip(ffmpeg, dir, 'hiss', hiss);
    const music = await makeClip(ffmpeg, dir, 'music', tone);

    const results = await Promise.all([silent, phone, quietHiss, music].map((bytes) => checkClipSound(ffmpeg, bytes)));
    assert.deepEqual(
      results.map((r) => r.decision.kind),
      ['silent', 'camera', 'noise', 'finished'],
      JSON.stringify(results.map((r) => r.facts)),
    );
    assert.deepEqual(results.map((r) => r.decision.addSong), [true, true, true, false]);
    // A file ffmpeg cannot read keeps its own sound rather than getting a song on top.
    const broken = await checkClipSound(ffmpeg, Buffer.from('not a video'));
    assert.equal(broken.decision.addSong, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the editor opens a replaced-sound video with the clip\u2019s own sound muted', () => {
  const state = JSON.parse(automaticEditorState({ trackId: 't', trackName: 's', bytes: Buffer.alloc(0), extension: 'mp3' }, 0));
  assert.equal(state.originalVolume, 0);
  assert.equal(JSON.parse(automaticEditorState(null)).originalVolume, 1);
});
