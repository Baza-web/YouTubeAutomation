import type { Idea, IdeaGenerator, MoodboardContext } from './idea-generator.interface.js';
import { topicsToAvoid } from '../agents/idea-memory.js';

/**
 * Phase 3 stand-in for an LLM brainstorm call. Deterministic on purpose,
 * same reasoning as MockScriptWriter: never block a demo or test on an
 * external API key. Cycles through the brand's content pillars (or its
 * niche, if none are set yet) and enabled platforms.
 */
export class MockIdeaGenerator implements IdeaGenerator {
  async brainstorm(context: MoodboardContext, count: number): Promise<Idea[]> {
    const pillars = context.contentPillars.length > 0 ? context.contentPillars : [context.niche];
    const ideas: Idea[] = [];
    // Like the real generator, it never hands back a title the brand
    // already has, rejected or swapped out: it counts on past them.
    const avoid = topicsToAvoid(context.memory);
    let number = 0;
    for (let i = 0; i < count; i++) {
      const pillar = pillars[i % pillars.length];
      const platform = context.enabledPlatforms[i % context.enabledPlatforms.length];
      let topic = '';
      do {
        number += 1;
        topic = `${pillar} — idea #${number}`;
      } while (avoid.has(topic.toLowerCase()) && number < 10_000);
      ideas.push({
        topic,
        caption: `${pillar} content for ${context.niche}. (placeholder caption — set ANTHROPIC_API_KEY for real brainstorming)`,
        platform,
      });
    }
    return ideas;
  }
}
