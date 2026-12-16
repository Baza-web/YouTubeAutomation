/**
 * Dashboard order of brand cards. The owner drags cards within one column
 * (Human Studio, Ai Studio or Auto Post); the page sends the column's brand
 * ids in their new order. Only the owner's own brands are ever placed, and
 * an id that is not theirs makes the whole request count for nothing.
 */
export const MAX_BRANDS_IN_ORDER = 500;

export function brandOrderUpdates(
  ownedIds: readonly string[],
  requested: readonly unknown[],
): { updates: { id: string; sortOrder: number }[] } | { error: string } {
  if (requested.length === 0) return { error: 'Nothing to put in order.' };
  if (requested.length > MAX_BRANDS_IN_ORDER) return { error: 'Too many brands in one go.' };
  const owned = new Set(ownedIds);
  const seen = new Set<string>();
  for (const id of requested) {
    if (typeof id !== 'string' || !owned.has(id)) return { error: 'Brand not found' };
    if (seen.has(id)) return { error: 'The same brand appears twice.' };
    seen.add(id);
  }
  return { updates: (requested as string[]).map((id, index) => ({ id, sortOrder: index })) };
}

/** Placed brands first in their dragged order, then the rest oldest first. */
export const BRAND_LIST_ORDER = [{ sortOrder: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }] as const;
