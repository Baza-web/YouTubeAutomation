import { Composio } from '@composio/core';
import { prisma } from '../prisma/client.js';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import { AdAccessError, AdRuleError, assertCan, brandFor, type AdActor } from './access.js';
import { audit } from './audit.js';
import { usedBy } from './shared-accounts.js';
import { isCurrency } from './platforms.js';

/**
 * Each brand's own Facebook sign-in for its Meta ad accounts.
 *
 * A brand connects Facebook from its Setup tab or from Advertisements →
 * Ad accounts. The sign-in happens on Facebook's own page (through the
 * connection service the site already uses), so this app never sees a
 * password, and the token stays with the connection service: it is never
 * stored here, logged or sent to the browser.
 *
 * Different brands can use different Facebook logins. A brand's sign-in can
 * only list the ad accounts it may use (one read-only tool is allowed for
 * it); an ad account is linked to a brand only when it is on that list, so
 * nobody can type in an account id their login cannot reach.
 */

/** Meta's numeric account_status codes. */
const META_ACCOUNT_STATUS: Record<number, string> = {
  1: 'ACTIVE',
  2: 'DISABLED',
  3: 'UNSETTLED',
  7: 'PENDING_RISK_REVIEW',
  8: 'PENDING_SETTLEMENT',
  9: 'IN_GRACE_PERIOD',
  100: 'PENDING_CLOSURE',
  101: 'CLOSED',
  201: 'ANY_ACTIVE',
  202: 'ANY_CLOSED',
};

export interface MetaLoginAdAccount {
  /** Digits only, without "act_". */
  externalAccountId: string;
  name: string;
  currency: string | null;
  /** ACTIVE, DISABLED, … or null when Meta did not say. */
  accountStatus: string | null;
  businessName: string | null;
}

export interface MetaLoginStatus {
  /** NOT_CONNECTED | PENDING | CONNECTED | FAILED */
  status: string;
  /** Who signed in, as Facebook names them. */
  label: string | null;
  connectedAt: Date | null;
}

export interface MetaLoginGateway {
  isConfigured(): boolean;
  status(brandId: string): Promise<MetaLoginStatus>;
  /** The ad accounts the brand's own sign-in may use. Throws when Meta cannot be asked. */
  listAdAccounts(brand: { id: string; slug: string }): Promise<MetaLoginAdAccount[]>;
}

/** Turns Meta's answer into accounts, ignoring anything that does not look like one. */
export function parseMetaAdAccounts(data: unknown): MetaLoginAdAccount[] {
  const root = (data ?? {}) as Record<string, unknown>;
  const candidates = [root.data, (root.response_data as Record<string, unknown> | undefined)?.data, root.accounts, root];
  const list = candidates.find((c): c is unknown[] => Array.isArray(c)) ?? [];
  const out: MetaLoginAdAccount[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const id = String(entry.account_id ?? entry.id ?? '').replace(/^act_/i, '');
    if (!/^\d{5,20}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const code = typeof entry.account_status === 'number' ? entry.account_status : Number(entry.account_status);
    const business = entry.business as Record<string, unknown> | undefined;
    out.push({
      externalAccountId: id,
      name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim().slice(0, 120) : `Ad account ${id}`,
      currency: typeof entry.currency === 'string' && isCurrency(entry.currency) ? entry.currency : null,
      accountStatus: Number.isFinite(code) ? (META_ACCOUNT_STATUS[code] ?? `CODE_${code}`) : null,
      businessName:
        typeof entry.business_name === 'string' && entry.business_name
          ? entry.business_name
          : typeof business?.name === 'string'
            ? business.name
            : null,
    });
  }
  return out;
}

class ComposioMetaLoginGateway implements MetaLoginGateway {
  private readonly connections = new SocialConnectionService(process.env.COMPOSIO_API_KEY);
  private readonly composio = process.env.COMPOSIO_API_KEY ? new Composio({ apiKey: process.env.COMPOSIO_API_KEY }) : null;

  isConfigured(): boolean {
    return this.composio !== null;
  }

  async status(brandId: string): Promise<MetaLoginStatus> {
    if (!this.connections.isConfigured) return { status: 'NOT_CONNECTED', label: null, connectedAt: null };
    const view = (await this.connections.listForBrand(brandId)).find((v) => v.platform === 'META_ADS');
    return { status: view?.status ?? 'NOT_CONNECTED', label: view?.externalLabel ?? null, connectedAt: view?.connectedAt ?? null };
  }

  async listAdAccounts(brand: { id: string; slug: string }): Promise<MetaLoginAdAccount[]> {
    if (!this.composio) throw new AdRuleError('Connections are not set up on this server.');
    const connected = await this.connections.getConnectedAccount(brand.id, 'META_ADS');
    if (!connected) throw new AdRuleError('This brand has not connected Facebook for ads yet.');
    const session = await this.composio.create(brand.slug, {
      toolkits: ['metaads'],
      connectedAccounts: { metaads: connected.composioConnectedAccountId },
    });
    const result = await session.execute('METAADS_GET_AD_ACCOUNTS', {
      fields: 'id,account_id,name,currency,account_status,business_name',
      limit: 200,
    });
    if (result.resultType !== 'completed') throw new AdRuleError('Facebook did not return the ad accounts. Try again in a moment.');
    return parseMetaAdAccounts(result.data);
  }
}

let gateway: MetaLoginGateway = new ComposioMetaLoginGateway();

/** Tests swap in a fake; null puts the real one back. */
export function setMetaLoginGateway(next: MetaLoginGateway | null): void {
  gateway = next ?? new ComposioMetaLoginGateway();
}

export function metaLoginGateway(): MetaLoginGateway {
  return gateway;
}

export interface BrandMetaLoginView extends MetaLoginStatus {
  configured: boolean;
  /** Only when connected and Meta answered. */
  accounts: Array<MetaLoginAdAccount & { linked: 'THIS_BRAND' | 'OTHER_BRAND' | 'UNASSIGNED' | 'NO'; adAccountId: string | null }>;
  /** Why the list is empty or missing, in plain words. */
  note: string | null;
}

/** The brand's Facebook sign-in for ads, and the ad accounts it can use. Read-only. */
export async function brandMetaLogin(actor: AdActor, brandId: string, opts: { listAccounts?: boolean } = {}): Promise<BrandMetaLoginView> {
  const brand = await brandFor(actor, brandId);
  const gw = metaLoginGateway();
  if (!gw.isConfigured()) {
    return { configured: false, status: 'NOT_CONNECTED', label: null, connectedAt: null, accounts: [], note: 'Connections are not set up on this server.' };
  }
  const status = await gw.status(brand.id);
  const view: BrandMetaLoginView = { configured: true, ...status, accounts: [], note: null };
  if (status.status !== 'CONNECTED' || opts.listAccounts === false) return view;
  let found: MetaLoginAdAccount[];
  try {
    found = await gw.listAdAccounts({ id: brand.id, slug: brand.slug });
  } catch (err) {
    view.note = err instanceof AdRuleError ? err.message : 'Facebook could not be asked for the ad accounts just now. Try again in a moment.';
    return view;
  }
  if (found.length === 0) {
    view.note = 'This Facebook login cannot use any ad account. Ask the ad account owner to add this person in Meta Business Settings, then press Refresh.';
    return view;
  }
  const rows = await prisma.adAccount.findMany({
    where: { accountId: actor.accountId, platform: 'META', removedAt: null, externalAccountId: { in: found.map((a) => a.externalAccountId) } },
    select: { id: true, brandId: true, externalAccountId: true, campaignCodes: true },
  });
  const byId = new Map(rows.map((r) => [r.externalAccountId, r]));
  view.accounts = found.map((a) => {
    const row = byId.get(a.externalAccountId);
    return {
      ...a,
      adAccountId: row?.id ?? null,
      linked: !row ? 'NO' : usedBy(row, [brand.id]) ? 'THIS_BRAND' : row.brandId ? 'OTHER_BRAND' : 'UNASSIGNED',
    };
  });
  return view;
}

/**
 * Links one of the brand's Facebook-login ad accounts to the brand. The id
 * must be on the list that login returns right now (asked again here, not
 * taken from the form). An account the business already has without a
 * brand is given to this brand; one that belongs to another brand is left
 * alone. Nothing is changed on Meta.
 */
export async function linkMetaAdAccount(actor: AdActor, brandId: string, externalAccountId: string) {
  assertCan(actor, 'accounts.manage');
  if (actor.kind !== 'USER') throw new AdAccessError();
  const brand = await brandFor(actor, brandId, 'accounts.manage');
  const id = String(externalAccountId ?? '').trim().replace(/^act_/i, '');
  if (!/^\d{5,20}$/.test(id)) throw new AdRuleError('That ad account id looks wrong.');

  const gw = metaLoginGateway();
  const status = await gw.status(brand.id);
  if (status.status !== 'CONNECTED') throw new AdRuleError('Connect Facebook for this brand first.');
  const found = (await gw.listAdAccounts({ id: brand.id, slug: brand.slug })).find((a) => a.externalAccountId === id);
  if (!found) throw new AdRuleError("This brand's Facebook login cannot use that ad account. Refresh the list and pick from it.");

  const accountStatus = found.accountStatus;
  const checked = {
    status: accountStatus === 'ACTIVE' ? 'VERIFIED' : 'ACCESS_ERROR',
    statusNote:
      accountStatus === 'ACTIVE'
        ? `Reachable and active through ${status.label ? `${status.label}'s` : "this brand's"} Facebook login.`
        : `Reachable through this brand's Facebook login, but Meta reports the account as ${accountStatus ?? 'N/A'}.`,
    lastVerifiedAt: new Date(),
  };

  const existing = await prisma.adAccount.findUnique({
    where: { accountId_platform_externalAccountId: { accountId: actor.accountId, platform: 'META', externalAccountId: id } },
  });
  if (existing && !existing.removedAt && existing.brandId && existing.brandId !== brand.id) {
    throw new AdRuleError('That ad account already belongs to another brand. Change it there first if it should move.');
  }

  const row = existing
    ? await prisma.adAccount.update({
        where: { id: existing.id },
        data: {
          brandId: brand.id,
          removedAt: null,
          ...(existing.removedAt ? { name: found.name, isPrimary: false } : {}),
          ...(found.currency ? { currency: found.currency } : {}),
          ...(existing.status === 'DISABLED' ? {} : checked),
        },
      })
    : await prisma.adAccount.create({
        data: {
          accountId: actor.accountId,
          brandId: brand.id,
          platform: 'META',
          externalAccountId: id,
          name: found.name,
          // Meta names the currency; if it did not, USD is only a placeholder the person can edit.
          currency: found.currency ?? 'USD',
          createdBy: actor.id,
          ...checked,
        },
      });
  await audit(actor, 'ad_account.linked_from_login', { type: 'AdAccount', id: row.id, brandId: brand.id }, { externalAccountId: id, previousBrandId: existing?.brandId ?? null });
  return row;
}

/**
 * Checks a Meta account through its brand's own Facebook login, when the
 * brand has one. Null when it has none (the caller falls back to the
 * server-wide token).
 */
export async function checkThroughBrandLogin(brand: { id: string; slug: string }, externalAccountId: string): Promise<{ status: 'VERIFIED' | 'ACCESS_ERROR'; note: string; currency?: string } | null> {
  const gw = metaLoginGateway();
  if (!gw.isConfigured()) return null;
  const status = await gw.status(brand.id).catch(() => null);
  if (status?.status !== 'CONNECTED') return null;
  let list: MetaLoginAdAccount[];
  try {
    list = await gw.listAdAccounts(brand);
  } catch {
    return { status: 'ACCESS_ERROR', note: "Facebook could not be asked through this brand's login just now." };
  }
  const found = list.find((a) => a.externalAccountId === externalAccountId);
  if (!found) return { status: 'ACCESS_ERROR', note: "This brand's Facebook login can no longer use this ad account." };
  return found.accountStatus === 'ACTIVE'
    ? { status: 'VERIFIED', note: "Reachable and active through this brand's Facebook login.", currency: found.currency ?? undefined }
    : { status: 'ACCESS_ERROR', note: `Reachable, but Meta reports the account as ${found.accountStatus ?? 'N/A'}.`, currency: found.currency ?? undefined };
}
