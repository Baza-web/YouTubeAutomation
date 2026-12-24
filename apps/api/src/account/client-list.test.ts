import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, mock, test } from 'node:test';
import { forgetClientListAnswers, mayUseContentEngine } from './client-list.js';
import { HOUSE_ACCOUNT_EMAIL } from './house-account.js';

const acme = { id: 'acc1', name: 'Acme', email: null };
let asked: { body: { account: string; name: string }; key?: string; path?: string }[] = [];
let answer: { status: number; body: string; to?: string } = { status: 200, body: '{"allowed":true}' };

const server = createServer(async (req: IncomingMessage, res) => {
  let body = '';
  for await (const part of req) body += part;
  asked.push({ body: body ? JSON.parse(body) : null, key: req.headers.authorization, path: req.url });
  res.writeHead(answer.status, { 'Content-Type': 'application/json', ...(answer.to ? { Location: answer.to } : {}) }).end(answer.body);
});

before(() => new Promise<void>((done) => server.listen(0, '127.0.0.1', done)));
after(() => {
  mock.timers.reset();
  server.close();
});
beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  forgetClientListAnswers();
  asked = [];
  answer = { status: 200, body: '{"allowed":true}' };
  process.env.PLATFORM_ACCESS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  process.env.PLATFORM_ACCESS_KEY = 'made-up';
});

test('not connected: everybody in, nobody asked', async () => {
  answer.body = '{"allowed":false}';
  delete process.env.PLATFORM_ACCESS_KEY;
  assert.equal(await mayUseContentEngine(acme), true);
  assert.equal(asked.length, 0);
});

test('a business that is switched off is refused, asked once however many clicks', async () => {
  answer.body = '{"allowed":false}';
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => mayUseContentEngine(acme))), [false, false, false]);
  assert.equal(await mayUseContentEngine(acme), false);
  assert.deepEqual(asked, [{ body: { account: 'acc1', name: 'Acme' }, key: 'Bearer made-up', path: '/api/platform/access' }]);
});

test('switched back on counts after five minutes', async () => {
  answer.body = '{"allowed":false}';
  assert.equal(await mayUseContentEngine(acme), false);
  answer.body = '{"allowed":true}';
  mock.timers.tick(4 * 60_000);
  assert.equal(await mayUseContentEngine(acme), false);
  mock.timers.tick(61_000);
  assert.equal(await mayUseContentEngine(acme), true);
});

test("the owner's own business is never asked about", async () => {
  answer.body = '{"allowed":false}';
  assert.equal(await mayUseContentEngine({ ...acme, email: HOUSE_ACCOUNT_EMAIL }), true);
  assert.equal(asked.length, 0);
});

for (const [what, bad] of [
  ['is down', { status: 500, body: '{}' }],
  ['refuses the key', { status: 401, body: '{"allowed":false}' }],
  ['answers nonsense', { status: 200, body: '<html>' }],
  ['sends us elsewhere', { status: 307, body: '', to: '/other' }],
] as const) {
  test(`a list that ${what} changes nothing`, async () => {
    answer = bad;
    assert.equal(await mayUseContentEngine(acme), true, 'never asked before: let in');
    answer = { status: 200, body: '{"allowed":false}' };
    mock.timers.tick(31_000);
    assert.equal(await mayUseContentEngine(acme), false, 'asked again after 30 seconds');
    answer = bad;
    mock.timers.tick(5 * 60_000 + 1);
    assert.equal(await mayUseContentEngine(acme), false, 'the last answer stands');
    assert.ok(asked.every((q) => q.path === '/api/platform/access'), 'the key goes nowhere else');
  });
}
