import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FfmpegVideoRenderer, planSegments } from './ffmpeg-video-renderer.js';
import { clipFit, fetchStockFootageSet, footageQueries, keywordsFrom, parseFootageLine } from './pixabay-footage.js';

const run = promisify(execFile);

// Stand-in for Pixabay: each search phrase has its own solid-colour clip,
// so a frame's colour says which clip is on screen. No network is used.
const COLOURS: Record<string, string> = { sapphire: 'blue', workbench: 'red', gemstone: 'green', sparkle: 'yellow', topic: 'purple', ring: 'white' };
const clipBytes: Record<string, Buffer> = {};
let dir = '';
let searches: string[] = [];
let failDownloads = new Set<string>();
let emptySearches = new Set<string>();
let extraTags: Record<string, string> = {};
const realFetch = globalThis.fetch;

function colourOf(query: string): string {
  const hit = Object.keys(COLOURS).find((k) => query.includes(k));
  return hit ?? 'topic';
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'footage-test-'));
  for (const [name, colour] of Object.entries(COLOURS)) {
    const out = join(dir, `${name}.mp4`);
    // 4 s landscape clips, like Pixabay's — shorter than some shots, so looping is exercised too.
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=640x360:r=30:d=4`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
    clipBytes[name] = await readFile(out);
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://pixabay.com/api/videos/')) {
      const q = new URL(url).searchParams.get('q') ?? '';
      searches.push(q);
      assert.equal(new URL(url).searchParams.get('safesearch'), 'true');
      if (emptySearches.has(q)) return new Response(JSON.stringify({ hits: [] }), { status: 200 });
      const name = colourOf(q);
      const hits = [1, 2].map((n) => ({
        id: `${name}-${n}`,
        duration: 4,
        tags: extraTags[q] ?? `${q.toLowerCase().split(' ').join(', ')}, test`,
        videos: { medium: { url: `https://cdn.pixabay.com/test/${name}.mp4?n=${n}`, width: 1280, height: 720, size: clipBytes[name].length } },
      }));
      return new Response(JSON.stringify({ hits }), { status: 200 });
    }
    if (url.startsWith('https://cdn.pixabay.com/test/')) {
      const name = url.split('/').pop()!.split('.')[0];
      if (failDownloads.has(name)) return new Response('gone', { status: 404 });
      return new Response(new Uint8Array(clipBytes[name]), { status: 200 });
    }
    return realFetch(input as never, init);
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  delete process.env.PIXABAY_API_KEY;
  await rm(dir, { recursive: true, force: true });
});

function reset() {
  searches = [];
  failDownloads = new Set();
  emptySearches = new Set();
  extraTags = {};
  process.env.PIXABAY_API_KEY = 'test-key';
}

test('picks filmable words out of a spoken line', () => {
  assert.equal(keywordsFrom('Did you know sapphires come in every colour?'), 'sapphires colour');
  assert.equal(keywordsFrom('Follow for more!'), '');
});

test('reads the FOOTAGE line and ignores scripts without one', () => {
  const script = 'HOOK: Hi\nFOOTAGE: Blue Sapphire Ring, jeweler\'s workbench; raw gemstone | "sparkle macro"\nCTA: Follow';
  assert.deepEqual(parseFootageLine(script), ['blue sapphire ring', 'jeweler s workbench', 'raw gemstone', 'sparkle macro']);
  assert.deepEqual(parseFootageLine('HOOK: Hi\nCTA: Follow'), []);
});

test('one search phrase per card: from the FOOTAGE line in order, or from the words spoken', () => {
  const cards = [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }];
  assert.deepEqual(footageQueries(cards, 'Topic here', 'FOOTAGE: one thing, two thing'), ['one thing', 'one thing', 'two thing', 'two thing']);
  const spoken = footageQueries(
    [{ text: 'Sapphires hide a secret', kind: 'hook' }, { text: 'Follow for more', kind: 'cta' }],
    'Hidden gem colours',
    'no footage line',
  );
  assert.deepEqual(spoken, ['sapphires hide', 'Hidden gem colours']);
});

test('shots follow the voice, never sit longer than 5 s, and add up to the whole video', () => {
  const timings = [{ start: 0, end: 3 }, { start: 3.4, end: 15 }, { start: 15.3, end: 18 }];
  const segs = planSegments(timings, 20, [0, 1, 2], [4, 30, 0]);
  const total = segs.reduce((sum, s) => sum + s.seconds, 0);
  assert.ok(Math.abs(total - 20) < 1e-6, `total ${total}`);
  assert.ok(segs.every((s) => s.seconds <= 5 + 1e-6));
  assert.deepEqual(segs.map((s) => s.clip), [0, 1, 1, 1, 2]);
  // The long card's three shots move forward through clip 1 instead of replaying its start.
  const second = segs.filter((s) => s.clip === 1);
  assert.ok(second[1].offset > second[0].offset && second[2].offset > second[1].offset);
});

test('a clip that would run past its end starts again from its beginning', () => {
  const segs = planSegments([{ start: 0, end: 9 }], 9, [0], [6]);
  assert.deepEqual(segs.map((s) => s.offset), [0, 0]);
});

test('no key: no footage and no searches', async () => {
  reset();
  delete process.env.PIXABAY_API_KEY;
  assert.equal(await fetchStockFootageSet(['sapphire'], 'topic'), null);
  assert.equal(searches.length, 0);
});

test('a different clip for each phrase; repeated phrases share one', async () => {
  reset();
  const set = await fetchStockFootageSet(['sapphire', 'workbench', 'sapphire', 'gemstone'], 'topic');
  assert.ok(set);
  assert.equal(set.clips.length, 3);
  assert.deepEqual(set.clipForQuery, [0, 1, 0, 2]);
  assert.deepEqual(set.clips.map((c) => c.seconds), [4, 4, 4]);
});

// Tags copied from what the live library really returned on 2026-12-16.
const GEM_VIDEO = ['sapphires', 'blue', 'sapphire', 'ring', 'jeweler', 'workbench', 'raw', 'gemstone', 'colorful', 'gemstones', 'diamond', 'hand'];
const PASTA = 'cook, meal, food, carbohydrates, raw, nourishment, dough, flour, baked goods, pasta, pasta machine';
const GEM = 'diamond, gemstone, jewel, precious stone, falling, floating, tumbling, rotation, sparkle, brilliance, luxury, wealth';
const PLANE = 'scale model, Arado Ar 196, seaplane, floatplane, aircraft, model airplane, aviation, hobby, modelmaking, workbench, blueprint';
const RING = 'ring, jewelry, hand, finger, try-on, blue gemstone, gemstone, luxury, jewelry store, display, gold, silver, engagement ring';
const PIG = 'pig, piglet, cartoon, 3D-animation, animal, pink, waving, basket, bread, pastry, croissant, cinnamon-roll, bakery';
const WAVE = 'wave, sea, ocean, rock, shoreline, coast, splash, seafoam, surf, sunset, golden-hour, seascape, water, breaking-wave, rolling-wave';

test('clips are judged by their own tags: the pasta, the model aeroplane and the cartoon pig are turned down', () => {
  assert.equal(clipFit(PASTA, 'raw gemstone', GEM_VIDEO).ok, false);
  assert.equal(clipFit(GEM, 'raw gemstone', GEM_VIDEO).ok, true);
  assert.equal(clipFit(PLANE, 'jeweler workbench', GEM_VIDEO).ok, false);
  assert.equal(clipFit(RING, 'jeweler workbench', GEM_VIDEO).ok, true);
  assert.ok(clipFit(RING, 'jeweler workbench', GEM_VIDEO).score > clipFit(PLANE, 'jeweler workbench', GEM_VIDEO).score);
  const ocean = ['ocean', 'waves', 'sunrise', 'wakes', 'roll', 'sunlight', 'spills', 'awake'];
  assert.equal(clipFit(PIG, 'waves roll', ocean).ok, false);
  assert.equal(clipFit(WAVE, 'waves roll', ocean).ok, true);
});

test('a search that returns only unrelated clips gives that phrase no clip of its own', async () => {
  reset();
  extraTags['jeweler workbench'] = PLANE;
  const set = await fetchStockFootageSet(['sapphire ring', 'jeweler workbench', 'raw gemstone'], 'topic');
  assert.ok(set);
  assert.equal(set.clips.length, 2);
  assert.ok(set.clips.every((c) => !c.tags.includes('aircraft')));
  // Its part of the video keeps showing the clip before it.
  assert.deepEqual(set.clipForQuery, [0, 0, 1]);
});

test('a phrase whose own search is poor takes a fitting clip another phrase found', async () => {
  reset();
  extraTags['jeweler workbench'] = PLANE;
  extraTags['diamond ring hand'] = RING;
  const set = await fetchStockFootageSet(['jeweler workbench', 'diamond ring hand'], 'topic');
  assert.ok(set);
  assert.equal(set.clips.length, 2);
  assert.ok(set.clips[0].tags.startsWith('ring, jewelry'), set.clips[0].tags);
  assert.equal(set.clips[0].query, 'jeweler workbench');
});

test('a phrase that finds nothing keeps showing the clip before it', async () => {
  reset();
  emptySearches.add('nothing here');
  const set = await fetchStockFootageSet(['sapphire', 'nothing here'], 'topic');
  assert.ok(set);
  assert.equal(set.clips.length, 1);
  assert.deepEqual(set.clipForQuery, [0, 0]);
});

test('if no clip fits any phrase, one plain topic clip is still used', async () => {
  reset();
  extraTags['sapphire'] = PASTA;
  extraTags['workbench'] = PIG;
  const set = await fetchStockFootageSet(['sapphire', 'workbench'], 'topic');
  assert.ok(set);
  assert.equal(set.clips.length, 1);
  assert.ok(set.clips[0].bytes.equals(clipBytes.topic));
});

test('a failed download is skipped and its part shows the clip before it', async () => {
  reset();
  failDownloads.add('workbench');
  const set = await fetchStockFootageSet(['sapphire', 'workbench', 'gemstone'], 'topic');
  assert.ok(set);
  assert.equal(set.clips.length, 2);
  assert.deepEqual(set.clipForQuery, [0, 0, 1]);
});

test('everything failing gives no footage, not an error', async () => {
  reset();
  for (const name of Object.keys(COLOURS)) failDownloads.add(name);
  assert.equal(await fetchStockFootageSet(['sapphire', 'workbench'], 'topic'), null);
});

test('at most six clips are fetched for one video', async () => {
  reset();
  const set = await fetchStockFootageSet(['sapphire', 'workbench', 'gemstone', 'sparkle', 'ring', 'q6 topic', 'q7 topic', 'q8 topic'], 'topic');
  assert.ok(set);
  assert.ok(set.clips.length <= 6);
  assert.equal(set.clipForQuery.length, 8);
});

const SCRIPT = [
  '[Jewellery] "Sapphires are not always blue"',
  '',
  'HOOK (0-3s): Sapphires are not always blue.',
  'SETUP: On the bench, a cutter turns a rough stone under the lamp and it flashes pink.',
  'TURN: The same mineral makes every colour except red. Red ones are called rubies.',
  'ENDING: So that blue ring is only one face of the stone.',
  'SOUND: soft room tone, a tap of metal, music drops before the turn.',
  'CTA: Follow for more gem secrets.',
  'FOOTAGE: sapphire ring, jeweler workbench, raw gemstone, sparkle macro, ring hand',
].join('\n');

async function frameColour(file: string, at: number): Promise<[number, number, number]> {
  const { stdout } = await run(
    'ffmpeg',
    ['-v', 'error', '-ss', at.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'crop=60:60:20:20,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer' },
  );
  return [stdout[0], stdout[1], stdout[2]];
}

async function probeSeconds(file: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(String(stdout).trim());
}

test('a real render cuts several different clips together under the voice', { timeout: 240_000 }, async () => {
  reset();
  const { bytes, info } = await new FfmpegVideoRenderer().renderToBytes(SCRIPT, 'test-brand', 'elegant-jewel', 'Sapphires are not always blue');
  assert.equal(info.background, 'stock-clips');
  assert.equal(info.clips, 5);
  assert.ok(info.segments >= 5, `segments ${info.segments}`);
  assert.deepEqual(info.queries, ['sapphire ring', 'jeweler workbench', 'raw gemstone', 'sparkle macro', 'ring hand']);
  const out = join(dir, 'multi.mp4');
  await writeFile(out, bytes);
  const seconds = await probeSeconds(out);
  assert.ok(Math.abs(seconds - info.seconds) < 0.6, `file ${seconds}s vs planned ${info.seconds}s`);
  // The corner of the frame (clear of captions) is blue at the start and a different colour later on.
  const first = await frameColour(out, 0.5);
  assert.ok(first[2] > 150 && first[0] < 90, `first shot should be the blue clip, got ${first}`);
  const seen = new Set<string>();
  for (let t = 0.5; t < info.seconds - 0.5; t += 1) {
    const [r, g, b] = await frameColour(out, t);
    seen.add([r, g, b].map((v) => (v > 128 ? 1 : 0)).join(''));
  }
  assert.ok(seen.size >= 4, `expected at least 4 different clips on screen, saw ${seen.size}`);
  // The picture reaches the very end (no black tail).
  const last = await frameColour(out, info.seconds - 0.3);
  assert.ok(last[0] + last[1] + last[2] > 120, `last frame is black: ${last}`);
});

test('without a key the video is still made, on the plain animated background', { timeout: 240_000 }, async () => {
  reset();
  delete process.env.PIXABAY_API_KEY;
  const { bytes, info } = await new FfmpegVideoRenderer().renderToBytes(SCRIPT, 'test-brand', null, 'Sapphires');
  assert.equal(info.background, 'gradient');
  assert.equal(info.clips, 0);
  assert.ok(bytes.length > 20_000);
});

test('a brand\'s own Drive clip still wins over stock footage', { timeout: 240_000 }, async () => {
  reset();
  const { info } = await new FfmpegVideoRenderer().renderToBytes(SCRIPT, 'test-brand', null, 'Sapphires', false, clipBytes.ring);
  assert.equal(info.background, 'drive-clip');
  assert.equal(searches.length, 0);
});
