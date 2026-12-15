import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TIKTOK_HAND_POSTED,
  TIKTOK_HAND_STATUSES,
  TIKTOK_HAND_UNDONE,
  tiktokDownloadUrl,
  tiktokFileName,
  tiktokHandPostedAt,
} from '../app/tiktok-hand-mark';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 15, 10, minute));

test('no tick when the trail has nothing about TikTok', () => {
  assert.equal(tiktokHandPostedAt([{ action: 'Approved', createdAt: at(1) }]), null);
  assert.equal(tiktokHandPostedAt([]), null);
});

test('a tick shows the time it was set', () => {
  const postedAt = tiktokHandPostedAt([
    { action: 'Approved', createdAt: at(1) },
    { action: TIKTOK_HAND_POSTED, createdAt: at(5) },
  ]);
  assert.equal(postedAt?.toISOString(), at(5).toISOString());
});

test('undo takes the tick back, and ticking again sets it again', () => {
  const trail = [
    { action: TIKTOK_HAND_POSTED, createdAt: at(5) },
    { action: TIKTOK_HAND_UNDONE, createdAt: at(6) },
  ];
  assert.equal(tiktokHandPostedAt(trail), null);
  assert.equal(tiktokHandPostedAt([...trail, { action: TIKTOK_HAND_POSTED, createdAt: at(9) }])?.toISOString(), at(9).toISOString());
});

test('the newest line wins whatever order the trail arrives in', () => {
  const trail = [
    { action: TIKTOK_HAND_UNDONE, createdAt: at(6) },
    { action: TIKTOK_HAND_POSTED, createdAt: at(5) },
  ];
  assert.equal(tiktokHandPostedAt(trail), null);
});

test('only videos that passed approval can be ticked off', () => {
  assert.deepEqual(TIKTOK_HAND_STATUSES, ['APPROVED', 'PUBLISHED', 'FAILED']);
  for (const status of ['IDEA', 'SCRIPT_READY', 'RENDERED', 'PENDING_APPROVAL', 'REJECTED']) {
    assert.equal(TIKTOK_HAND_STATUSES.includes(status), false, status);
  }
});

test('file name is tidy and never empty', () => {
  assert.equal(tiktokFileName('POV: New Blue Sapphire Ring!! 💎'), 'pov-new-blue-sapphire-ring.mp4');
  assert.equal(tiktokFileName('💎💎'), 'video.mp4');
  assert.ok(tiktokFileName('a'.repeat(200)).length <= 64);
});

test('our stored videos are asked for as a download; other hosts are left alone', () => {
  const ours = tiktokDownloadUrl('https://abc123.public.blob.vercel-storage.com/drive-library/shop/clip.mp4');
  assert.deepEqual(ours, { url: 'https://abc123.public.blob.vercel-storage.com/drive-library/shop/clip.mp4?download=1', forced: true });
  const other = tiktokDownloadUrl('https://example.com/clip.mp4');
  assert.deepEqual(other, { url: 'https://example.com/clip.mp4', forced: false });
  // A look-alike host must not be treated as ours.
  assert.equal(tiktokDownloadUrl('https://public.blob.vercel-storage.com.evil.test/clip.mp4').forced, false);
  assert.equal(tiktokDownloadUrl('not a url').forced, false);
});
