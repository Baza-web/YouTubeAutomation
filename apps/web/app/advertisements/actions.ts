'use server';

import { redirect } from 'next/navigation';
import {
  addAdAccount,
  answerDecision,
  refreshDecisions,
  saveTargeting,
  addDriveFolder,
  addLeadNote,
  archiveCampaign,
  assignLead,
  captureLead,
  createCampaign,
  createCreative,
  decideApproval,
  launchCampaign,
  markIdeaUsed,
  pickAsset,
  runAdAgentNow,
  decideInsight,
  setAgentBrandSettings,
  recordInvoice,
  recordSpend,
  removeAdAccount,
  removeContentSource,
  resolvePostUrl,
  seedInitialMetaMappings,
  setAdAccountDisabled,
  setBudget,
  setLeadStage,
  submitCampaign,
  toCents,
  saveCampaignCodes,
  updateAdAccount,
  updateAdSettings,
  updateCampaign,
  updateCreative,
  verifyAdAccount,
  linkMetaAdAccount,
  syncBrandAdsNow,
  startAdFromStudio,
  suggestAdWords,
  brandFor,
  type AdActor,
  type BudgetLevel,
  type CampaignInput,
  type AdWords,
} from '@baza/api/advertisements';
import { requireAdActor } from '../../lib/ad-actor';
import { socialConnectionService } from '@baza/api';

/**
 * Server actions for the Advertisements pages. Each one rebuilds the actor
 * from the sign-in cookie and hands the form's values to a service, which
 * checks brand access and permissions itself. The answer comes back as
 * ?ok= or ?err= on the page the form was on.
 */

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

function opt(fd: FormData, key: string): string | null {
  return str(fd, key) || null;
}

function list(fd: FormData, key: string): string[] {
  return fd.getAll(key).filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
}

function money(fd: FormData, key: string, label: string): number {
  const cents = toCents(str(fd, key));
  if (cents === null) throw Object.assign(new Error(`${label}: enter an amount like 25 or 25.50.`), { name: 'AdRuleError' });
  return cents;
}

/**
 * Which of a form's buttons was pressed; null when that did not arrive, which
 * must never count as either answer. Such a form must not have a field named
 * "id": React then drops the pressed button's value.
 */
function pressed<T extends string>(fd: FormData, key: string, options: readonly T[]): T | null {
  return options.find((option) => option === str(fd, key)) ?? null;
}
const UNCLEAR = () => Object.assign(new Error('Your answer did not arrive. Nothing was saved; press the button again.'), { name: 'AdRuleError' });

function backOf(fd: FormData): string {
  const back = str(fd, 'back');
  return back.startsWith('/advertisements') && !back.startsWith('//') ? back : '/advertisements';
}

function withMessage(path: string, key: 'ok' | 'err', text: string): string {
  const u = new URL(path, 'http://local');
  u.searchParams.delete('ok');
  u.searchParams.delete('err');
  u.searchParams.set(key, text.slice(0, 300));
  return u.pathname + u.search + u.hash;
}

async function act(fd: FormData, okText: string, fn: (actor: AdActor) => Promise<{ ok?: string; back?: string } | void>) {
  const actor = await requireAdActor();
  let target: string;
  try {
    const result = await fn(actor);
    target = withMessage(result?.back ?? backOf(fd), 'ok', result?.ok ?? okText);
  } catch (err) {
    const e = err as Error;
    if (e.name === 'AdRuleError') target = withMessage(backOf(fd), 'err', e.message);
    else if (e.name === 'AdAccessError') target = withMessage(backOf(fd), 'err', 'Not found, or not allowed for your sign-in.');
    else {
      // Never echo an unexpected error: it could carry details from an outside service.
      console.error('[advertisements] action failed:', e.name);
      target = withMessage(backOf(fd), 'err', 'Something went wrong. Try again in a moment.');
    }
  }
  redirect(target);
}

// ── Accounts ────────────────────────────────────────────────────────────
export async function seedMetaAccountsAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const results = await seedInitialMetaMappings(actor);
    const added = results.filter((r) => r.created).length;
    const unassigned = results.filter((r) => !r.brand).length;
    return { ok: `${added} supplied Meta account${added === 1 ? '' : 's'} added.${unassigned ? ` ${unassigned} still need a brand.` : ''}` };
  });
}

export async function addAdAccountAction(fd: FormData) {
  await act(fd, 'Ad account added. Press "Check access" to test it.', async (actor) => {
    await addAdAccount(actor, {
      brandId: opt(fd, 'brandId'),
      platform: str(fd, 'platform'),
      externalAccountId: str(fd, 'externalAccountId'),
      name: str(fd, 'name'),
      currency: str(fd, 'currency').toUpperCase(),
      pageId: opt(fd, 'pageId'),
      isPrimary: fd.get('isPrimary') === 'on',
    });
  });
}

export async function updateAdAccountAction(fd: FormData) {
  await act(fd, 'Ad account saved.', async (actor) => {
    await updateAdAccount(actor, str(fd, 'id'), {
      brandId: opt(fd, 'brandId'),
      name: str(fd, 'name') || undefined,
      pageId: fd.has('pageId') ? opt(fd, 'pageId') : undefined,
      isPrimary: fd.has('isPrimarySent') ? fd.get('isPrimary') === 'on' : undefined,
    });
  });
}

/** Which campaign code belongs to which brand, on an ad account several brands use. */
export async function saveCampaignCodesAction(fd: FormData) {
  await act(fd, 'Saved. The campaigns are sorted by brand. Nothing was changed on Facebook.', async (actor) => {
    const brandIds = fd.getAll('codeBrandId').map(String);
    await saveCampaignCodes(actor, str(fd, 'adAccountId'), fd.getAll('code').map((code, i) => ({ code: String(code), brandId: brandIds[i] ?? '' })));
  });
}

export async function verifyAdAccountAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const row = await verifyAdAccount(actor, str(fd, 'id'));
    return { ok: `${row.name}: ${row.statusNote ?? row.status}` };
  });
}

/** Links one of the brand's Facebook-login ad accounts to the brand (the list is asked for again on the server). */
export async function linkMetaAdAccountAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const row = await linkMetaAdAccount(actor, str(fd, 'brandId'), str(fd, 'externalAccountId'));
    return { ok: `${row.name} is now this brand's ad account. ${row.statusNote ?? ''}`.trim() };
  });
}

/** Signs this brand out of Facebook for ads. Nothing changes on Facebook or in the ad accounts themselves. */
export async function disconnectMetaLoginAction(fd: FormData) {
  await act(fd, 'Facebook for ads is disconnected for this brand. Its ad accounts stay listed here.', async (actor) => {
    const brand = await brandFor(actor, str(fd, 'brandId'), 'accounts.manage');
    if (actor.kind !== 'USER') throw new Error('not allowed');
    await socialConnectionService.disconnect(brand.id, 'META_ADS');
  });
}

export async function toggleAdAccountAction(fd: FormData) {
  await act(fd, 'Saved.', async (actor) => {
    await setAdAccountDisabled(actor, str(fd, 'id'), str(fd, 'disable') === '1');
  });
}

export async function removeAdAccountAction(fd: FormData) {
  await act(fd, 'Removed from this app. Nothing was changed on the platform.', async (actor) => {
    if (str(fd, 'confirm') !== 'yes') throw Object.assign(new Error('Tick the box to confirm.'), { name: 'AdRuleError' });
    await removeAdAccount(actor, str(fd, 'id'));
  });
}

// ── Content ─────────────────────────────────────────────────────────────
export async function addDriveFolderAction(fd: FormData) {
  await act(fd, 'Folder added. Only files inside it can be used.', async (actor) => {
    await addDriveFolder(actor, str(fd, 'brandId'), { folder: str(fd, 'folder'), name: opt(fd, 'name') ?? undefined, category: opt(fd, 'category') ?? undefined });
  });
}

export async function removeDriveFolderAction(fd: FormData) {
  await act(fd, 'Folder removed from this app. Nothing in Google Drive was touched.', async (actor) => {
    await removeContentSource(actor, str(fd, 'id'));
  });
}

export async function pickAssetAction(fd: FormData) {
  await act(fd, 'Added to this brand’s ad content.', async (actor) => {
    const sourceType = str(fd, 'sourceType') as 'DRIVE' | 'SOCIAL_POST' | 'MEDIA_LIBRARY';
    const platform = (opt(fd, 'platform') ?? undefined) as 'INSTAGRAM' | 'FACEBOOK' | undefined;
    const row = await pickAsset(actor, str(fd, 'brandId'), { sourceType, sourceRef: str(fd, 'sourceRef'), platform });
    // From the Ad Studio, a pick goes straight on to writing the words.
    if (str(fd, 'then') === 'words') {
      return { ok: 'Picked. Now write the words for the ad.', back: `/advertisements/studio?brand=${encodeURIComponent(row.brandId)}&asset=${encodeURIComponent(row.id)}#step-words` };
    }
  });
}

export async function resolvePostUrlAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const row = await resolvePostUrl(actor, str(fd, 'brandId'), str(fd, 'url'));
    const text =
      row.status === 'RESOLVED'
        ? row.eligible
          ? 'Found on this brand’s account, and it can be promoted.'
          : 'Found, but it cannot be promoted. The reasons are listed below.'
        : 'That post could not be used. The reason is listed below.';
    return { ok: text };
  });
}

// ── Creatives ───────────────────────────────────────────────────────────
export async function createCreativeAction(fd: FormData) {
  await act(fd, 'Creative saved.', async (actor) => {
    const source = str(fd, 'source'); // "asset:<id>" or "post:<id>"
    const [kind, id] = source.split(':');
    const row = await createCreative(actor, str(fd, 'brandId'), {
      platform: str(fd, 'platform'),
      name: str(fd, 'name'),
      assetRefId: kind === 'asset' ? id : null,
      postResolutionId: kind === 'post' ? id : null,
      primaryText: str(fd, 'primaryText'),
      headline: str(fd, 'headline'),
      description: str(fd, 'description'),
      callToAction: str(fd, 'callToAction'),
      destinationUrl: opt(fd, 'destinationUrl'),
      utm: { utm_source: str(fd, 'utm_source'), utm_medium: str(fd, 'utm_medium'), utm_campaign: str(fd, 'utm_campaign') },
      placements: list(fd, 'placements'),
    });
    if (str(fd, 'then') === 'budget') {
      return { ok: 'Ad saved. Now set the budget and dates.', back: `/advertisements/studio?brand=${encodeURIComponent(row.brandId)}&ad=${encodeURIComponent(row.id)}#step-budget` };
    }
  });
}

export async function updateCreativeAction(fd: FormData) {
  await act(fd, 'Creative saved. Campaigns using it need approving again.', async (actor) => {
    await updateCreative(actor, str(fd, 'id'), {
      name: str(fd, 'name'),
      primaryText: str(fd, 'primaryText'),
      headline: str(fd, 'headline'),
      description: str(fd, 'description'),
      callToAction: str(fd, 'callToAction'),
      destinationUrl: opt(fd, 'destinationUrl'),
      placements: list(fd, 'placements'),
    });
  });
}

// ── Campaigns ───────────────────────────────────────────────────────────
function campaignFields(fd: FormData): CampaignInput {
  return {
    adAccountId: str(fd, 'adAccountId'),
    name: str(fd, 'name'),
    objective: str(fd, 'objective'),
    creativeId: opt(fd, 'creativeId'),
    audience: {
      countries: str(fd, 'countries').split(/[\s,]+/).map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)),
      ageMin: Number(str(fd, 'ageMin')) || undefined,
      ageMax: Number(str(fd, 'ageMax')) || undefined,
    },
    placements: list(fd, 'placements'),
    dailyBudgetCents: money(fd, 'daily', 'Daily limit'),
    totalBudgetCents: money(fd, 'total', 'Total budget'),
    startAt: opt(fd, 'startAt') ? `${str(fd, 'startAt')}T00:00:00Z` : null,
    endAt: opt(fd, 'endAt') ? `${str(fd, 'endAt')}T23:59:59Z` : null,
  };
}

export async function createCampaignAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const row = await createCampaign(actor, str(fd, 'brandId'), campaignFields(fd));
    const ideaId = str(fd, 'ideaId');
    if (ideaId) await markIdeaUsed(actor, ideaId, row.id).catch(() => undefined);
    return { ok: 'Draft saved. Check it, then send it for approval.', back: `/advertisements/campaigns?brand=${row.brandId}&campaign=${row.id}` };
  });
}

export async function updateCampaignAction(fd: FormData) {
  await act(fd, 'Saved. If it was approved, it needs approving again.', async (actor) => {
    await updateCampaign(actor, str(fd, 'id'), campaignFields(fd));
  });
}

export async function submitCampaignAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const result = await submitCampaign(actor, str(fd, 'id'));
    return { ok: result.submitted ? 'Sent for approval. Someone other than you has to approve it.' : 'Not sent: fix the problems listed, then try again.' };
  });
}

export async function launchCampaignAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const view = await launchCampaign(actor, str(fd, 'id'));
    if (view.status === 'DONE') return { ok: 'Made on Meta, paused. Nothing runs until someone turns it on in Meta Ads Manager.' };
    if (view.status === 'WAITING_MEDIA') return { ok: view.note ?? 'Meta is still processing the video. Press Continue in a minute.' };
    if (view.status === 'CHECK_NEEDED') throw Object.assign(new Error(view.note ?? 'Made on Meta, but please look in Ads Manager before turning anything on.'), { name: 'AdRuleError' });
    throw Object.assign(new Error(view.note ?? 'It stopped part-way. Press Try again.'), { name: 'AdRuleError' });
  });
}

export async function archiveCampaignAction(fd: FormData) {
  await act(fd, 'Archived.', async (actor) => {
    await archiveCampaign(actor, str(fd, 'id'));
  });
}

// ── Budgets ─────────────────────────────────────────────────────────────
export async function setBudgetAction(fd: FormData) {
  await act(fd, 'Saved. An increase waits in Approvals until someone else approves it.', async (actor) => {
    const planned = str(fd, 'planned') ? money(fd, 'planned', 'Planned') : null;
    await setBudget(actor, {
      level: str(fd, 'level') as BudgetLevel,
      brandId: opt(fd, 'brandId'),
      platform: opt(fd, 'platform'),
      period: str(fd, 'period'),
      currency: str(fd, 'currency').toUpperCase(),
      plannedCents: planned,
      requestedCents: money(fd, 'requested', 'Requested'),
    });
  });
}

// ── Approvals ───────────────────────────────────────────────────────────
export async function decideApprovalAction(fd: FormData) {
  const decision = pressed(fd, 'decision', ['APPROVED', 'REJECTED']);
  await act(fd, decision === 'APPROVED' ? 'Approved.' : 'Rejected.', async (actor) => {
    if (!decision) throw UNCLEAR();
    await decideApproval(actor, str(fd, 'requestId'), decision, str(fd, 'note'));
  });
}

// ── Leads ───────────────────────────────────────────────────────────────
export async function captureLeadAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const r = await captureLead(actor, str(fd, 'brandId'), {
      sourcePlatform: str(fd, 'sourcePlatform') || 'MANUAL',
      campaignId: opt(fd, 'campaignId'),
      name: opt(fd, 'name'),
      phone: opt(fd, 'phone'),
      email: opt(fd, 'email'),
      country: opt(fd, 'country'),
    });
    return { ok: r.duplicateOf ? 'Saved, and linked to an earlier lead with the same contact.' : 'Lead saved.' };
  });
}

export async function leadStageAction(fd: FormData) {
  await act(fd, 'Stage updated.', async (actor) => {
    const sale = str(fd, 'saleValue') ? money(fd, 'saleValue', 'Sale value') : null;
    await setLeadStage(actor, str(fd, 'id'), str(fd, 'stage'), { saleValueCents: sale, currency: opt(fd, 'currency')?.toUpperCase() ?? null, note: str(fd, 'note') });
  });
}

export async function assignLeadAction(fd: FormData) {
  await act(fd, 'Assigned.', async (actor) => {
    await assignLead(actor, str(fd, 'id'), opt(fd, 'assignee'));
  });
}

export async function leadNoteAction(fd: FormData) {
  await act(fd, 'Note added.', async (actor) => {
    await addLeadNote(actor, str(fd, 'id'), str(fd, 'note'));
  });
}

// ── Billing ─────────────────────────────────────────────────────────────
export async function recordSpendAction(fd: FormData) {
  await act(fd, 'Spend recorded.', async (actor) => {
    await recordSpend(actor, {
      adAccountId: str(fd, 'adAccountId'),
      campaignId: opt(fd, 'campaignId'),
      day: str(fd, 'day'),
      amountCents: money(fd, 'amount', 'Amount'),
      currency: str(fd, 'currency').toUpperCase(),
      reference: str(fd, 'reference'),
    });
  });
}

export async function recordInvoiceAction(fd: FormData) {
  await act(fd, 'Invoice recorded.', async (actor) => {
    await recordInvoice(actor, {
      adAccountId: str(fd, 'adAccountId'),
      period: str(fd, 'period'),
      invoiceRef: str(fd, 'invoiceRef'),
      amountCents: money(fd, 'amount', 'Amount'),
      taxCents: str(fd, 'tax') ? money(fd, 'tax', 'Tax') : 0,
      currency: str(fd, 'currency').toUpperCase(),
    });
  });
}

// ── Settings ────────────────────────────────────────────────────────────
export async function updateAdSettingsAction(fd: FormData) {
  await act(fd, 'Settings saved.', async (actor) => {
    await updateAdSettings(actor, {
      allowSelfApproval: fd.get('allowSelfApproval') === 'on',
      alertThresholds: str(fd, 'alertThresholds').split(/[\s,]+/).filter(Boolean).map(Number),
      leadAssignees: str(fd, 'leadAssignees').split(/[\n,]+/),
    });
  });
}

// ── AI agents ───────────────────────────────────────────────────────────
export async function runAgentAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const result = await runAdAgentNow(actor, str(fd, 'brandId'), str(fd, 'agent'));
    return { ok: result.status === 'DONE' ? `Done. ${result.note}` : `It did not finish: ${result.note}` };
  });
}

export async function decideInsightAction(fd: FormData) {
  const decision = str(fd, 'decision') as 'SAVED' | 'DISMISSED' | 'NEW';
  const label = decision === 'SAVED' ? 'Kept.' : decision === 'DISMISSED' ? 'Dismissed.' : 'Moved back.';
  await act(fd, label, async (actor) => {
    await decideInsight(actor, str(fd, 'id'), decision);
  });
}

export async function agentSettingsAction(fd: FormData) {
  await act(fd, 'Saved.', async (actor) => {
    await setAgentBrandSettings(actor, str(fd, 'brandId'), { enabled: fd.get('enabled') === 'on', focus: str(fd, 'focus') });
  });
}

// ── Ads panel ───────────────────────────────────────────────────────────
export async function answerDecisionAction(fd: FormData) {
  const answer = pressed(fd, 'answer', ['yes', 'no']);
  await act(fd, answer === 'yes' ? 'Agreed. The agent remembers it. Nothing was changed on the ad platform.' : 'Noted. The agent learns from your answer.', async (actor) => {
    if (!answer) throw UNCLEAR();
    await answerDecision(actor, str(fd, 'suggestionId'), answer === 'yes', str(fd, 'reason'));
  });
}

export async function saveTargetingAction(fd: FormData) {
  await act(fd, 'Saved. The ad helpers use this from now on.', (actor) =>
    saveTargeting(actor, str(fd, 'brandId'), { customers: str(fd, 'customers'), areas: str(fd, 'areas'), products: str(fd, 'products'), goal: str(fd, 'goal'), avoid: str(fd, 'avoid') }),
  );
}

// ── Running ads (read-only mirror of Meta) ───────────────────────────────
export async function syncBrandAdsAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const results = await syncBrandAdsNow(actor, str(fd, 'brandId'));
    const done = results.filter((r) => r.status === 'DONE');
    // The ads panel's suggestions follow the fresh numbers.
    if (done.length) await refreshDecisions(actor.accountId).catch((err) => console.error('[ads-panel]', err));
    if (done.length === results.length) {
      const campaigns = done.reduce((n, r) => n + r.campaigns, 0);
      const ads = done.reduce((n, r) => n + r.ads, 0);
      return { ok: `Synced from Meta: ${campaigns} campaign${campaigns === 1 ? '' : 's'}, ${ads} ad${ads === 1 ? '' : 's'}. Nothing was changed on Meta.` };
    }
    const problem = results.find((r) => r.status !== 'DONE');
    throw Object.assign(new Error(`${done.length} of ${results.length} ad account${results.length === 1 ? '' : 's'} synced. ${problem?.note ?? ''}`.trim()), { name: 'AdRuleError' });
  });
}

// ── Ad Studio ───────────────────────────────────────────────────────────
export async function startAdAction(fd: FormData) {
  await act(fd, '', async (actor) => {
    const brandId = str(fd, 'brandId');
    const countries = [...list(fd, 'country'), ...str(fd, 'otherCountries').split(/[\s,]+/)].filter(Boolean);
    const result = await startAdFromStudio(actor, brandId, {
      creativeId: str(fd, 'creativeId'),
      adAccountId: str(fd, 'adAccountId'),
      objective: str(fd, 'objective'),
      dailyCents: money(fd, 'daily', 'Daily amount'),
      days: Number(str(fd, 'days')) || 0,
      countries,
      ageMin: Number(str(fd, 'ageMin')) || undefined,
      ageMax: Number(str(fd, 'ageMax')) || undefined,
      startDay: opt(fd, 'startDay') ?? undefined,
    });
    const back = `/advertisements/studio?brand=${encodeURIComponent(brandId)}#step-approval`;
    if (result.problems.length) {
      throw Object.assign(new Error(`Saved, but not sent yet: ${result.problems.join(' ')}`), { name: 'AdRuleError' });
    }
    if (result.sent) return { ok: 'Sent for approval. Someone other than you approves it next.', back };
    return {
      ok: result.budgetAsked
        ? 'Saved. This month’s budget was asked for too. Once someone else approves the budget, press “Send for approval” below.'
        : 'Saved. Press “Send for approval” below when the budget is ready.',
      back,
    };
  });
}

/** Three AI suggestions for the ad words. Nothing is saved: the person picks one, edits it and saves. */
export async function suggestAdWordsAction(brandId: string, assetId: string | null, note: string): Promise<{ options?: AdWords[]; error?: string }> {
  const actor = await requireAdActor();
  try {
    const result = await suggestAdWords(actor, brandId, { assetId, note });
    if (!result) return { error: 'AI suggestions are not available right now. Write the words yourself, or try again in a minute.' };
    return { options: result.options };
  } catch (err) {
    const e = err as Error;
    if (e.name === 'AdRuleError') return { error: e.message };
    return { error: 'Not found, or not allowed for your sign-in.' };
  }
}
