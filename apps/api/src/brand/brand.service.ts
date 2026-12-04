import { prisma } from '../prisma/client.js';
import type { Audience, ContentMode, Platform } from '@baza/shared';

export interface RegisterBrandInput {
  slug: string;
  name: string;
  niche: string;
  audience: Audience;
  /** lemo-opuscar style slug, e.g. "paper-popup". Omit until chosen. */
  renderStyle?: string;
  /** Opt-in AI-generated (Gemini) render background instead of free Pixabay stock footage — costs real money per render. */
  useAiBackground?: boolean;
  /** Google Drive folder ID this brand pulls ready-made video clips from — see drive-source.ts. Null/omitted until set. */
  driveFolderId?: string | null;
  /** AUTOMATED (default) or DRIVE_LIBRARY — see schema.prisma. Chosen once at creation. */
  contentMode?: ContentMode;
  enabledPlatforms: Platform[];
}

/**
 * Slug is deliberately not editable here: it's the Composio "user id" every
 * existing connected account for this brand is already keyed under
 * (SocialConnectionService), so renaming it would silently orphan those
 * connections rather than actually move them.
 */
export interface UpdateBrandInput {
  name: string;
  niche: string;
  audience: Audience;
  renderStyle?: string;
  useAiBackground?: boolean;
  driveFolderId?: string | null;
  enabledPlatforms: Platform[];
}

/**
 * Brand registry — the tenant table. Not brand-scoped itself (nothing to
 * scope: a caller either administers brands or doesn't), unlike every
 * other module which is scoped to one brand's data.
 */
export class BrandService {
  async register(input: RegisterBrandInput) {
    return prisma.brand.upsert({
      where: { slug: input.slug },
      create: {
        slug: input.slug,
        name: input.name,
        niche: input.niche,
        audience: input.audience,
        renderStyle: input.renderStyle,
        useAiBackground: input.useAiBackground ?? false,
        driveFolderId: input.driveFolderId,
        contentMode: input.contentMode ?? 'AUTOMATED',
        enabledPlatforms: JSON.stringify(input.enabledPlatforms),
      },
      update: {
        name: input.name,
        niche: input.niche,
        audience: input.audience,
        renderStyle: input.renderStyle,
        useAiBackground: input.useAiBackground ?? false,
        driveFolderId: input.driveFolderId,
        contentMode: input.contentMode ?? 'AUTOMATED',
        enabledPlatforms: JSON.stringify(input.enabledPlatforms),
      },
    });
  }

  async getBySlug(slug: string) {
    const brand = await prisma.brand.findUnique({ where: { slug } });
    if (!brand) throw new Error(`No brand registered with slug "${slug}"`);
    return brand;
  }

  /** For CLI flows that start from a contentItemId and need its owning brand. */
  async getById(id: string) {
    const brand = await prisma.brand.findUnique({ where: { id } });
    if (!brand) throw new Error(`No brand registered with id "${id}"`);
    return brand;
  }

  async update(id: string, input: UpdateBrandInput) {
    return prisma.brand.update({
      where: { id },
      data: {
        name: input.name,
        niche: input.niche,
        audience: input.audience,
        renderStyle: input.renderStyle,
        useAiBackground: input.useAiBackground ?? false,
        driveFolderId: input.driveFolderId,
        enabledPlatforms: JSON.stringify(input.enabledPlatforms),
      },
    });
  }

  /**
   * Removes a brand and everything scoped to it: content items (and their
   * approval/publish history) and social connection rows. Callers should
   * disconnect the brand's upstream Composio connections first (see
   * SocialConnectionService.disconnect) — this only clears the local rows,
   * it doesn't revoke anything with the provider itself.
   */
  async delete(id: string) {
    const contentItemIds = (
      await prisma.contentItem.findMany({ where: { brandId: id }, select: { id: true } })
    ).map((item) => item.id);

    await prisma.$transaction([
      prisma.approvalDecision.deleteMany({ where: { contentItemId: { in: contentItemIds } } }),
      prisma.publishLog.deleteMany({ where: { contentItemId: { in: contentItemIds } } }),
      prisma.contentItem.deleteMany({ where: { brandId: id } }),
      prisma.socialConnection.deleteMany({ where: { brandId: id } }),
      prisma.moodboard.deleteMany({ where: { brandId: id } }),
      prisma.brand.delete({ where: { id } }),
    ]);
  }
}
