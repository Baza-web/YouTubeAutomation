import { prisma } from '../../prisma/client.js';
import { AD_PLATFORMS, type AdPlatform } from '../platforms.js';
import { asObject, asStringArray, formatMoney } from '../util.js';

/**
 * What the advertisement agents are allowed to know about one brand, as a
 * numbered list of facts read straight from the database. The agents
 * reason only from these facts (plus, for the research agents, pages they
 * find on the open web), and an account recommendation must name the facts
 * it rests on; one that names none, or names a fact that is not here, is
 * dropped. Anything we do not have is written as "N/A", never as zero.
 *
 * Customer data stays out: leads are counted by stage, never named.
 */

export interface Fact {
  id: string;
  text: string;
  /** The record the fact is about, shown next to the advice that cites it. */
  ref?: { type: 'brand' | 'account' | 'campaign' | 'budget' | 'source' | 'asset'; id: string };
}

/** Something the app can see is missing or wrong, without any AI. */
export interface Gap {
  title: string;
  body: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  facts: string[];
}

export interface BrandFacts {
  brand: { id: string; accountId: string; name: string; niche: string; audience: string; enabledPlatforms: string[] };
  focus: string | null;
  toneNotes: string | null;
  contentPillars: string[];
  competitorLinks: string[];
  facts: Fact[];
  /** The brand's picked advertising content, for campaign ideas to point at. */
  assets: Array<{ id: string; name: string; mediaType: string; sourceType: string }>;
  /** Ad accounts of the same business that no brand has claimed yet. */
  unassignedAccounts: Array<{ id: string; name: string; platform: string }>;
  gaps: Gap[];
}

function parseJsonArray(text: string | null | undefined): string[] {
  try {
    return asStringArray(JSON.parse(text ?? '[]'));
  } catch {
    return [];
  }
}

function day(d: Date | null | undefined): string {
  return d ? d.toISOString().slice(0, 10) : 'never';
}

export async function brandFacts(brandId: string): Promise<BrandFacts> {
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, include: { moodboard: true } });
  const [settings, accounts, unassigned, campaigns, budgets, spend, leadsByStage, sources, assets, creatives] = await Promise.all([
    prisma.adAgentBrand.findUnique({ where: { brandId } }),
    prisma.adAccount.findMany({ where: { brandId, removedAt: null }, orderBy: { createdAt: 'asc' } }),
    prisma.adAccount.findMany({ where: { accountId: brand.accountId, brandId: null, removedAt: null }, orderBy: { createdAt: 'asc' } }),
    prisma.adCampaign.findMany({ where: { brandId, archivedAt: null }, orderBy: { createdAt: 'desc' }, take: 20 }),
    prisma.adBudget.findMany({ where: { brandId }, orderBy: { period: 'desc' }, take: 6 }),
    prisma.adSpendRecord.groupBy({ by: ['currency'], where: { brandId }, _sum: { amountCents: true }, _count: true }),
    prisma.adLead.groupBy({ by: ['stage'], where: { brandId, duplicateOfId: null }, _count: true }),
    prisma.adContentSource.findMany({ where: { brandId, removedAt: null } }),
    prisma.adAssetRef.findMany({ where: { brandId }, orderBy: { createdAt: 'desc' }, take: 40 }),
    prisma.adCreative.count({ where: { brandId, status: { not: 'ARCHIVED' } } }),
  ]);

  const enabledPlatforms = parseJsonArray(brand.enabledPlatforms);
  const facts: Fact[] = [];
  const gaps: Gap[] = [];
  const add = (text: string, ref?: Fact['ref']): string => {
    const id = `F${facts.length + 1}`;
    facts.push({ id, text, ref });
    return id;
  };

  const brandFact = add(
    `Brand "${brand.name}". Niche: ${brand.niche || 'N/A'}. Audience: ${brand.audience === 'MADE_FOR_KIDS' ? 'made for kids (child-directed)' : 'general'}. Posts to: ${enabledPlatforms.join(', ') || 'N/A'}. Facebook Page linked for posting: ${brand.facebookPageName ?? (brand.facebookPageId ? brand.facebookPageId : 'none')}.`,
    { type: 'brand', id: brand.id },
  );

  const unassignedFacts: string[] = [];
  for (const a of unassigned) {
    unassignedFacts.push(add(`Unassigned ad account in the same business: "${a.name}" (${a.platform}). No brand has claimed it yet.`, { type: 'account', id: a.id }));
  }
  if (accounts.length === 0) {
    const f = add('This brand has no ad account assigned.', { type: 'brand', id: brand.id });
    gaps.push({
      title: 'Give this brand an ad account',
      body: unassigned.length
        ? `Ads cannot be prepared for this brand until an ad account is assigned to it. ${unassigned.length} account(s) in this business have no brand yet (${unassigned.map((a) => a.name).join(', ')}); if one of them belongs to this brand, assign it under Ad accounts > Edit.`
        : 'Ads cannot be prepared for this brand until an ad account is added and assigned to it under Ad accounts.',
      priority: 'HIGH',
      facts: [f, ...unassignedFacts],
    });
  }
  for (const a of accounts) {
    const spec = AD_PLATFORMS[a.platform as AdPlatform];
    const f = add(
      `Ad account "${a.name}" on ${spec?.label ?? a.platform}, currency ${a.currency}, status ${a.status}${a.isPrimary ? ', primary' : ''}. Facebook Page id: ${a.pageId ?? 'not set'}. Access last checked: ${day(a.lastVerifiedAt)}. Performance data synced: ${a.lastSyncAt ? day(a.lastSyncAt) : 'never (no numbers available, N/A)'}. Note: ${a.statusNote ?? 'none'}.`,
      { type: 'account', id: a.id },
    );
    if (!a.lastVerifiedAt) {
      gaps.push({ title: `Check access for "${a.name}"`, body: 'The app has never confirmed it can read this ad account. Press "Check access" on Ad accounts once the Meta connection is set up.', priority: 'MEDIUM', facts: [f] });
    }
    if (a.platform === 'META' && !a.pageId) {
      gaps.push({ title: `Set the Facebook Page for "${a.name}"`, body: 'Meta ads run under a Facebook Page. Without one set here, no ad from this account can be prepared.', priority: 'HIGH', facts: [f] });
    }
    if (!['CONFIGURED', 'VERIFIED', 'ACTIVE'].includes(a.status)) {
      gaps.push({ title: `"${a.name}" needs attention`, body: `Its status is ${a.status}${a.statusNote ? `: ${a.statusNote}` : ''}.`, priority: 'HIGH', facts: [f] });
    }
  }

  if (campaigns.length === 0) add('No campaigns exist for this brand yet.', { type: 'brand', id: brand.id });
  for (const c of campaigns) {
    const issues = Array.isArray(c.validationIssues) ? (c.validationIssues as Array<{ message?: string }>).map((i) => i.message).filter(Boolean) : [];
    const aud = asObject(c.audience);
    const cf = add(
      `Campaign "${c.name}": ${c.platform} ${c.objective}, status ${c.status}, daily ${formatMoney(c.dailyBudgetCents, c.currency)}, total ${formatMoney(c.totalBudgetCents, c.currency)}, countries ${asStringArray(aud.countries).join(', ') || 'N/A'}, ages ${aud.ageMin ?? '?'}-${aud.ageMax ?? '?'}, creative ${c.creativeId ? 'chosen' : 'none'}, tracking ${Object.keys(asObject(c.tracking)).length ? 'set' : 'not set'}.${issues.length ? ` Open issues: ${issues.join('; ')}.` : ''}`,
      { type: 'campaign', id: c.id },
    );
    if (issues.length && ['DRAFT', 'VALIDATION_REQUIRED'].includes(c.status)) {
      gaps.push({ title: `Finish the campaign "${c.name}"`, body: `It cannot go for approval yet: ${issues.join('; ')}.`, priority: 'MEDIUM', facts: [cf] });
    }
  }

  if (budgets.length === 0) {
    const f = add('No advertising budget is set for this brand.', { type: 'brand', id: brand.id });
    if (accounts.length) gaps.push({ title: 'Set a monthly ad budget', body: 'No budget is set, so no campaign for this brand can be approved. Set one under Budgets; it then waits for a person to approve it.', priority: 'MEDIUM', facts: [f] });
  }
  for (const b of budgets) {
    add(
      `Budget ${b.period}${b.platform ? ` (${b.platform})` : ''}: planned ${formatMoney(b.plannedCents, b.currency)}, approved ${formatMoney(b.approvedCents, b.currency)}, waiting for approval ${formatMoney(b.requestedCents, b.currency)}.`,
      { type: 'budget', id: b.id },
    );
  }

  if (spend.length === 0) add('Recorded ad spend: N/A (nothing recorded yet).', { type: 'brand', id: brand.id });
  for (const s of spend) add(`Recorded ad spend so far: ${formatMoney(s._sum.amountCents ?? 0, s.currency)} over ${s._count} records.`, { type: 'brand', id: brand.id });

  const leadTotal = leadsByStage.reduce((n, l) => n + l._count, 0);
  add(
    leadTotal ? `Leads recorded: ${leadTotal} (${leadsByStage.map((l) => `${l.stage.toLowerCase()} ${l._count}`).join(', ')}).` : 'Leads recorded: N/A (none yet).',
    { type: 'brand', id: brand.id },
  );

  const noSource = sources.length === 0 ? add('No Google Drive folder is set as an advertising content source.', { type: 'brand', id: brand.id }) : null;
  for (const s of sources) add(`Content source: Drive folder "${s.name}"${s.category ? ` (${s.category})` : ''}, status ${s.status}.`, { type: 'source', id: s.id });
  const images = assets.filter((a) => a.mediaType === 'IMAGE').length;
  const videos = assets.filter((a) => a.mediaType === 'VIDEO').length;
  const assetFact = add(`Picked advertising content: ${assets.length} items (${images} images, ${videos} videos). Creatives prepared: ${creatives}.`, { type: 'brand', id: brand.id });

  if (noSource && assets.length === 0) {
    gaps.push({ title: 'Pick content to advertise', body: 'There is no Drive folder or picked post to build ads from. Add a Drive folder or check a post under Content library.', priority: 'LOW', facts: [noSource, assetFact] });
  }
  void brandFact;

  return {
    brand: { id: brand.id, accountId: brand.accountId, name: brand.name, niche: brand.niche, audience: brand.audience, enabledPlatforms },
    focus: settings?.focus ?? null,
    toneNotes: brand.moodboard?.toneNotes ?? null,
    contentPillars: parseJsonArray(brand.moodboard?.contentPillars),
    competitorLinks: parseJsonArray(brand.moodboard?.competitorLinks),
    facts,
    assets: assets.map((a) => ({ id: a.id, name: a.name, mediaType: a.mediaType, sourceType: a.sourceType })),
    unassignedAccounts: unassigned.map((a) => ({ id: a.id, name: a.name, platform: a.platform })),
    gaps,
  };
}

export function factsText(f: BrandFacts): string {
  return f.facts.map((fact) => `${fact.id}. ${fact.text}`).join('\n');
}
