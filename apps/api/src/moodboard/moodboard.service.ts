import { prisma } from '../prisma/client.js';

export interface UpsertMoodboardInput {
  toneNotes?: string;
  contentPillars: string[];
  competitorLinks: string[];
  referenceImageUrls: string[];
}

/**
 * One moodboard per brand — the brainstorm step's only input besides the
 * brand's own niche/audience/enabledPlatforms. Upsert-by-brandId so the
 * dashboard's "fill in once, keep editing" form never has to branch on
 * whether a moodboard already exists.
 */
export class MoodboardService {
  async get(brandId: string) {
    return prisma.moodboard.findUnique({ where: { brandId } });
  }

  async upsert(brandId: string, input: UpsertMoodboardInput) {
    const data = {
      toneNotes: input.toneNotes,
      contentPillars: JSON.stringify(input.contentPillars),
      competitorLinks: JSON.stringify(input.competitorLinks),
      referenceImageUrls: JSON.stringify(input.referenceImageUrls),
    };
    return prisma.moodboard.upsert({
      where: { brandId },
      create: { brandId, ...data },
      update: data,
    });
  }
}
