import { safeFacebookMessage, STORY_GRAPH_VERSION } from './facebook-page-story.js';

/**
 * Sets the owner's cover photo as a Facebook Page video's (or Reel's)
 * thumbnail, right after it is posted: POST /{video-id}/thumbnails with the
 * picture itself and is_preferred=true. The connection service has no tool
 * for this, so it uses the Page's own sign-in value, the same way Page
 * Stories do (facebook-page-story.ts): kept in memory only, sent only in a
 * header to Facebook, never logged.
 *
 * Facebook may still be processing a just-posted video, so this is tried a
 * few times. It never throws: the video is already out, so the caller turns
 * a false into a note on the item's trail.
 */
export async function setFacebookVideoThumbnail(
  args: { videoId: string; pageToken: string; coverUrl: string },
  deps: { fetch: typeof fetch; sleep?: (ms: number) => Promise<void>; attempts?: number },
): Promise<{ ok: boolean; message?: string }> {
  const { videoId, pageToken, coverUrl } = args;
  if (!/^\d{5,25}$/.test(videoId)) return { ok: false, message: 'Not a Facebook video id.' };
  if (!/^https:\/\//.test(coverUrl)) return { ok: false, message: 'The cover needs a public https link.' };
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  let picture: Blob;
  try {
    const res = await deps.fetch(coverUrl);
    if (!res.ok) return { ok: false, message: `The cover photo could not be loaded (HTTP ${res.status}).` };
    picture = new Blob([await res.arrayBuffer()], { type: 'image/jpeg' });
  } catch {
    return { ok: false, message: 'The cover photo could not be loaded.' };
  }

  let message = '';
  const attempts = deps.attempts ?? 4;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(5_000 * attempt);
    const form = new FormData();
    form.append('is_preferred', 'true');
    form.append('source', picture, 'cover.jpg');
    try {
      const res = await deps.fetch(`https://graph.facebook.com/${STORY_GRAPH_VERSION}/${videoId}/thumbnails`, {
        method: 'POST',
        headers: { Authorization: `OAuth ${pageToken}` },
        body: form,
      });
      let data: Record<string, unknown> = {};
      try {
        data = (await res.json()) as Record<string, unknown>;
      } catch {
        data = {};
      }
      if (res.ok && !data.error) return { ok: true };
      message = safeFacebookMessage(data, pageToken);
    } catch {
      message = 'Facebook could not be reached.';
    }
  }
  return { ok: false, message };
}
