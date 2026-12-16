/**
 * Posts a video as a Story on a Facebook Page, through Facebook's own Page
 * Stories API. The connection service has no tool for this, so it is done
 * here in three steps:
 *
 *   1. POST graph.facebook.com/{page}/video_stories  upload_phase=start
 *      → { video_id, upload_url }
 *   2. POST {upload_url} (on rupload.facebook.com) with a `file_url` header:
 *      Facebook fetches the finished video from our public link itself.
 *   3. POST graph.facebook.com/{page}/video_stories  upload_phase=finish, video_id
 *      → { success, post_id }. While Facebook is still fetching or
 *      processing the video this can fail; it is tried again for a while.
 *
 * The Page's own sign-in value (a Page access token) is needed for all three.
 * It is fetched for this one post, kept in memory only, sent only in a header
 * to Facebook's own hosts, and never written to a log, an error or the database.
 */

export const STORY_GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v26.0';

export interface PageStoryDeps {
  fetch: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** How long step 3 keeps trying while Facebook is still processing the video. */
  finishWithinMs?: number;
}

export interface PageStoryResult {
  videoId: string;
  postId: string | null;
}

export class PageStoryError extends Error {}

/** Facebook's own words, made safe to show: no links, no sign-in values, short. */
export function safeFacebookMessage(data: unknown, token?: string): string {
  const err = ((data ?? {}) as { error?: Record<string, unknown> }).error ?? {};
  const pick = (k: string) => (typeof err[k] === 'string' ? (err[k] as string) : '');
  let text = (pick('error_user_msg') || pick('message') || 'Facebook refused the request.')
    .replace(/access_token=[^\s&]+/gi, 'access_token=…')
    .replace(/https?:\/\/\S+/g, '(link)')
    .replace(/\bEAA[A-Za-z0-9]{20,}\b/g, '…')
    .replace(/\s+/g, ' ')
    .trim();
  if (token) text = text.split(token).join('…');
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

function isRuploadUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname === 'rupload.facebook.com';
  } catch {
    return false;
  }
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function publishPageVideoStory(
  args: { pageId: string; pageToken: string; videoUrl: string },
  deps: PageStoryDeps,
): Promise<PageStoryResult> {
  const { pageId, pageToken, videoUrl } = args;
  if (!/^\d{5,25}$/.test(pageId)) throw new PageStoryError('That is not a Facebook Page id.');
  if (!/^https:\/\//.test(videoUrl)) throw new PageStoryError('The video needs a public https link for Facebook to fetch it.');
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const auth = { Authorization: `OAuth ${pageToken}` };
  const graph = `https://graph.facebook.com/${STORY_GRAPH_VERSION}/${pageId}/video_stories`;
  const form = (fields: Record<string, string>) => ({
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  const call = async (what: string, url: string, init: RequestInit) => {
    let res: Response;
    try {
      res = await deps.fetch(url, init);
    } catch {
      throw new PageStoryError(`Facebook could not be reached (${what}). Nothing was posted.`);
    }
    return { ok: res.ok, data: await readJson(res) };
  };

  // 1. Start.
  const start = await call('start', graph, form({ upload_phase: 'start' }));
  const videoId = typeof start.data.video_id === 'string' ? start.data.video_id : null;
  if (!start.ok || start.data.error || !videoId) {
    throw new PageStoryError(`Facebook would not start the Story: ${safeFacebookMessage(start.data, pageToken)}`);
  }
  if (!isRuploadUrl(start.data.upload_url)) {
    throw new PageStoryError('Facebook gave an upload address that is not its own upload host. Nothing was sent.');
  }

  // 2. Facebook fetches the video from our link.
  const upload = await call('upload', start.data.upload_url, { method: 'POST', headers: { ...auth, file_url: videoUrl } });
  if (!upload.ok || upload.data.error || upload.data.success === false) {
    throw new PageStoryError(`Facebook could not take the video for the Story: ${safeFacebookMessage(upload.data, pageToken)}`);
  }

  // 3. Publish. Tried again while Facebook is still processing the video.
  const deadline = Date.now() + (deps.finishWithinMs ?? 90_000);
  let last: Record<string, unknown> = {};
  for (let attempt = 0; ; attempt++) {
    const finish = await call('publish', graph, form({ upload_phase: 'finish', video_id: videoId }));
    if (finish.ok && !finish.data.error && finish.data.success !== false) {
      return { videoId, postId: typeof finish.data.post_id === 'string' ? finish.data.post_id : null };
    }
    last = finish.data;
    // A refusal that waiting cannot fix: stop at once.
    const code = Number(((finish.data.error ?? {}) as Record<string, unknown>).code);
    if ([10, 100, 190, 200].includes(code) && !/process|not ready|upload/i.test(safeFacebookMessage(finish.data))) break;
    if (Date.now() + 5_000 > deadline) break;
    await sleep(Math.min(5_000 + attempt * 1_000, 10_000));
  }
  throw new PageStoryError(`Facebook did not publish the Story: ${safeFacebookMessage(last, pageToken)}`);
}
