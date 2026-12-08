import { prisma } from '../prisma/client.js';
import type { Audience, ContentMode, Platform, Plan } from '@baza/shared';
import { PLAN_LIMITS } from '@baza/shared';

/**
 * The open dashboard (apps/web/app/page.tsx, no login) is scoped to this
 * one Account until real tenant login exists — every brand created there
 * lands under it, same as before the multi-tenant Account layer existed.
 * A future customer's own account only gets brands once a tenant login
 * flow exists to create them under their own accountId instead.
 */
const HOUSE_ACCOUNT_EMAIL = 'basith@yt.com';

export interface RegisterBrandInput {
  accountId: string;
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
  useAiVideo?: boolean;
  driveFolderId?: string | null;
  enabledPlatforms: Platform[];
}

/**
 * Brand registry — the tenant table. Not brand-scoped itself (nothing to
 * scope: a caller either administers brands or doesn't), unlike every
 * other module which is scoped to one brand's data.
 */
export class BrandService {
  /** See HOUSE_ACCOUNT_EMAIL — the one Account the no-login dashboard creates brands under today. */
  async getHouseAccountId(): Promise<string> {
    const account = await prisma.account.findUnique({ where: { email: HOUSE_ACCOUNT_EMAIL } });
    if (!account) throw new Error(`House account "${HOUSE_ACCOUNT_EMAIL}" is missing — this should have been created by the Account migration.`);
    return account.id;
  }

  /** Throws a plain, user-facing message (shown as the dashboard's error banner) if the account's plan doesn't allow it. */
  private async enforcePlanLimitsForNewBrand(accountId: string, contentMode: ContentMode, platformCount: number) {
    const account = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });
    const limits = PLAN_LIMITS[account.plan as Plan];

    if (limits.maxBrands !== null) {
      const existing = await prisma.brand.count({ where: { accountId } });
      if (existing >= limits.maxBrands) {
        throw new Error(`Your plan (${account.plan}) allows at most ${limits.maxBrands} brand${limits.maxBrands === 1 ? '' : 's'} — upgrade to add another.`);
      }
    }
    if (!limits.allowedContentModes.includes(contentMode)) {
      throw new Error(`Your plan (${account.plan}) doesn't include ${contentMode === 'DRIVE_AUTO_POST' ? 'Auto Post' : contentMode} — upgrade to use it.`);
    }
    this.enforcePlatformCap(limits.maxPlatformsPerBrand, platformCount, account.plan);
  }

  private enforcePlatformCap(maxPlatformsPerBrand: number | null, platformCount: number, plan: string) {
    if (maxPlatformsPerBrand !== null && platformCount > maxPlatformsPerBrand) {
      throw new Error(`Your plan (${plan}) allows at most ${maxPlatformsPerBrand} platform${maxPlatformsPerBrand === 1 ? '' : 's'} per brand.`);
    }
  }

  async register(input: RegisterBrandInput) {
    await this.enforcePlanLimitsForNewBrand(input.accountId, input.contentMode ?? 'AUTOMATED', input.enabledPlatforms.length);
    return prisma.brand.upsert({
      where: { slug: input.slug },
      create: {
        accountId: input.accountId,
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
    const brand = await prisma.brand.findUniqueOrThrow({ where: { id } });
    const account = await prisma.account.findUniqueOrThrow({ where: { id: brand.accountId } });
    const limits = PLAN_LIMITS[account.plan as Plan];
    this.enforcePlatformCap(limits.maxPlatformsPerBrand, input.enabledPlatforms.length, account.plan);

    return prisma.brand.update({
      where: { id },
      data: {
        name: input.name,
        niche: input.niche,
        audience: input.audience,
        renderStyle: input.renderStyle,
        useAiBackground: input.useAiBackground ?? false,
        // Left as it is when the caller doesn't mention it — only the brand
        // settings form sends this.
        ...(input.useAiVideo === undefined ? {} : { useAiVideo: input.useAiVideo }),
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
      prisma.bestTimeProfile.deleteMany({ where: { brandId: id } }),
      prisma.brand.delete({ where: { id } }),
    ]);
  }
}
