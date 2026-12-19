import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priorGrid, weekendDays, hasFridaySaturdayWeekend } from './best-time-prior.js';
import { topHoursByWeekday } from './schedule-planner.js';

const best = (grid: number[][]) => {
  let top = { weekday: 0, hour: 0, score: -1 };
  grid.forEach((row, weekday) => row.forEach((score, hour) => { if (score > top.score) top = { weekday, hour, score }; }));
  return top;
};

test('general brands keep the published curve unchanged', () => {
  assert.deepEqual(priorGrid('YOUTUBE', { audience: 'GENERAL', timeZone: 'Asia/Colombo' }), priorGrid('YOUTUBE'));
});

test('kids YouTube follows the family day: no late nights, peak after nap time', () => {
  const grid = priorGrid('YOUTUBE', { audience: 'MADE_FOR_KIDS', timeZone: 'America/New_York' });
  const tuesday = grid[2]!;
  assert.ok(tuesday[22]! < 0.15, 'nothing late at night');
  assert.ok(tuesday[16]! > tuesday[13]!, 'after nap beats nap time');
  assert.ok(tuesday[8]! > tuesday[13]!, 'breakfast beats nap time');
  assert.equal(Math.max(...grid.flat()), 1);
});

test('kids: weekend mornings are stronger than weekday mornings', () => {
  const grid = priorGrid('YOUTUBE', { audience: 'MADE_FOR_KIDS', timeZone: 'America/New_York' });
  assert.ok(grid[6]![8]! > grid[3]![8]!);
});

test('Instagram and Facebook stay on parent habits for kids brands', () => {
  assert.deepEqual(priorGrid('INSTAGRAM', { audience: 'MADE_FOR_KIDS' }), priorGrid('INSTAGRAM'));
});

test('Friday-Saturday weekend: Saudi Thursday plays the part of a Western Friday', () => {
  assert.ok(hasFridaySaturdayWeekend('Asia/Riyadh'));
  assert.ok(!hasFridaySaturdayWeekend('Asia/Dubai'), 'UAE moved to Saturday-Sunday');
  assert.deepEqual(weekendDays('Asia/Riyadh'), [5, 6]);
  assert.deepEqual(weekendDays('Asia/Jakarta'), [6, 0]);
  const western = priorGrid('YOUTUBE', { audience: 'MADE_FOR_KIDS', timeZone: 'America/New_York' });
  const saudi = priorGrid('YOUTUBE', { audience: 'MADE_FOR_KIDS', timeZone: 'Asia/Riyadh' });
  assert.equal(best(western).weekday, 5, 'Friday is the best day in the West');
  assert.equal(best(saudi).weekday, 4, 'Thursday is the best day in Saudi Arabia');
  assert.ok(saudi[5]![9]! > saudi[0]![9]!, 'Friday morning is a weekend morning in Saudi Arabia');
});

test('the planner offers family-day hours for a kids channel', () => {
  const grid = priorGrid('YOUTUBE', { audience: 'MADE_FOR_KIDS', timeZone: 'Asia/Kolkata' });
  const hours = topHoursByWeekday(grid, 3, 3)[2]!.hours;
  assert.ok(hours.every((h) => h >= 6 && h <= 20), `hours ${hours}`);
});
