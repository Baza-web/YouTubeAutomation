/**
 * What this app can create on Meta (paused), and what it cannot yet. Shown as
 * warnings before approval, and enforced again when the ad is created.
 */

export const META_GOALS: Record<string, { objective: string; optimization: string }> = {
  AWARENESS: { objective: 'OUTCOME_AWARENESS', optimization: 'REACH' },
  ENGAGEMENT: { objective: 'OUTCOME_ENGAGEMENT', optimization: 'POST_ENGAGEMENT' },
  TRAFFIC: { objective: 'OUTCOME_TRAFFIC', optimization: 'LINK_CLICKS' },
};

/** Currencies Meta counts without cents; amounts here are in cents, so these are refused rather than guessed. */
const NO_CENTS = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'PYG', 'UGX', 'XAF', 'XOF']);

export interface LaunchRuleInput {
  platform: string;
  objective: string;
  currency: string;
  endAt: Date | null;
  adAccount: { pageId: string | null };
  creative: { postResolutionId: string | null; assetRefId: string | null; destinationUrl: string | null; callToAction: string } | null;
}

/** Plain reasons this campaign cannot be created on Meta from here. Empty when it can. */
export function metaLaunchProblems(c: LaunchRuleInput, now = new Date()): string[] {
  if (c.platform !== 'META') return [];
  const out: string[] = [];
  if (!META_GOALS[c.objective]) {
    out.push(
      c.objective === 'SALES' || c.objective === 'LEADS'
        ? 'Sales and enquiry ads need a Meta pixel or a lead form, which are not set up here yet. Pick "More people see it", "More likes, comments and messages" or "More visits to a website", or make this one in Meta Ads Manager.'
        : 'This goal cannot be created on Meta from here yet.',
    );
  }
  if (c.creative?.postResolutionId) out.push('Promoting an existing post is not built yet. Pick the photo or video itself instead.');
  else if (c.creative && !c.creative.assetRefId) out.push('Pick a photo or video for the ad.');
  if (c.creative && !c.creative.destinationUrl?.startsWith('https://')) out.push('Ads made on Meta from here need a website link (https://) for people to go to.');
  if (c.creative && ['SEND_MESSAGE', 'WHATSAPP_MESSAGE'].includes(c.creative.callToAction)) out.push('Message buttons are not built yet. Pick another button, such as "Shop now" or "Learn more".');
  if (!c.adAccount.pageId) out.push('This ad account has no Facebook Page set, and every Meta ad runs as a Page.');
  if (NO_CENTS.has(c.currency.toUpperCase())) out.push(`Budgets in ${c.currency} are not supported here yet.`);
  if (c.endAt && c.endAt.getTime() <= now.getTime()) out.push('The end date has passed. Change the dates and send it for approval again.');
  return out;
}
