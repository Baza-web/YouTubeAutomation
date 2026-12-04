export interface SkillPack {
  id: string;
  name: string;
  icon: string;
  tagline: string;
  toneNotes: string;
  contentPillars: string[];
  /** Maps to a fixed accent color in FfmpegVideoRenderer — see STYLE_COLORS. */
  renderStyle: string;
}

/**
 * A skill pack is a one-click starting point for a brand's AI Studio: a
 * pre-written tone + content pillars + a matching visual accent, so a new
 * brand goes from "just created" to "brainstorming real ideas" without
 * anyone hand-writing a moodboard first. Applying one (applySkillPack in
 * actions.ts) just overwrites the brand's tone/pillars/renderStyle — it's
 * a starting point, not a lock; the moodboard form underneath can still be
 * edited freely afterward.
 */
export const SKILL_PACKS: SkillPack[] = [
  {
    id: 'kids-nursery',
    name: 'Kids & Nursery Rhymes',
    icon: '🧸',
    tagline: 'Warm, playful, sing-along energy for the under-10 crowd.',
    toneNotes: 'warm, playful, short punchy sentences, gentle humor, encouraging',
    contentPillars: [
      'classic nursery rhymes with a twist',
      'counting & alphabet songs',
      'bedtime wind-down tunes',
      'silly animal sounds',
    ],
    renderStyle: 'kids-bright',
  },
  {
    id: 'beauty-jewel',
    name: 'Beauty & Jewelry',
    icon: '💎',
    tagline: 'Elegant, aspirational, expert-but-approachable.',
    toneNotes: 'elegant, confident, a little luxurious, informative not salesy',
    contentPillars: ['gem & stone facts', 'how to spot quality', 'styling tips', 'before/after transformations'],
    renderStyle: 'elegant-jewel',
  },
  {
    id: 'comedy-shorts',
    name: 'Comedy Shorts',
    icon: '😂',
    tagline: 'Fast, punchy, meme-paced laughs.',
    toneNotes: 'fast-paced, witty, unexpected punchlines, relatable everyday chaos',
    contentPillars: [
      'relatable daily struggles',
      'unexpected twist endings',
      'pov skits',
      'things nobody asked but everyone relates to',
    ],
    renderStyle: 'comedy-pop',
  },
  {
    id: 'finance-tips',
    name: 'Finance & Money Tips',
    icon: '💰',
    tagline: 'Trustworthy, clear, no-jargon money advice.',
    toneNotes: 'clear, trustworthy, no jargon, practical, slightly urgent',
    contentPillars: ['saving hacks', 'common money mistakes', 'simple investing explainers', 'myth-busting'],
    renderStyle: 'finance-trust',
  },
  {
    id: 'fitness-energy',
    name: 'Fitness & Energy',
    icon: '🔥',
    tagline: 'High-energy, motivating, no-excuses coaching voice.',
    toneNotes: 'high energy, motivating, direct, no excuses, encouraging',
    contentPillars: ['quick home workouts', 'form fixes', 'motivation & mindset', 'myth-busting nutrition'],
    renderStyle: 'fitness-energy',
  },
  {
    id: 'cozy-recipes',
    name: 'Cozy Recipes',
    icon: '🍲',
    tagline: 'Comforting, homey, slow-down-and-enjoy vibe.',
    toneNotes: 'cozy, comforting, homey, unhurried, sensory descriptions',
    contentPillars: ['5-ingredient comfort meals', 'budget-friendly dinners', 'leftover makeovers', 'seasonal favorites'],
    renderStyle: 'cozy-recipe',
  },
  {
    id: 'lifestyle-vlog',
    name: 'Lifestyle & Vlogs',
    icon: '🎞️',
    tagline: 'Real moments from your own footage, captioned and ready to post.',
    toneNotes: 'warm, personal, conversational, first-person, down-to-earth',
    contentPillars: ['day-in-the-life moments', 'behind-the-scenes clips', 'little wins & routines', 'things worth sharing'],
    renderStyle: 'lifestyle-warm',
  },
];
