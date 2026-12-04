import { prisma } from '../../prisma/client.js';
import type { Platform, ContentStatus } from '@baza/shared';

/**
 * Brand isolation, application layer (primary defense in Phase 0 — see
 * docs/tenant-isolation.md for the Postgres + RLS upgrade path).
 *
 * Every content read/write goes through here instead of the raw Prisma
 * client. A BrandContext is resolved once, from the caller's own brand,
 * never from a client-supplied id on the content item itself — so a bad
 * or malicious contentItemId can surface a "not found" but never another
 * brand's data.
 */
export class BrandContext {
  constructor(readonly brandId: string) {}
}

export class CrossBrandAccessError extends Error {
  constructor(brandId: string, contentItemId: string) {
    super(`Content item ${contentItemId} does not belong to brand ${brandId}`);
    this.name = 'CrossBrandAccessError';
  }
}

export interface CreateContentItemInput {
  platform: Platform;
  topic: string;
  /** Snapshotted from the brand's Audience at the moment of intake — see schema.prisma. */
  madeForKids: boolean;
  /** Social-post caption text — set by the AI brainstorm step, absent for manually-typed topics. */
  caption?: string;
}

export class BrandScopedContentRepository {
  constructor(private readonly ctx: BrandContext) {}

  async create(input: CreateContentItemInput) {
    return prisma.contentItem.create({
      data: {
        brandId: this.ctx.brandId,
        platform: input.platform,
        topic: input.topic,
        madeForKids: input.madeForKids,
        caption: input.caption,
        status: 'IDEA',
      },
    });
  }

  /** Throws CrossBrandAccessError if the item exists but belongs to another brand. */
  async findById(id: string) {
    const item = await prisma.contentItem.findUnique({ where: { id } });
    if (!item || item.brandId !== this.ctx.brandId) {
      throw new CrossBrandAccessError(this.ctx.brandId, id);
    }
    return item;
  }

  async listForBrand() {
    return prisma.contentItem.findMany({
      where: { brandId: this.ctx.brandId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async setStatus(id: string, status: ContentStatus, extra: Record<string, unknown> = {}) {
    await this.findById(id); // enforces scoping before any mutation is allowed
    return prisma.contentItem.update({ where: { id }, data: { status, ...extra } });
  }

  /** Human edits before approval (topic/caption/script) — status is untouched here; the caller re-renders separately if the script changed. */
  async update(id: string, fields: Partial<{ topic: string; caption: string; scriptText: string }>) {
    await this.findById(id); // enforces scoping before any mutation is allowed
    return prisma.contentItem.update({ where: { id }, data: fields });
  }
}
