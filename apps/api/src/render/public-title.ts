/**
 * Last clean-up for an AI-written title before it is stored as
 * ContentItem.topic, which YouTube posts as the video's public title.
 *
 * Added after the youtube-agent-skill title check (.claude/skills/yt-package)
 * was run over the real titles in the database: one Drive clip came back
 * titled "Red Ferrari at golden hour (off-niche for gems & jewelry, needs
 * human decision)" — the writer had put its note to the owner inside the
 * public title. Such notes belong in nicheReason, never in the title, so a
 * bracketed aside that reads like a note to the owner or the studio is
 * taken out here. Ordinary brackets such as "(cartoon)" are kept.
 *
 * Also keeps the title inside YouTube's hard 100-character limit, cut at a
 * word, so what the owner approves is what gets posted. (The publisher has
 * its own last-resort cut too.)
 */

const NOTE_WORDS =
  /\b(off[- ]?niche|niche|needs?|review|human|decision|placeholder|todo|tbd|note|operator|owner|approval|approve|flag(?:ged)?|unsure)\b/i;

const BRACKETED = /\s*[([]([^()[\]]*)[)\]]/g;

export const YOUTUBE_TITLE_MAX = 100;

export function publicTitle(raw: string): string {
  const original = raw.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  const withoutNotes = original
    .replace(BRACKETED, (whole, inner: string) => (NOTE_WORDS.test(inner) ? '' : whole))
    .replace(/\s+/g, ' ')
    .replace(/[\s,;:—–-]+$/, '')
    .trim();
  const title = withoutNotes || original;
  if (title.length <= YOUTUBE_TITLE_MAX) return title;
  const cut = title.slice(0, YOUTUBE_TITLE_MAX);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:—–-]+$/, '').trim();
}

const NOTE_LABEL =
  /^\s*(off[- ]?niche|niche mismatch|wrong niche|not (on|in) (the )?niche|do not post|don'?t post|flag(ged)?\b|note to|hold for)/i;
const NOTE_PHRASE =
  /\b(off[- ]?niche|niche mismatch|human (decision|approver|review)|the approver|operator review|do not post|before posting|recommend (re\w*|swap\w*|reject\w*|the approver)|needs? (a )?(human|review|decision))\b/i;

/**
 * True when the whole title is a note to the owner or the studio rather
 * than something a viewer should see ("OFF-NICHE FLAG: … recommend the
 * approver reject"). A bracketed note alone does not count — publicTitle()
 * already takes that out and what is left is a real title.
 */
export function looksLikeOwnerNote(title: string): boolean {
  const cleaned = publicTitle(title);
  return NOTE_LABEL.test(cleaned) || NOTE_PHRASE.test(cleaned);
}

/** What the writer is told when its title came back as a note. */
export const TITLE_IS_A_NOTE_FEEDBACK =
  'The title you wrote is a note to the owner, not a public title. YouTube would show it to viewers as-is. ' +
  'Write a short viewer-facing title for what the clip actually shows, and put any doubt about the niche in "nicheReason" only.';
