import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isYouTubeDailyLimit, nextYouTubeLimitReset } from './youtube-daily-limit.js';

test("recognises YouTube's daily upload limit, and nothing else", () => {
  const real =
    'YouTube upload did not return a video id: {"data":{"http_error":"429 Client Error: Too Many Requests","message":"Quota exceeded for quota metric \'Video Uploads\' and limit \'Video Uploads per day\' of service \'youtube.googleapis.com\'"}}';
  assert.equal(isYouTubeDailyLimit(real), true);
  assert.equal(isYouTubeDailyLimit('{"reason":"uploadLimitExceeded"}'), true);
  assert.equal(isYouTubeDailyLimit("Following fields are missing: {'videoFile.s3key'}"), false);
  assert.equal(isYouTubeDailyLimit('YouTube channel is not properly configured for video uploads'), false);
});

test('waits until just after midnight Pacific time (winter and summer)', () => {
  // 7 Dec 2026 07:10 UTC = 6 Dec 23:10 PST → reset 7 Dec 00:00 PST = 08:00 UTC.
  assert.equal(nextYouTubeLimitReset(new Date('2026-12-07T07:10:43Z')).toISOString(), '2026-12-07T08:15:00.000Z');
  // 7 Dec 2026 10:00 UTC = 02:00 PST → next reset 8 Dec 08:00 UTC.
  assert.equal(nextYouTubeLimitReset(new Date('2026-12-07T10:00:00Z')).toISOString(), '2026-12-08T08:15:00.000Z');
  // July: PDT (UTC-7) → midnight is 07:00 UTC.
  assert.equal(nextYouTubeLimitReset(new Date('2026-07-01T12:00:00Z')).toISOString(), '2026-07-02T07:15:00.000Z');
  // Clocks change overnight (8 Mar 2026 02:00 PST → PDT): midnight 8 Mar is still PST.
  assert.equal(nextYouTubeLimitReset(new Date('2026-03-07T20:00:00Z')).toISOString(), '2026-03-08T08:15:00.000Z');
  // Night of 8→9 Mar is PDT.
  assert.equal(nextYouTubeLimitReset(new Date('2026-03-08T20:00:00Z')).toISOString(), '2026-03-09T07:15:00.000Z');
});
