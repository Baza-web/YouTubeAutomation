import { loadGuideBrief } from '../agents/marketing-guide.js';
import { taughtLines } from './panel.service.js';
import { prisma } from '../prisma/client.js';
import { askClaude, firstJsonObject, modelLadder } from '../common/ai/claude.js';
import { AdAccessError, AdRuleError, brandFor, can, seesAllBrands, visibleBrands, type AdActor } from './access.js';
import { audit } from './audit.js';
import { COMMITTED_STATUSES, campaignRoom, scopeKeyOf, setBudget } from './budgets.service.js';
import { createCampaign, submitCampaign } from './campaigns.service.js';
import { AD_PLATFORMS, periodOf } from './platforms.js';
import { asObject } from './util.js';

/**
 * The Ad Studio: one guided page per brand, in the same shape as the
 * Content Engine's Human Studio. It adds no new powers. Every step calls
 * the existing services (Facebook login, ad accounts, content, creatives,
 * campaigns, budgets, approvals), so the same checks apply: brand access
 * on the server, a second person for every approval, nothing spent or
 * launched by itself.
 *
 * The directory works for any number of brands and ad accounts: counts
 * come from a handful of grouped queries, not one query per brand.
 */

export const STUDIO_STEPS = ['FACEBOOK', 'ACCOUNT', 'CONTENT', 'WORDS', 'CAMPAIGN', 'APPROVAL', 'LIVE'] as const;
export type StudioStep = (typeof STUDIO_STEPS)[number];

export const STUDIO_STEP_INFO: Record<StudioStep, { label: string; short: string }> = {
  FACEBOOK: { label: 'Sign in with Facebook', short: 'Facebook' },
  ACCOUNT: { label: 'Choose the ad account', short: 'Ad account' },
  CONTENT: { label: 'Pick a photo or video', short: 'Photo or video' },
  WORDS: { label: 'Write the words', short: 'Words' },
  CAMPAIGN: { label: 'Set budget and dates', short: 'Budget' },
  APPROVAL: { label: 'Approved by someone else', short: 'Approval' },
  LIVE: { label: 'Running on Meta', short: 'Live' },
};

export type StudioFilter = 'all' | 'attention' | 'live' | 'setup';

export interface StudioBrandCard {
  brandId: string;
  name: string;
  slug: string;
  niche: string;
  facebook: 'CONNECTED' | 'PENDING' | 'FAILED' | 'NOT_CONNECTED';
  facebookLabel: string | null;
  adAccounts: number;
  adAccountProblems: number;
  picked: number;
  savedAds: number;
  campaigns: number;
  approvedCampaigns: number;
  waitingApproval: number;
  needsFixing: number;
  runningOnMeta: number;
  adsWithIssues: number;
  newTips: number;
  urgentTips: number;
  done: Record<StudioStep, boolean>;
  /** The one thing to do next, or null when ads are running and nothing is waiting. */
  nextStep: StudioStep | null;
  needsAttention: boolean;
  attentionReasons: string[];
}

const ACCEPTED_OR_LATER = ['APPROVED', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'COMPLETED'];
const OPEN_CAMPAIGN = ['DRAFT', 'VALIDATION_REQUIRED', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'ACTIVE', 'PAUSED'];

function countBy<T>(rows: T[], key: (r: T) => string | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const k = key(r);
    if (k) out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

async function cardsFor(actor: AdActor, brands: Array<{ id: string; name: string; slug: string; niche: string }>): Promise<StudioBrandCard[]> {
  if (brands.length === 0) return [];
  const ids = brands.map((b) => b.id);
  const [logins, accounts, assets, creatives, campaigns, approvals, remote, badAds, tips] = await Promise.all([
    prisma.socialConnection.findMany({ where: { brandId: { in: ids }, platform: 'META_ADS' }, select: { brandId: true, status: true, externalLabel: true } }),
    prisma.adAccount.findMany({ where: { accountId: actor.accountId, brandId: { in: ids }, removedAt: null }, select: { brandId: true, status: true } }),
    prisma.adAssetRef.groupBy({ by: ['brandId'], where: { brandId: { in: ids } }, _count: { _all: true } }),
    prisma.adCreative.groupBy({ by: ['brandId'], where: { brandId: { in: ids }, status: { not: 'ARCHIVED' } }, _count: { _all: true } }),
    prisma.adCampaign.findMany({ where: { brandId: { in: ids }, status: { not: 'ARCHIVED' } }, select: { brandId: true, status: true } }),
    prisma.adApprovalRequest.findMany({ where: { accountId: actor.accountId, brandId: { in: ids }, status: 'PENDING' }, select: { brandId: true } }),
    prisma.adRemoteCampaign.findMany({ where: { accountId: actor.accountId, brandId: { in: ids }, goneAt: null }, select: { brandId: true, effectiveStatus: true } }),
    prisma.adRemoteAd.findMany({ where: { accountId: actor.accountId, brandId: { in: ids }, goneAt: null, effectiveStatus: { in: ['WITH_ISSUES', 'DISAPPROVED'] } }, select: { brandId: true } }),
    prisma.adInsight.findMany({ where: { accountId: actor.accountId, brandId: { in: ids }, status: 'NEW' }, select: { brandId: true, priority: true } }),
  ]);
  const loginOf = new Map(logins.map((l) => [l.brandId, l]));
  const accountCount = countBy(accounts.filter((a) => a.status !== 'DISABLED'), (a) => a.brandId);
  const accountProblems = countBy(accounts.filter((a) => a.status === 'ACCESS_ERROR'), (a) => a.brandId);
  const assetCount = new Map(assets.map((a) => [a.brandId, a._count._all]));
  const creativeCount = new Map(creatives.map((c) => [c.brandId, c._count._all]));
  const campaignCount = countBy(campaigns, (c) => c.brandId);
  const approvedCount = countBy(campaigns.filter((c) => ACCEPTED_OR_LATER.includes(c.status)), (c) => c.brandId);
  const fixCount = countBy(campaigns.filter((c) => c.status === 'VALIDATION_REQUIRED' || c.status === 'REJECTED'), (c) => c.brandId);
  const waiting = countBy(approvals, (a) => a.brandId);
  const remoteAny = countBy(remote, (r) => r.brandId);
  const running = countBy(remote.filter((r) => r.effectiveStatus === 'ACTIVE'), (r) => r.brandId);
  const issues = countBy(badAds, (a) => a.brandId);
  const tipCount = countBy(tips, (t) => t.brandId);
  const urgent = countBy(tips.filter((t) => t.priority === 'HIGH'), (t) => t.brandId);

  return brands.map((b) => {
    const login = loginOf.get(b.id);
    const fb = !login || login.status === 'DISCONNECTED' ? 'NOT_CONNECTED' : (login.status as StudioBrandCard['facebook']);
    const card = {
      brandId: b.id,
      name: b.name,
      slug: b.slug,
      niche: b.niche,
      facebook: (['CONNECTED', 'PENDING', 'FAILED'].includes(fb) ? fb : 'NOT_CONNECTED') as StudioBrandCard['facebook'],
      facebookLabel: login?.externalLabel ?? null,
      adAccounts: accountCount.get(b.id) ?? 0,
      adAccountProblems: accountProblems.get(b.id) ?? 0,
      picked: assetCount.get(b.id) ?? 0,
      savedAds: creativeCount.get(b.id) ?? 0,
      campaigns: (campaignCount.get(b.id) ?? 0) + (remoteAny.get(b.id) ?? 0),
      approvedCampaigns: approvedCount.get(b.id) ?? 0,
      waitingApproval: waiting.get(b.id) ?? 0,
      needsFixing: fixCount.get(b.id) ?? 0,
      runningOnMeta: running.get(b.id) ?? 0,
      adsWithIssues: issues.get(b.id) ?? 0,
      newTips: tipCount.get(b.id) ?? 0,
      urgentTips: urgent.get(b.id) ?? 0,
    };
    const done: Record<StudioStep, boolean> = {
      FACEBOOK: card.facebook === 'CONNECTED',
      ACCOUNT: card.adAccounts > 0,
      CONTENT: card.picked > 0 || card.savedAds > 0,
      WORDS: card.savedAds > 0,
      CAMPAIGN: card.campaigns > 0,
      APPROVAL: card.approvedCampaigns > 0 || card.runningOnMeta > 0,
      LIVE: card.runningOnMeta > 0,
    };
    let nextStep: StudioStep | null;
    if (!done.FACEBOOK) nextStep = 'FACEBOOK';
    else if (!done.ACCOUNT) nextStep = 'ACCOUNT';
    else if (card.runningOnMeta > 0 && card.waitingApproval === 0 && card.needsFixing === 0) nextStep = null;
    else nextStep = STUDIO_STEPS.find((s) => !done[s]) ?? null;
    const attentionReasons: string[] = [];
    if (card.adAccountProblems) attentionReasons.push(`${card.adAccountProblems} ad account${card.adAccountProblems > 1 ? 's' : ''} cannot be reached`);
    if (card.adsWithIssues) attentionReasons.push(`${card.adsWithIssues} ad${card.adsWithIssues > 1 ? 's' : ''} rejected or with issues on Meta`);
    if (card.needsFixing) attentionReasons.push(`${card.needsFixing} campaign${card.needsFixing > 1 ? 's' : ''} to fix`);
    if (card.urgentTips) attentionReasons.push(`${card.urgentTips} urgent tip${card.urgentTips > 1 ? 's' : ''}`);
    if (card.facebook === 'FAILED') attentionReasons.push('Facebook sign-in failed');
    return { ...card, done, nextStep, needsAttention: attentionReasons.length > 0, attentionReasons };
  });
}

/**
 * Every brand the actor may see, as Ad Studio cards: search by name or
 * niche, and filter. Sorted with what needs a person first.
 */
export async function adStudioDirectory(actor: AdActor, opts: { q?: string; show?: StudioFilter } = {}) {
  const all = await visibleBrands(actor);
  const cards = await cardsFor(actor, all);
  const q = (opts.q ?? '').trim().toLowerCase();
  const show = opts.show ?? 'all';
  const isAttention = (c: StudioBrandCard) => c.needsAttention || c.waitingApproval > 0;
  const isSetup = (c: StudioBrandCard) => !c.done.FACEBOOK || !c.done.ACCOUNT;
  const filtered = cards.filter(
    (c) =>
      (!q || c.name.toLowerCase().includes(q) || c.niche.toLowerCase().includes(q) || c.slug.includes(q)) &&
      (show === 'attention' ? isAttention(c) : show === 'live' ? c.runningOnMeta > 0 : show === 'setup' ? isSetup(c) : true),
  );
  const rank = (c: StudioBrandCard) => (c.needsAttention ? 0 : c.waitingApproval ? 1 : c.runningOnMeta ? 2 : c.done.ACCOUNT ? 3 : 4);
  filtered.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return {
    cards: filtered,
    totals: {
      brands: cards.length,
      live: cards.filter((c) => c.runningOnMeta > 0).length,
      attention: cards.filter(isAttention).length,
      setup: cards.filter(isSetup).length,
    },
  };
}

/** One brand's Ad Studio: its card plus what each step needs to show. */
export async function adStudioBrand(actor: AdActor, brandId: string, now = new Date()) {
  const brand = await brandFor(actor, brandId);
  const [card] = await cardsFor(actor, [brand]);
  const [accounts, assets, creatives, campaigns, approvals] = await Promise.all([
    prisma.adAccount.findMany({
      where: { accountId: actor.accountId, brandId, removedAt: null },
      orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }],
    }),
    prisma.adAssetRef.findMany({ where: { brandId }, orderBy: { createdAt: 'desc' }, take: 60 }),
    prisma.adCreative.findMany({ where: { brandId, status: { not: 'ARCHIVED' } }, include: { assetRef: true, postResolution: true }, orderBy: { createdAt: 'desc' }, take: 60 }),
    prisma.adCampaign.findMany({ where: { brandId, status: { in: [...OPEN_CAMPAIGN, 'REJECTED', 'FAILED'] } }, include: { creative: true, adAccount: true }, orderBy: { updatedAt: 'desc' }, take: 40 }),
    prisma.adApprovalRequest.findMany({ where: { accountId: actor.accountId, brandId, status: 'PENDING' }, orderBy: { createdAt: 'asc' } }),
  ]);
  const period = periodOf(now);
  const metaAccounts = accounts.filter((a) => a.platform === 'META' && a.status !== 'DISABLED');
  const currencies = [...new Set(metaAccounts.map((a) => a.currency))];
  const room = await Promise.all(currencies.map(async (currency) => ({ currency, ...(await campaignRoom(brandId, 'META', period, currency)) })));
  return {
    card,
    brand: { id: brand.id, name: brand.name, slug: brand.slug, niche: brand.niche },
    accounts,
    assets,
    creatives,
    campaigns: campaigns.map((c) => ({ ...c, waitingFor: approvals.filter((a) => a.subjectId === c.id).length > 0 })),
    approvals,
    budgetsWaiting: approvals.filter((a) => a.kind === 'BUDGET').length,
    period,
    room,
    canEdit: can(actor, 'creatives.edit'),
    canStart: can(actor, 'campaigns.edit') && can(actor, 'budgets.request'),
    canManageAccounts: can(actor, 'accounts.manage') && actor.kind === 'USER',
    minDailyCents: AD_PLATFORMS.META.minDailyBudgetCents,
  };
}

// ── Start an ad: budget, dates, who sees it ─────────────────────────────

export const STUDIO_GOALS = [
  { objective: 'AWARENESS', label: 'More people see it' },
  { objective: 'ENGAGEMENT', label: 'More likes, comments and messages' },
  { objective: 'TRAFFIC', label: 'More visits to a website' },
  { objective: 'SALES', label: 'More sales on a website' },
  { objective: 'LEADS', label: 'More enquiries' },
] as const;

export interface StartAdInput {
  creativeId: string;
  adAccountId: string;
  objective: string;
  dailyCents: number;
  days: number;
  countries: string[];
  ageMin?: number;
  ageMax?: number;
  /** YYYY-MM-DD; defaults to tomorrow. */
  startDay?: string;
}

/**
 * The studio's "Start the ad": makes a campaign draft from a saved ad with
 * plain settings, asks for any monthly budget it needs (each level goes to
 * someone else for approval), and sends the ad for approval as soon as the
 * budget allows it. Nothing reaches Meta here.
 */
export async function startAdFromStudio(actor: AdActor, brandId: string, input: StartAdInput, now = new Date()) {
  await brandFor(actor, brandId, 'campaigns.edit');
  const creative = await prisma.adCreative.findUnique({ where: { id: input.creativeId } });
  if (!creative || creative.brandId !== brandId || creative.status === 'ARCHIVED') throw new AdAccessError();
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 90) throw new AdRuleError('Run it for 1 to 90 days.');
  if (!Number.isSafeInteger(input.dailyCents) || input.dailyCents < AD_PLATFORMS.META.minDailyBudgetCents) {
    throw new AdRuleError(`The daily amount must be at least ${(AD_PLATFORMS.META.minDailyBudgetCents / 100).toFixed(2)}.`);
  }
  const countries = input.countries.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c));
  if (countries.length === 0) throw new AdRuleError('Pick at least one country.');
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const start = input.startDay ? new Date(`${input.startDay}T00:00:00Z`) : tomorrow;
  if (Number.isNaN(start.getTime())) throw new AdRuleError('That start date could not be read.');
  if (start < new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))) throw new AdRuleError('The start date is in the past.');
  const end = new Date(start.getTime() + input.days * 86_400_000 - 1000);
  const total = input.dailyCents * input.days;
  const goal = STUDIO_GOALS.find((g) => g.objective === input.objective);
  if (!goal) throw new AdRuleError('Pick what the ad is for.');

  const campaign = await createCampaign(actor, brandId, {
    adAccountId: input.adAccountId,
    name: `${creative.name} · ${start.toISOString().slice(0, 10)}`,
    objective: input.objective,
    creativeId: creative.id,
    audience: { countries, ageMin: input.ageMin || undefined, ageMax: input.ageMax || undefined },
    placements: [],
    dailyBudgetCents: input.dailyCents,
    totalBudgetCents: total,
    startAt: start,
    endAt: end,
  });

  let budgetAsked = false;
  try {
    budgetAsked = await askForRoom(actor, brandId, campaign.budgetPeriod, campaign.currency);
  } catch (err) {
    // The draft is kept; the reason (for example a budget kept in another currency) is shown to the person.
    if (err instanceof AdRuleError) return { campaignId: campaign.id, sent: false, budgetAsked: false, problems: [err.message] };
    throw err;
  }
  const room = await campaignRoom(brandId, 'META', campaign.budgetPeriod, campaign.currency, campaign.id);
  if (room.ok && room.remaining >= total) {
    const result = await submitCampaign(actor, campaign.id);
    return { campaignId: campaign.id, sent: result.submitted, budgetAsked, problems: result.submitted ? [] : result.issues.filter((i) => i.severity === 'error').map((i) => i.message) };
  }
  return { campaignId: campaign.id, sent: false, budgetAsked, problems: [] as string[] };
}

/**
 * Makes sure this month's budgets ask for enough room for every open ad of
 * the brand on Meta: the Meta budget, the brand budget above it and (for
 * someone who sees every brand) the account-wide limit. Only the requested
 * amounts go up; each increase waits for someone else's approval.
 */
async function askForRoom(actor: AdActor, brandId: string, period: string, currency: string): Promise<boolean> {
  const open = await prisma.adCampaign.aggregate({
    _sum: { totalBudgetCents: true },
    where: { brandId, platform: 'META', budgetPeriod: period, status: { in: [...COMMITTED_STATUSES, 'DRAFT', 'VALIDATION_REQUIRED', 'PENDING_APPROVAL'] } },
  });
  const neededMeta = open._sum.totalBudgetCents ?? 0;
  let asked = false;
  const metaRow = await prisma.adBudget.findUnique({ where: { scopeKey: scopeKeyOf(actor.accountId, 'PLATFORM', period, brandId, 'META') } });
  if (!metaRow || metaRow.requestedCents < neededMeta) {
    await setBudget(actor, { level: 'PLATFORM', brandId, platform: 'META', period, currency, requestedCents: neededMeta });
    asked = true;
  }
  const platformRows = await prisma.adBudget.aggregate({ _sum: { requestedCents: true }, where: { brandId, period, platform: { not: null } } });
  const neededBrand = platformRows._sum.requestedCents ?? 0;
  const brandRow = await prisma.adBudget.findUnique({ where: { scopeKey: scopeKeyOf(actor.accountId, 'BRAND', period, brandId) } });
  if (!brandRow || brandRow.requestedCents < neededBrand) {
    await setBudget(actor, { level: 'BRAND', brandId, period, currency, requestedCents: neededBrand });
    asked = true;
  }
  if (seesAllBrands(actor)) {
    const brandRows = await prisma.adBudget.aggregate({ _sum: { requestedCents: true }, where: { accountId: actor.accountId, period, brandId: { not: null }, platform: null } });
    const neededOrg = brandRows._sum.requestedCents ?? 0;
    const orgRow = await prisma.adBudget.findUnique({ where: { scopeKey: scopeKeyOf(actor.accountId, 'ORG', period) } });
    if (!orgRow || orgRow.requestedCents < neededOrg) {
      await setBudget(actor, { level: 'ORG', period, currency, requestedCents: neededOrg });
      asked = true;
    }
  }
  return asked;
}

// ── AI words ────────────────────────────────────────────────────────────

export interface AdWords {
  primaryText: string;
  headline: string;
  description: string;
}

export type AdWordsBrain = (req: { system: string; user: string }) => Promise<{ text: string; model: string } | null>;

const defaultWordsBrain: AdWordsBrain = async (req) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const answer = await askClaude({
    apiKey,
    models: modelLadder('AD_WORDS_MODEL', 'claude-opus-5-5'),
    system: req.system,
    content: req.user,
    maxTokens: 1500,
    effort: 'low',
    timeoutMs: 45_000,
    label: 'ad-words',
  });
  return answer ? { text: answer.text, model: answer.model } : null;
};

let wordsBrain: AdWordsBrain = defaultWordsBrain;
/** Tests swap in a fake; null puts the real one back. */
export function setAdWordsBrain(next: AdWordsBrain | null): void {
  wordsBrain = next ?? defaultWordsBrain;
}

const WORDS_SYSTEM = [
  'You write Facebook and Instagram ad copy for a small business.',
  'Write in plain, warm English. No hashtags in the headline. At most two emoji in the main text, none if the brand sounds formal.',
  'Never invent facts: no prices, discounts, offers, delivery promises, awards, stock levels or claims that are not in the brief.',
  'If the brief gives no offer, write about the product itself and invite people to look or ask.',
  'Main text: 1 to 3 short sentences, under 300 characters. Headline: under 40 characters. Description: under 60 characters.',
  'Answer with one JSON object only: {"options":[{"primaryText":"…","headline":"…","description":"…"}, …]} with exactly 3 different options.',
].join('\n');

/** Three suggested sets of ad words for a picked photo or video. The person edits and saves them; nothing is saved here. */
export async function suggestAdWords(actor: AdActor, brandId: string, input: { assetId?: string | null; note?: string }): Promise<{ options: AdWords[]; model: string } | null> {
  const brand = await brandFor(actor, brandId, 'creatives.edit');
  let what = '';
  if (input.assetId) {
    const asset = await prisma.adAssetRef.findUnique({ where: { id: input.assetId } });
    if (!asset || asset.brandId !== brandId) throw new AdAccessError();
    const meta = asObject(asset.metadata);
    const caption = typeof meta.caption === 'string' ? meta.caption : '';
    what = `The ad shows a ${asset.mediaType.toLowerCase()} named "${asset.name}"${caption ? ` whose caption was: "${caption.slice(0, 400)}"` : ''}.`;
  }
  const note = (input.note ?? '').trim().slice(0, 400);
  const user = [
    `Brand: ${brand.name}. What it sells or is about: ${brand.niche}.`,
    ...(await loadGuideBrief(brandId)),
    ...(await taughtLines(brandId)),
    what,
    note ? `What the person wants to say: ${note}` : 'The person gave no extra notes.',
  ]
    .filter(Boolean)
    .join('\n');
  const answer = await wordsBrain({ system: WORDS_SYSTEM, user }).catch(() => null);
  if (!answer) return null;
  const parsed = firstJsonObject(answer.text) as { options?: unknown } | null;
  const raw = Array.isArray(parsed?.options) ? parsed!.options : [];
  const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const options = raw
    .map((o) => asObject(o))
    .map((o) => ({ primaryText: clip(o.primaryText, 600), headline: clip(o.headline, 80), description: clip(o.description, 120) }))
    .filter((o) => o.primaryText && o.headline)
    .slice(0, 3);
  if (options.length === 0) return null;
  await audit(actor, 'creative.words_suggested', { type: 'Brand', id: brandId, brandId }, { model: answer.model, assetId: input.assetId ?? null });
  return { options, model: answer.model };
}
