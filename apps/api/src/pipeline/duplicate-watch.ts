/**
 * Double-post Watch — the matching rules (no network, no database).
 *
 * Given the recent posts on one brand's YouTube / Instagram / Facebook and
 * the videos our app sent there, find the same video posted more than once
 * and pick which copy stays. Deliberately strict, because what it finds is
 * deleted:
 *
 *  - A post is only touched when it can be tied to one of OUR videos for
 *    this brand and platform (same title / caption, or — for Stories, which
 *    have no caption — the same picture within the time our video was due).
 *  - Copies must look the same AND have gone up within a few hours of each
 *    other. Something the team posts by hand on another day is never in a
 *    group.
 *  - The copy our app recorded as sent stays; otherwise the first one.
 */

export type DuplicateKind = 'VIDEO' | 'REEL' | 'POST' | 'STORY';

export interface PlatformPost {
  /** The platform's own id (what is deleted). */
  id: string;
  postedAt: Date;
  kind: DuplicateKind;
  /** YouTube title, Instagram caption or Facebook description. Null for Stories. */
  text: string | null;
  permalink: string | null;
  /** 64-bit picture fingerprint (dHash) of the first frame / thumbnail, when known. */
  fingerprint?: bigint | null;
}

export interface OurVideo {
  contentItemId: string;
  topic: string;
  caption: string | null;
  /** Placements ticked for this copy (REEL / POST / STORY); empty for YouTube. */
  placements: string[];
  /** When it was due (scheduledFor) or, failing that, when it was last touched. */
  dueAt: Date;
  /** Ids our app recorded as sent (PublishLog.externalId). */
  sentIds: string[];
}

export interface DuplicateGroup {
  contentItemId: string;
  kind: DuplicateKind;
  keep: PlatformPost;
  extras: PlatformPost[];
}

/** Copies further apart than this are not treated as the same posting. */
export const GROUP_SPAN_MS = 4 * 60 * 60 * 1000;
/** A Story counts as ours when it went up within this long of our video being due. */
const STORY_WINDOW_MS = 3 * 60 * 60 * 1000;
/** Picture fingerprints at most this many bits apart are the same picture. */
const SAME_PICTURE_BITS = 10;

export function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/…$/u, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The start of what we sent — enough to recognise it, short enough to survive the platform trimming it. */
export function ourTextStarts(video: Pick<OurVideo, 'topic' | 'caption'>): string[] {
  const starts = new Set<string>();
  const caption = (video.caption ?? '').trim();
  if (caption && !caption.startsWith('[mock')) starts.add(normalise(caption).slice(0, 40));
  starts.add(normalise(video.topic).slice(0, 40));
  return [...starts].filter((s) => s.length >= 8);
}

export function hammingDistance(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x > 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

function pickKeep(posts: PlatformPost[], sentIds: string[]): PlatformPost {
  const sorted = [...posts].sort((a, b) => a.postedAt.getTime() - b.postedAt.getTime());
  return sorted.find((p) => sentIds.includes(p.id)) ?? sorted[0];
}

/** Splits time-sorted posts wherever the gap from the group's first post grows past GROUP_SPAN_MS. */
function splitBySpan(posts: PlatformPost[]): PlatformPost[][] {
  const sorted = [...posts].sort((a, b) => a.postedAt.getTime() - b.postedAt.getTime());
  const out: PlatformPost[][] = [];
  for (const post of sorted) {
    const current = out[out.length - 1];
    if (current && post.postedAt.getTime() - current[0].postedAt.getTime() <= GROUP_SPAN_MS) current.push(post);
    else out.push([post]);
  }
  return out;
}

/** Posts with a title/caption: identical text, same kind, close in time, and the text is one of ours. */
function captionGroups(posts: PlatformPost[], ours: OurVideo[]): DuplicateGroup[] {
  const byText = new Map<string, PlatformPost[]>();
  for (const post of posts) {
    if (post.kind === 'STORY' || !post.text || !post.text.trim()) continue;
    const key = `${post.kind}|${normalise(post.text)}`;
    byText.set(key, [...(byText.get(key) ?? []), post]);
  }
  const groups: DuplicateGroup[] = [];
  for (const [key, same] of byText) {
    const text = key.slice(key.indexOf('|') + 1);
    const owner = ours.find((video) => ourTextStarts(video).some((start) => text.startsWith(start)));
    if (!owner) continue;
    for (const cluster of splitBySpan(same)) {
      if (cluster.length < 2) continue;
      const keep = pickKeep(cluster, owner.sentIds);
      groups.push({ contentItemId: owner.contentItemId, kind: keep.kind, keep, extras: cluster.filter((p) => p.id !== keep.id) });
    }
  }
  return groups;
}

/** Stories: the same picture, close in time, inside the window one of our Story videos was due. */
function storyGroups(posts: PlatformPost[], ours: OurVideo[]): DuplicateGroup[] {
  const stories = posts
    .filter((p) => p.kind === 'STORY' && typeof p.fingerprint === 'bigint')
    .sort((a, b) => a.postedAt.getTime() - b.postedAt.getTime());
  const used = new Set<string>();
  const groups: DuplicateGroup[] = [];
  for (const first of stories) {
    if (used.has(first.id)) continue;
    const same = stories.filter(
      (p) =>
        !used.has(p.id) &&
        p.postedAt.getTime() - first.postedAt.getTime() <= GROUP_SPAN_MS &&
        p.postedAt.getTime() >= first.postedAt.getTime() &&
        hammingDistance(p.fingerprint as bigint, first.fingerprint as bigint) <= SAME_PICTURE_BITS,
    );
    if (same.length < 2) continue;
    const start = same[0].postedAt.getTime();
    const end = same[same.length - 1].postedAt.getTime();
    const candidates = ours.filter(
      (video) =>
        video.placements.includes('STORY') &&
        video.dueAt.getTime() <= end + 30 * 60 * 1000 &&
        start <= video.dueAt.getTime() + STORY_WINDOW_MS,
    );
    if (candidates.length === 0) continue;
    const owner = candidates.find((video) => video.sentIds.some((id) => same.some((p) => p.id === id))) ?? candidates[0];
    for (const p of same) used.add(p.id);
    const keep = pickKeep(same, owner.sentIds);
    groups.push({ contentItemId: owner.contentItemId, kind: 'STORY', keep, extras: same.filter((p) => p.id !== keep.id) });
  }
  return groups;
}

export function findDuplicateGroups(posts: PlatformPost[], ours: OurVideo[]): DuplicateGroup[] {
  if (ours.length === 0) return [];
  // A post our app recorded as sent was made on purpose (for example the
  // same video as a Facebook Post AND a Reel, which Facebook lists as two
  // reels). Those are never extras — only copies nobody recorded are.
  const recorded = new Set(ours.flatMap((video) => video.sentIds));
  return [...captionGroups(posts, ours), ...storyGroups(posts, ours)]
    .map((group) => ({ ...group, extras: group.extras.filter((post) => !recorded.has(post.id)) }))
    .filter((group) => group.extras.length > 0);
}

/**
 * dHash of a 9×8 grey picture (72 bytes, row by row): one bit per
 * neighbouring-pixel comparison. Pictures that look the same give hashes a
 * few bits apart even after the platform re-encodes them.
 */
export function differenceHash(grey9x8: Uint8Array): bigint | null {
  if (grey9x8.length < 72) return null;
  let hash = 0n;
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const left = grey9x8[row * 9 + col];
      const right = grey9x8[row * 9 + col + 1];
      hash = (hash << 1n) | (left > right ? 1n : 0n);
    }
  }
  return hash;
}
