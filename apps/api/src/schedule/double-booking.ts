import { prisma } from '../prisma/client.js';
import { REPEAT_WITHIN_MS, driveFileOf, sameTitle } from '../agents/watchdog-agent.js';

/**
 * Double-booking guard: says, before a video is approved, that the brand
 * already booked, posted or is holding one that looks like the same thing.
 * It only points; approving, moving and cancelling stay with the person.
 * (The watchdog reports exact repeats too, but only once they are booked.)
 */

export type TwinReason = 'FILE' | 'TITLE' | 'WEIGHT' | 'WORDS';
export type TwinState = 'BOOKED' | 'POSTED' | 'WAITING';

export interface GuardVideo {
  id: string;
  /** The reviewed card; copies for other socials share it. */
  rootId: string;
  platform: string;
  title: string;
  /** The Drive file, and that file's fingerprint when it was read. */
  file: string | null;
  contentHash: string | null;
  state: TwinState;
  /** When it goes out or went out. Null = waiting, or approved with no time. */
  at: Date | null;
}

export interface Twin {
  id: string;
  title: string;
  reason: TwinReason;
  state: TwinState;
  platforms: string[];
  at: Date | null;
}

/** Words that say nothing about which piece it is. */
const FILLER = new Set('a an the of in on with and at up close closeup hand held my your from by to it its is one real light daylight natural sunlight ct cts carat carats cut look view video'.split(' '));
/** Words many different stones share, so they cannot back up a matching weight. */
const COMMON = new Set('gem gems gemstone gemstones stone stones jewelry jewellery ring oval round cushion pear emerald radiant trillion heart shape shaped pair loose faceted unheated'.split(' '));

const words = (title: string) => new Set(sameTitle(title.replace(/\d+(?:[.,]\d+)?/g, ' ')).split(' ').filter((word) => word && !FILLER.has(word)));
const weights = (title: string) => [...title.matchAll(/(\d{1,3}[.,]\d{1,2})\s*-?\s*(?:cts?|carats?)\b/gi)].map((match) => Number(match[1]!.replace(',', '.')));

/** Why two videos look like the same thing, strongest reason first; null = they do not. */
export function twinReason(a: Pick<GuardVideo, 'title' | 'file' | 'contentHash'>, b: Pick<GuardVideo, 'title' | 'file' | 'contentHash'>): TwinReason | null {
  if ((a.file && a.file === b.file) || (a.contentHash && a.contentHash === b.contentHash)) return 'FILE';
  const title = sameTitle(a.title);
  if (title.length >= 8 && title === sameTitle(b.title)) return 'TITLE';
  const [weightsA, weightsB] = [weights(a.title), weights(b.title)];
  const [wordsA, wordsB] = [words(a.title), words(b.title)];
  if (weightsA.length > 0 && weightsB.length > 0) {
    // Both name a weight: that decides it, either way.
    return weightsA.some((weight) => weightsB.includes(weight)) && [...wordsA].some((word) => !COMMON.has(word) && wordsB.has(word)) ? 'WEIGHT' : null;
  }
  // Other numbers ("Part 1", "Part 2") tell two videos apart, so they must agree.
  const numbers = (text: string) => (text.match(/\d+/g) ?? []).join(' ');
  return wordsA.size >= 3 && wordsA.size === wordsB.size && [...wordsA].every((word) => wordsB.has(word)) && numbers(a.title) === numbers(b.title) ? 'WORDS' : null;
}

const STRENGTH: TwinReason[] = ['FILE', 'TITLE', 'WEIGHT', 'WORDS'];
const STATES: TwinState[] = ['BOOKED', 'POSTED', 'WAITING'];

/**
 * For every waiting and booked video, the others that look like the same
 * thing. A waiting one is held against everything, because its approval can
 * send it to any social. A booked one only against the same social, within 30
 * days either way: later than that is a fair re-run.
 */
export function findTwins(videos: GuardVideo[], now = new Date()): Record<string, Twin[]> {
  const found: Record<string, Twin[]> = {};
  for (const video of videos) {
    if (video.state === 'POSTED') continue;
    const twins = new Map<string, Twin>();
    for (const other of videos) {
      if (other.rootId === video.rootId) continue;
      if (video.state === 'BOOKED') {
        if (other.state === 'WAITING' || other.platform !== video.platform) continue;
        if (video.at && other.at && Math.abs(video.at.getTime() - other.at.getTime()) > REPEAT_WITHIN_MS) continue;
      } else if (other.state === 'POSTED' && other.at && now.getTime() - other.at.getTime() > REPEAT_WITHIN_MS) continue;
      const reason = twinReason(video, other);
      if (!reason) continue;
      const key = `${other.rootId}:${other.state}`;
      const known = twins.get(key);
      if (!known) {
        twins.set(key, { id: other.id, title: other.title, reason, state: other.state, platforms: [other.platform], at: other.at });
        continue;
      }
      if (!known.platforms.includes(other.platform)) known.platforms.push(other.platform);
      // The card to open, and the date to name, is the first one to go out.
      if (other.at && (!known.at || other.at < known.at)) Object.assign(known, { id: other.id, at: other.at });
    }
    if (twins.size > 0) {
      found[video.id] = [...twins.values()].sort(
        (a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || STRENGTH.indexOf(a.reason) - STRENGTH.indexOf(b.reason) || (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0),
      );
    }
  }
  return found;
}

/** The guard's view of one brand, for the brand page. */
export async function brandTwins(brandId: string, now = new Date()): Promise<Record<string, Twin[]>> {
  const items = await prisma.contentItem.findMany({
    where: {
      brandId,
      OR: [{ status: { in: ['PENDING_APPROVAL', 'APPROVED'] } }, { publishLogs: { some: { publishedAt: { gte: new Date(now.getTime() - REPEAT_WITHIN_MS) } } } }],
    },
    select: { id: true, copyOfId: true, platform: true, topic: true, status: true, rawAssetPath: true, scheduledFor: true, publishLogs: { select: { publishedAt: true }, orderBy: { publishedAt: 'desc' }, take: 1 } },
  });
  const files = [...new Set(items.map((item) => driveFileOf(item.rawAssetPath)).filter((id): id is string => !!id))];
  const clips = files.length ? await prisma.driveSourceClip.findMany({ where: { brandId, driveFileId: { in: files } }, select: { driveFileId: true, contentHash: true } }) : [];
  const hashOf = new Map(clips.map((clip) => [clip.driveFileId, clip.contentHash || null]));
  return findTwins(
    items.map((item) => {
      const file = driveFileOf(item.rawAssetPath);
      const sentAt = item.publishLogs[0]?.publishedAt ?? null;
      const state: TwinState = item.status === 'PENDING_APPROVAL' ? 'WAITING' : item.status === 'APPROVED' ? 'BOOKED' : 'POSTED';
      return {
        id: item.id,
        rootId: item.copyOfId ?? item.id,
        platform: item.platform,
        title: item.topic,
        file,
        contentHash: file ? (hashOf.get(file) ?? null) : null,
        state,
        at: state === 'WAITING' ? null : state === 'BOOKED' ? item.scheduledFor : sentAt,
      };
    }),
    now,
  );
}
