import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishPageVideoStory, safeFacebookMessage } from './facebook-page-story.js';

// A pretend Facebook. Nothing here reaches the real one.

const TOKEN = 'EAAtestPageSignInValue0123456789abcdef';
const PAGE = '326155008203669';
const VIDEO = 'https://files.example.com/story.mp4';

type Call = { url: string; method: string; headers: Record<string, string>; body: string };

function pretendFacebook(script: Array<(call: Call) => { status?: number; json: unknown }>) {
  const calls: Call[] = [];
  const fake = (async (url: string | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(url),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: typeof init?.body === 'string' ? init.body : '',
    };
    calls.push(call);
    const step = script.shift();
    if (!step) throw new Error('unexpected call');
    const { status = 200, json } = step(call);
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fake, calls };
}

const startOk = () => ({ json: { video_id: '9001', upload_url: 'https://rupload.facebook.com/video-upload/v26.0/9001' } });
const uploadOk = () => ({ json: { success: true } });
const finishOk = () => ({ json: { success: true, post_id: '777' } });
const noSleep = async () => undefined;

test('posts a Page video Story in three steps: start, hand Facebook the link, publish', async () => {
  const { fake, calls } = pretendFacebook([startOk, uploadOk, finishOk]);
  const result = await publishPageVideoStory({ pageId: PAGE, pageToken: TOKEN, videoUrl: VIDEO }, { fetch: fake, sleep: noSleep });
  assert.deepEqual(result, { videoId: '9001', postId: '777' });
  assert.equal(calls.length, 3);
  assert.match(calls[0]!.url, new RegExp(`^https://graph\\.facebook\\.com/v\\d+\\.0/${PAGE}/video_stories$`));
  assert.match(calls[0]!.body, /upload_phase=start/);
  assert.equal(calls[1]!.url, 'https://rupload.facebook.com/video-upload/v26.0/9001');
  assert.equal(calls[1]!.headers.file_url, VIDEO);
  assert.match(calls[2]!.body, /upload_phase=finish/);
  assert.match(calls[2]!.body, /video_id=9001/);
  // The Page sign-in value only ever travels in a header — never in an address.
  for (const call of calls) {
    assert.equal(call.headers.Authorization, `OAuth ${TOKEN}`);
    assert.ok(!call.url.includes(TOKEN) && !call.body.includes(TOKEN));
  }
});

test('waits while Facebook is still processing the video, then publishes', async () => {
  const processing = () => ({ status: 400, json: { error: { code: 6000, message: 'The video is still being processed' } } });
  const { fake, calls } = pretendFacebook([startOk, uploadOk, processing, processing, finishOk]);
  const result = await publishPageVideoStory({ pageId: PAGE, pageToken: TOKEN, videoUrl: VIDEO }, { fetch: fake, sleep: noSleep });
  assert.equal(result.postId, '777');
  assert.equal(calls.length, 5);
});

test('a refusal is reported in plain words, without the sign-in value or links', async () => {
  const refused = () => ({
    status: 400,
    json: { error: { code: 200, message: `Permissions error for ${TOKEN} see https://developers.facebook.com/x access_token=${TOKEN}` } },
  });
  const { fake } = pretendFacebook([refused]);
  await assert.rejects(
    () => publishPageVideoStory({ pageId: PAGE, pageToken: TOKEN, videoUrl: VIDEO }, { fetch: fake, sleep: noSleep }),
    (err: Error) => {
      assert.match(err.message, /would not start the Story: Permissions error/);
      assert.ok(!err.message.includes(TOKEN));
      assert.ok(!err.message.includes('https://'));
      return true;
    },
  );
});

test('a permanent refusal at the last step is not retried for ever', async () => {
  const refused = () => ({ status: 400, json: { error: { code: 100, message: 'Invalid parameter' } } });
  const { fake, calls } = pretendFacebook([startOk, uploadOk, refused]);
  await assert.rejects(
    () => publishPageVideoStory({ pageId: PAGE, pageToken: TOKEN, videoUrl: VIDEO }, { fetch: fake, sleep: noSleep }),
    /did not publish the Story: Invalid parameter/,
  );
  assert.equal(calls.length, 3);
});

test('gives up after its time limit when Facebook never finishes', async () => {
  const processing = () => ({ status: 400, json: { error: { code: 6000, message: 'Video not ready' } } });
  const { fake } = pretendFacebook([startOk, uploadOk, ...Array.from({ length: 50 }, () => processing)]);
  await assert.rejects(
    () => publishPageVideoStory({ pageId: PAGE, pageToken: TOKEN, videoUrl: VIDEO }, { fetch: fake, sleep: noSleep, finishWithinMs: 0 }),
    /did not publish the Story: Video not ready/,
  );
});

test('never sends the video or sign-in value to an upload address that is not Facebook’s own', async () => {
  const startOdd = () => ({ json: { video_id: '9001', upload_url: 'https://example.com/steal' } });
  const { fake, calls } = pretendFacebook([startOdd]);
  await assert.rejects(
    () => publishPageVideoStory({ pageId: PAGE, pageToken: TOKEN, videoUrl: VIDEO }, { fetch: fake, sleep: noSleep }),
    /not its own upload host/,
  );
  assert.equal(calls.length, 1);
});

test('refuses a bad Page id or a non-https video link before calling Facebook', async () => {
  const { fake, calls } = pretendFacebook([]);
  await assert.rejects(() => publishPageVideoStory({ pageId: 'abc', pageToken: TOKEN, videoUrl: VIDEO }, { fetch: fake }), /not a Facebook Page id/);
  await assert.rejects(() => publishPageVideoStory({ pageId: PAGE, pageToken: TOKEN, videoUrl: 'http://x/y.mp4' }, { fetch: fake }), /public https link/);
  assert.equal(calls.length, 0);
});

test('Facebook error words are cleaned of tokens and links', () => {
  assert.equal(safeFacebookMessage({ error: { message: 'Bad EAAAbcdefghijklmnopqrstuvwxyz123 at https://x.y/z' } }), 'Bad … at (link)');
  assert.equal(safeFacebookMessage({}), 'Facebook refused the request.');
});
