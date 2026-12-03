import { prisma } from '../prisma/client.js';
import type { Audience, Platform } from '@baza/shared';

export interface RegisterBrandInput {
  slug: string;
  name: string;
  niche: string;
  audience: Audience;
  /** lemo-opuscar style slug, e.g. "paper-popup". Omit until chosen. */
  renderStyle?: string;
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
        enabledPlatforms: JSON.stringify(input.enabledPlatforms),
      },
      update: {
        name: input.name,
        niche: input.niche,
        audience: input.audience,
        renderStyle: input.renderStyle,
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
}
