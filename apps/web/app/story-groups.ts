import type { ContentItem } from '@prisma/client';
import type { StoryGroup } from './stories-row';

/** A round picture for a Stories bubble: the number of videos on the group's own colours. */
function bubble(count: number, from: string, to: string): string {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160' viewBox='0 0 160 160'>` +
    `<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='${from}'/><stop offset='1' stop-color='${to}'/></linearGradient></defs>` +
    `<rect width='160' height='160' fill='url(#g)'/>` +
    `<text x='80' y='101' font-family='system-ui,-apple-system,Segoe UI,sans-serif' font-size='62' font-weight='800' text-anchor='middle' fill='#04121a'>${count > 99 ? '99+' : count}</text>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const GROUPS: { id: string; name: string; statuses: string[]; from: string; to: string }[] = [
  { id: 'waiting', name: 'Waiting', statuses: ['PENDING_APPROVAL'], from: '#5ef2c8', to: '#a78bfa' },
  { id: 'scheduled', name: 'Scheduled', statuses: ['APPROVED'], from: '#7dd3fc', to: '#818cf8' },
  { id: 'published', name: 'Published', statuses: ['PUBLISHED'], from: '#86efac', to: '#2dd4bf' },
];

/** How many videos one bubble plays — a long history would otherwise load dozens of files. */
const MAX_CLIPS = 10;

/**
 * The brand's videos grouped for the "Quick look" row: what is waiting for
 * a decision, what is scheduled (in the order it goes out) and what was
 * published most recently. Only videos that can actually be played.
 */
export function buildStoryGroups(items: ContentItem[]): StoryGroup[] {
  return GROUPS.flatMap((group) => {
    const clips = items
      .filter((item) => group.statuses.includes(item.status) && !!item.assetPath && /^https?:\/\//.test(item.assetPath))
      .sort((a, b) =>
        group.id === 'scheduled'
          ? (a.scheduledFor?.getTime() ?? Infinity) - (b.scheduledFor?.getTime() ?? Infinity)
          : (group.id === 'published' ? b.updatedAt.getTime() - a.updatedAt.getTime() : b.createdAt.getTime() - a.createdAt.getTime()),
      )
      .slice(0, MAX_CLIPS)
      .map((item) => ({
        id: item.id,
        src: item.assetPath!,
        href: `item-${item.id}`,
        title: item.topic,
        time: Math.floor((group.id === 'published' ? item.updatedAt : item.createdAt).getTime() / 1000),
      }));
    if (clips.length === 0) return [];
    return [{ id: group.id, name: group.name, photo: bubble(clips.length, group.from, group.to), clips }];
  });
}
