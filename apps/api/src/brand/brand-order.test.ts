import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brandOrderUpdates } from './brand-order.js';

test('places the owner\'s brands in the order given', () => {
  assert.deepEqual(brandOrderUpdates(['a', 'b', 'c'], ['c', 'a']), {
    updates: [
      { id: 'c', sortOrder: 0 },
      { id: 'a', sortOrder: 1 },
    ],
  });
});

test('refuses a brand that belongs to someone else, and changes nothing', () => {
  assert.deepEqual(brandOrderUpdates(['a', 'b'], ['a', 'x']), { error: 'Brand not found' });
});

test('refuses repeats, empty lists and non-text ids', () => {
  assert.ok('error' in brandOrderUpdates(['a', 'b'], ['a', 'a']));
  assert.ok('error' in brandOrderUpdates(['a'], []));
  assert.ok('error' in brandOrderUpdates(['a'], [1 as unknown]));
});
