import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { finishOneLogin, startOneLogin } from './one-login.js';

let asked: { path?: string; key?: string; body: unknown }[] = [];
let answer: { status: number; body: string; to?: string } = { status: 200, body: '' };
const server = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  asked.push({ path: req.url, key: req.headers.authorization, body: body ? JSON.parse(body) : null });
  res.writeHead(answer.status, answer.to ? { Location: answer.to } : {}).end(answer.body);
});
before(() => new Promise<void>((done) => server.listen(0, '127.0.0.1', done)));
after(() => void server.close());
beforeEach(() => {
  asked = [];
  answer = { status: 200, body: '{"ok":true}' };
  process.env.PLATFORM_ACCESS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  process.env.PLATFORM_ACCESS_KEY = 'made-up';
});

test('the ERP is shown only the hash of what the browser keeps', () => {
  const start = startOneLogin()!;
  const to = new URL(start.to);
  assert.equal(to.pathname, '/sign-in-to/content-engine');
  assert.equal(to.searchParams.get('challenge'), createHash('sha256').update(start.verifier).digest('hex'));
  assert.ok(!start.to.includes(start.verifier));
  assert.notEqual(startOneLogin()!.verifier, start.verifier);
});

test('a pass the ERP accepts lets the owner in', async () => {
  assert.equal(await finishOneLogin('pass', 'verifier'), true);
  assert.deepEqual(asked, [{ path: '/api/platform/owner-sign-in', key: 'Bearer made-up', body: { code: 'pass', verifier: 'verifier' } }]);
});

test('anything else keeps them out', async () => {
  const answers: (typeof answer)[] = [
    { status: 200, body: '{"ok":false}' },
    { status: 200, body: '{"ok":"true"}' },
    { status: 200, body: 'null' },
    { status: 200, body: '<html>' },
    { status: 401, body: '{"ok":true}' },
    { status: 307, body: '{"ok":true}', to: '/elsewhere' },
  ];
  for (answer of answers) assert.equal(await finishOneLogin('pass', 'verifier'), false, JSON.stringify(answer));
  assert.equal(asked.length, answers.length);
});

test('not connected, or nothing brought back: nobody is asked', async () => {
  assert.equal(await finishOneLogin(null, 'verifier'), false);
  assert.equal(await finishOneLogin('pass', undefined), false);
  delete process.env.PLATFORM_ACCESS_KEY;
  assert.equal(startOneLogin(), null);
  assert.equal(await finishOneLogin('pass', 'verifier'), false);
  assert.equal(asked.length, 0);
});
