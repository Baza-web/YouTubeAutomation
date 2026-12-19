import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSchedule } from './schedule-planner.js';
import { priorGrid } from './best-time-prior.js';
import { localParts } from './time-zone.js';

const zone = 'America/New_York';
const grid = priorGrid('YOUTUBE', { audience: 'MADE_FOR_KIDS', timeZone: zone });
const now = new Date('2026-12-19T12:00:00Z');
// Ten videos all asking for the same morning.
const items = Array.from({ length: 10 }, (_, i) => ({ id: `v${i}`, scheduledFor: new Date('2026-12-20T15:00:00Z') }));
const day = (d: Date) => { const p = localParts(d, zone); return `${p.year}-${p.month}-${p.day}`; };

test('with no daily limit, several videos can share a day', () => {
  const out = planSchedule({ now, timeZone: zone, grid, minGapHours: 3, taken: [], items });
  assert.ok(new Set(out.map((r) => day(r.to))).size < out.length);
});

test('one a day puts every video on its own day', () => {
  const out = planSchedule({ now, timeZone: zone, grid, minGapHours: 3, maxPerDay: 1, taken: [], items });
  assert.equal(out.filter((r) => r.reason === 'NO_SLOT').length, 0);
  assert.equal(new Set(out.map((r) => day(r.to))).size, out.length);
});

test('one a day respects a video already on that day', () => {
  const taken = [new Date('2026-12-20T21:00:00Z')];
  const out = planSchedule({ now, timeZone: zone, grid, minGapHours: 3, maxPerDay: 1, taken, items: items.slice(0, 1) });
  assert.notEqual(day(out[0]!.to), day(taken[0]!));
});
