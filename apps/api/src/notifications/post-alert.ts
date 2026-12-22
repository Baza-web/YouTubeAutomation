import { placementLabel, type Placement, type Platform } from '@baza/shared';
import { prisma } from '../prisma/client.js';
import { sendTelegram } from './telegram.js';

/**
 * Post alert agent: after a video is sent (by the publish-scheduled cron, or
 * by a person pressing Publish), it leaves one note for the owner's bell ("Silver Boutique — posted
 * to Instagram Reel"). It only reads what the publish step already recorded
 * (PublishLog rows) and writes a Notification row. It never publishes,
 * retries, approves or changes a video, and a failure here never touches
 * the post itself.
 */

export type AlertKind = 'POSTED' | 'PARTLY_POSTED';

const PLATFORM_LABEL: Record<Platform, string> = {
  YOUTUBE: 'YouTube',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
};

/** Alerts older than this are tidied away when the owner reads the bell. */
const KEEP_DAYS = 60;

export interface SentPlace {
  platform: string;
  placement: string | null;
}

/** "Instagram Reel and Facebook Story", "YouTube", "Instagram Reel, Story and Facebook Reel". */
export function describePlaces(places: SentPlace[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const place of places) {
    const platform = place.platform as Platform;
    const name = PLATFORM_LABEL[platform] ?? place.platform;
    const label = place.placement ? `${name} ${placementLabel(platform, place.placement as Placement)}` : name;
    if (seen.has(label)) continue;
    seen.add(label);
    parts.push(label);
  }
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function alertText(input: {
  brandName: string;
  topic: string;
  kind: AlertKind;
  places: SentPlace[];
}): { title: string; body: string } {
  const where = describePlaces(input.places);
  const topic = input.topic.length > 90 ? `${input.topic.slice(0, 87).trimEnd()}…` : input.topic;
  if (input.kind === 'POSTED') {
    return { title: `${input.brandName} — posted to ${where}`, body: topic };
  }
  return {
    title: `${input.brandName} — partly posted (${where})`,
    body: `${topic}. Some places did not go through — open the brand to see what is left.`,
  };
}

export function telegramText(input: { title: string; body: string; kind: AlertKind; links: Array<string | null> }): string {
  const links = [...new Set(input.links.filter((link): link is string => Boolean(link)))];
  return [`${input.kind === 'POSTED' ? '✅' : '⚠️'} ${input.title}`, input.body, links.join('\n')].filter(Boolean).join('\n\n');
}

/**
 * Called once per video that was tried, with the moment that try
 * began. Writes an alert only when something actually went out in that try.
 * Never throws.
 */
export async function alertScheduledPost(contentItemId: string, since: Date): Promise<AlertKind | null> {
  try {
    const item = await prisma.contentItem.findUnique({
      where: { id: contentItemId },
      select: {
        id: true,
        topic: true,
        status: true,
        publishedUrl: true,
        brand: { select: { id: true, name: true, accountId: true } },
      },
    });
    if (!item) return null;
    const sent = await prisma.publishLog.findMany({
      where: { contentItemId, publishedAt: { gte: since } },
      orderBy: { publishedAt: 'asc' },
      select: { platform: true, placement: true, url: true },
    });
    if (sent.length === 0) return null;

    const kind: AlertKind = item.status === 'PUBLISHED' ? 'POSTED' : 'PARTLY_POSTED';
    const { title, body } = alertText({ brandName: item.brand.name, topic: item.topic, kind, places: sent });
    // skipDuplicates + the (contentItemId, kind) unique key: two runs that
    // race on the same video still leave one alert.
    const written = await prisma.notification.createMany({
      data: [
        {
          accountId: item.brand.accountId,
          brandId: item.brand.id,
          contentItemId: item.id,
          kind,
          title,
          body,
          url: sent.find((row) => row.url)?.url ?? item.publishedUrl ?? null,
        },
      ],
      skipDuplicates: true,
    });
    // Only the run that wrote the alert sends it, so Telegram gets it once too.
    if (written.count > 0) {
      await sendTelegram(item.brand.accountId, telegramText({ title, body, kind, links: sent.map((row) => row.url) }));
    }
    return kind;
  } catch (err) {
    console.error('[post-alert] could not write the alert', contentItemId, err);
    return null;
  }
}

export interface BellItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  brandSlug: string | null;
  createdAt: string;
  read: boolean;
}

/** The newest alerts of one business, for its bell. */
export async function listAlerts(accountId: string, limit = 20): Promise<{ unread: number; items: BellItem[] }> {
  const [rows, unread] = await Promise.all([
    prisma.notification.findMany({ where: { accountId }, orderBy: { createdAt: 'desc' }, take: limit }),
    prisma.notification.count({ where: { accountId, readAt: null } }),
  ]);
  const brands = await prisma.brand.findMany({
    where: { accountId, id: { in: [...new Set(rows.map((row) => row.brandId))] } },
    select: { id: true, slug: true },
  });
  const slugOf = new Map(brands.map((brand) => [brand.id, brand.slug]));
  return {
    unread,
    items: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      url: row.url,
      brandSlug: slugOf.get(row.brandId) ?? null,
      createdAt: row.createdAt.toISOString(),
      read: row.readAt !== null,
    })),
  };
}

/** Marks every alert of one business as read, and tidies away old ones. */
export async function markAlertsRead(accountId: string): Promise<void> {
  await prisma.notification.updateMany({ where: { accountId, readAt: null }, data: { readAt: new Date() } });
  await prisma.notification.deleteMany({
    where: { accountId, readAt: { not: null }, createdAt: { lt: new Date(Date.now() - KEEP_DAYS * 86_400_000) } },
  });
}
