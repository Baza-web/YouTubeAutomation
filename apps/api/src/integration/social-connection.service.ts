import { Composio } from '@composio/core';
import { prisma } from '../prisma/client.js';

// GOOGLE_DRIVE isn't a publish target like the other three — it's a content
// *source* (see drive-source.ts) — but it goes through the exact same
// Composio OAuth connect/disconnect flow, so it reuses this list and the
// generic /api/connections/* routes rather than duplicating them.
//
// META_ADS is the same: not a publish target but a brand's own Facebook
// sign-in for its Meta ad accounts (Advertisements). It is per brand, not
// per business, because each brand may use a different Facebook login for
// its ad accounts. It may only read (see EXECUTABLE_TOOLS).
export const CONNECTABLE_PLATFORMS = ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'GOOGLE_DRIVE', 'META_ADS'] as const;
export type ConnectablePlatform = (typeof CONNECTABLE_PLATFORMS)[number];

const TOOLKIT_SLUG: Record<ConnectablePlatform, string> = {
  YOUTUBE: 'youtube',
  INSTAGRAM: 'instagram',
  FACEBOOK: 'facebook',
  TIKTOK: 'tiktok',
  GOOGLE_DRIVE: 'googledrive',
  META_ADS: 'metaads',
};

// Composio defaults a freshly-created (or never-explicitly-granted) managed
// auth config's toolAccessConfig.toolsAvailableForExecution to an empty
// array, which silently blocks every execute() call against accounts under
// it even though the connected account itself shows ACTIVE. Only toolkits
// this app actually calls tools against need an entry here — TikTok still
// has no real publisher (see composio-instagram-publisher.ts's sibling
// comment on TikTok's own audit requirement), so it's left out.
const EXECUTABLE_TOOLS: Partial<Record<ConnectablePlatform, string[]>> = {
  YOUTUBE: ['YOUTUBE_MULTIPART_UPLOAD_VIDEO'],
  INSTAGRAM: ['INSTAGRAM_GET_USER_INFO', 'INSTAGRAM_POST_IG_USER_MEDIA', 'INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH', 'INSTAGRAM_GET_IG_MEDIA'],
  FACEBOOK: ['FACEBOOK_LIST_MANAGED_PAGES', 'FACEBOOK_CREATE_VIDEO_POST'],
  GOOGLE_DRIVE: ['GOOGLEDRIVE_FIND_FILE', 'GOOGLEDRIVE_DOWNLOAD_FILE'],
  // Read-only on purpose: listing the ad accounts this login can use, and
  // reading their campaigns, ads and numbers, is all the app may do with it.
  // Nothing that creates, edits, pauses or spends is allowed here, so even a
  // coding mistake cannot change an ad account through this sign-in.
  META_ADS: ['METAADS_GET_AD_ACCOUNTS', 'METAADS_LIST_CAMPAIGNS', 'METAADS_LIST_ADS', 'METAADS_GET_INSIGHTS'],
};

const SIGN_IN_NAME: Record<ConnectablePlatform, string> = {
  YOUTUBE: 'YouTube',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
  GOOGLE_DRIVE: 'Google Drive',
  META_ADS: 'Facebook ads',
};

/**
 * What to tell the person when a sign-in could not be started. The sign-in
 * service answers with a block of JSON; that is for the server log, never
 * for the page.
 */
export function plainConnectionError(platform: ConnectablePlatform, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const name = SIGN_IN_NAME[platform] ?? platform;
  if (/DefaultAuthConfigNotFound|does not have managed credentials/i.test(raw)) {
    // The sign-in service has no app of its own for this platform (TikTok
    // is the one today): the business has to register its own with the
    // platform once, and enter the two keys in the sign-in service.
    return `${name} sign-in is not set up yet, so nobody can connect ${name} for now. Nothing is wrong with your ${name} account. ${name} needs a one-time set-up first: the business's own ${name} developer app, added to the sign-in service. Until then the other accounts work as normal.`;
  }
  if (/^\s*\d{3}\s*\{/.test(raw) || raw.trim().startsWith('{')) {
    const code = raw.match(/^\s*(\d{3})/)?.[1];
    return `The ${name} sign-in could not be started${code ? ` (the sign-in service answered ${code})` : ''}. Try again in a minute.`;
  }
  return raw;
}

/**
 * CHOOSE_PAGE is Facebook-only: the business is signed in to Facebook but
 * this brand has not picked which Page it posts to yet. It is not
 * CONNECTED — nothing can be posted until a Page is chosen.
 */
export type SocialConnectionStatus = 'NOT_CONNECTED' | 'PENDING' | 'CONNECTED' | 'FAILED' | 'CHOOSE_PAGE';

export interface SocialConnectionView {
  platform: ConnectablePlatform;
  status: SocialConnectionStatus;
  externalLabel: string | null;
  connectedAt: Date | null;
}

/**
 * Platforms where one sign-in belongs to the whole business instead of to
 * one brand. A single Facebook login manages many Pages, so the business
 * signs in once (AccountConnection) and every brand picks its own Page.
 */
export const SHARED_LOGIN_PLATFORMS: readonly ConnectablePlatform[] = ['FACEBOOK'];

export interface FacebookPageOption {
  id: string;
  name: string;
  category: string | null;
  /** False when this login may see the Page but not post to it. */
  canPost: boolean;
}

/** The connection service's user id for a business-wide sign-in — never a brand's slug. */
function sharedLoginUserId(accountId: string): string {
  return `account-${accountId}`;
}

/**
 * Per-brand OAuth connections to YouTube/Instagram/Facebook, brokered
 * through Composio: Composio hosts the real provider login page and hands
 * back a token, so this app never sees or stores a password. One Composio
 * "user" per brand (brand.slug) keeps each brand's connected account
 * independent — the same isolation principle brand scoping applies
 * everywhere else in this app.
 */
export class SocialConnectionService {
  private readonly composio: Composio | null;

  constructor(apiKey: string | undefined) {
    this.composio = apiKey ? new Composio({ apiKey }) : null;
  }

  get isConfigured(): boolean {
    return this.composio !== null;
  }

  private requireComposio(): Composio {
    if (!this.composio) {
      throw new Error('COMPOSIO_API_KEY is not set — social connections cannot be started.');
    }
    return this.composio;
  }

  async listForBrand(brandId: string): Promise<SocialConnectionView[]> {
    return (await this.listForBrands([brandId])).get(brandId)!;
  }

  /** As stored, for several brands at once. Asks no platform anything. The caller has already checked who may see these brands. */
  async listForBrands(brandIds: string[]): Promise<Map<string, SocialConnectionView[]>> {
    const [rows, brands] = await Promise.all([
      prisma.socialConnection.findMany({ where: { brandId: { in: brandIds } } }),
      prisma.brand.findMany({
        where: { id: { in: brandIds } },
        select: { id: true, accountId: true, facebookPageId: true, facebookPageName: true },
      }),
    ]);
    const sharedRows = brands.length
      ? await prisma.accountConnection.findMany({ where: { accountId: { in: [...new Set(brands.map((brand) => brand.accountId))] } } })
      : [];
    return new Map(
      brandIds.map((brandId) => {
        const brand = brands.find((one) => one.id === brandId) ?? null;
        const byPlatform = new Map(rows.filter((row) => row.brandId === brandId).map((row) => [row.platform, row]));
        const sharedByPlatform = new Map(sharedRows.filter((row) => row.accountId === brand?.accountId).map((row) => [row.platform, row]));
        return [
          brandId,
          CONNECTABLE_PLATFORMS.map((platform): SocialConnectionView => {
            if (SHARED_LOGIN_PLATFORMS.includes(platform)) return sharedView(platform, sharedByPlatform.get(platform), brand);
            const row = byPlatform.get(platform);
            // A DISCONNECTED row is kept for audit but reads the same as never
            // having connected — the operator can just hit Connect again.
            const status: SocialConnectionStatus =
              !row || row.status === 'DISCONNECTED' ? 'NOT_CONNECTED' : (row.status as SocialConnectionStatus);
            return { platform, status, externalLabel: row?.externalLabel ?? null, connectedAt: row?.connectedAt ?? null };
          }),
        ];
      }),
    );
  }

  /**
   * The connected account this brand posts through on a platform, or null
   * if it cannot post there yet. `userId` is who the connection service
   * knows the sign-in as: the brand itself for a per-brand sign-in, the
   * business for a shared one. For Facebook, `pageId` is the Page this
   * brand chose — without one the brand is not connected.
   */
  async getConnectedAccount(
    brandId: string,
    platform: ConnectablePlatform,
  ): Promise<{ composioConnectedAccountId: string; userId?: string; pageId?: string } | null> {
    if (SHARED_LOGIN_PLATFORMS.includes(platform)) {
      const brand = await prisma.brand.findUnique({
        where: { id: brandId },
        select: { accountId: true, facebookPageId: true },
      });
      if (!brand?.facebookPageId) return null;
      const shared = await prisma.accountConnection.findUnique({
        where: { accountId_platform: { accountId: brand.accountId, platform } },
      });
      if (!shared || shared.status !== 'CONNECTED' || !shared.composioConnectedAccountId) return null;
      return {
        composioConnectedAccountId: shared.composioConnectedAccountId,
        userId: sharedLoginUserId(brand.accountId),
        pageId: brand.facebookPageId,
      };
    }
    const row = await prisma.socialConnection.findUnique({
      where: { brandId_platform: { brandId, platform } },
    });
    if (!row || row.status !== 'CONNECTED' || !row.composioConnectedAccountId) return null;
    return { composioConnectedAccountId: row.composioConnectedAccountId };
  }

  /**
   * Re-applies the allowed tool list to a platform's existing sign-in
   * setup (for logins made before a tool was added to EXECUTABLE_TOOLS).
   * Does nothing when the setup does not exist yet.
   */
  async refreshToolAccess(platform: ConnectablePlatform): Promise<void> {
    const composio = this.requireComposio();
    const executableTools = EXECUTABLE_TOOLS[platform];
    if (!executableTools) return;
    const existing = await composio.authConfigs.list({ toolkit: TOOLKIT_SLUG[platform] });
    if (existing.items.length === 0) return;
    await composio.authConfigs.update(existing.items[0].id, {
      type: 'default',
      toolAccessConfig: { toolsAvailableForExecution: executableTools },
    });
  }

  private async resolveAuthConfigId(platform: ConnectablePlatform, toolkit: string): Promise<string> {
    const composio = this.requireComposio();
    const existing = await composio.authConfigs.list({ toolkit });
    const id = existing.items.length > 0 ? existing.items[0].id : (await composio.authConfigs.create(toolkit)).id;

    // Explicitly grant execution for this toolkit's tools every time — not
    // just on create — since an existing auth config (e.g. recreated after
    // an API key rotation) can carry the same empty-by-default restriction.
    const executableTools = EXECUTABLE_TOOLS[platform];
    if (executableTools) {
      await composio.authConfigs.update(id, {
        type: 'default',
        toolAccessConfig: { toolsAvailableForExecution: executableTools },
      });
    }

    return id;
  }

  /**
   * Starts (or restarts) a sign-in; returns the URL to send the browser to.
   * For a shared-login platform the sign-in is made for the brand's whole
   * business, not for the brand.
   */
  async startConnection(
    brand: { id: string; slug: string; accountId: string },
    platform: ConnectablePlatform,
    callbackUrl: string,
  ): Promise<string> {
    const composio = this.requireComposio();
    const toolkit = TOOLKIT_SLUG[platform];
    const authConfigId = await this.resolveAuthConfigId(platform, toolkit);
    const shared = SHARED_LOGIN_PLATFORMS.includes(platform);
    const request = await composio.connectedAccounts.link(
      shared ? sharedLoginUserId(brand.accountId) : brand.slug,
      authConfigId,
      { callbackUrl, allowMultiple: true },
    );

    if (!request.redirectUrl) {
      throw new Error(`Composio did not return a redirect URL for ${platform}`);
    }

    if (shared) {
      const existing = await prisma.accountConnection.findUnique({
        where: { accountId_platform: { accountId: brand.accountId, platform } },
      });
      if (existing?.status === 'CONNECTED') {
        // Signing in again while already signed in (to add more Pages, say)
        // must not cut every brand off while the new sign-in is in
        // progress, so the working one stays until the new one is
        // confirmed — the new request is remembered separately.
        await prisma.accountConnection.update({
          where: { id: existing.id },
          data: { pendingComposioConnectedAccountId: request.id },
        });
      } else {
        await prisma.accountConnection.upsert({
          where: { accountId_platform: { accountId: brand.accountId, platform } },
          create: { accountId: brand.accountId, platform, status: 'PENDING', composioConnectedAccountId: request.id },
          update: {
            status: 'PENDING',
            composioConnectedAccountId: request.id,
            pendingComposioConnectedAccountId: null,
            externalLabel: null,
            connectedAt: null,
          },
        });
      }
      return request.redirectUrl;
    }

    await prisma.socialConnection.upsert({
      where: { brandId_platform: { brandId: brand.id, platform } },
      create: {
        brandId: brand.id,
        platform,
        status: 'PENDING',
        composioConnectedAccountId: request.id,
      },
      update: {
        status: 'PENDING',
        composioConnectedAccountId: request.id,
        externalLabel: null,
        connectedAt: null,
      },
    });

    return request.redirectUrl;
  }

  /** Called when the browser returns from a sign-in; confirms the real status with the connection service and saves it. */
  async confirmConnection(brandId: string, platform: ConnectablePlatform): Promise<SocialConnectionView> {
    const composio = this.requireComposio();

    if (SHARED_LOGIN_PLATFORMS.includes(platform)) {
      const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { accountId: true } });
      await this.settleSharedLogin(brand.accountId, platform, true);
      const view = (await this.listForBrand(brandId)).find((entry) => entry.platform === platform);
      if (!view) throw new Error(`No ${platform} sign-in for this business`);
      return view;
    }

    const row = await prisma.socialConnection.findUnique({
      where: { brandId_platform: { brandId, platform } },
    });
    if (!row?.composioConnectedAccountId) {
      throw new Error(`No pending ${platform} connection for this brand`);
    }

    const account = await composio.connectedAccounts.get(row.composioConnectedAccountId);
    const connected = account.status === 'ACTIVE';
    // Only a definite answer changes the row. A sign-in that is still being
    // processed stays "not finished" and is picked up by refreshPending the
    // next time the brand page opens, rather than being marked as failed.
    const failed = account.status === 'FAILED' || account.status === 'EXPIRED';

    const updated =
      connected || failed
        ? await prisma.socialConnection.update({
            where: { id: row.id },
            data: {
              status: connected ? 'CONNECTED' : 'FAILED',
              externalLabel: connected ? extractLabel(account.data) : null,
              connectedAt: connected ? new Date() : null,
            },
          })
        : row;

    return {
      platform,
      status: updated.status as SocialConnectionStatus,
      externalLabel: updated.externalLabel,
      connectedAt: updated.connectedAt,
    };
  }

  /**
   * Brings a business-wide sign-in up to date with the connection service.
   *
   * - A first sign-in: PENDING becomes CONNECTED once it is active (or
   *   FAILED when `markFailures` and the service says the attempt is dead).
   * - A repeat sign-in made while already connected: the new one replaces
   *   the old only once it is active; until then every brand keeps posting
   *   through the old one.
   *
   * Best-effort: any error leaves the row exactly as it was.
   */
  private async settleSharedLogin(accountId: string, platform: ConnectablePlatform, markFailures: boolean): Promise<void> {
    const composio = this.composio;
    if (!composio) return;
    const row = await prisma.accountConnection.findUnique({ where: { accountId_platform: { accountId, platform } } });
    if (!row) return;
    try {
      if (row.status === 'CONNECTED' && row.pendingComposioConnectedAccountId) {
        const next = await composio.connectedAccounts.get(row.pendingComposioConnectedAccountId);
        if (next.status === 'ACTIVE') {
          const previous = row.composioConnectedAccountId;
          await prisma.accountConnection.update({
            where: { id: row.id },
            data: {
              composioConnectedAccountId: row.pendingComposioConnectedAccountId,
              pendingComposioConnectedAccountId: null,
              externalLabel: extractLabel(next.data) ?? row.externalLabel,
              connectedAt: new Date(),
            },
          });
          if (previous && previous !== row.pendingComposioConnectedAccountId) {
            await composio.connectedAccounts.delete(previous).catch(() => undefined);
          }
        } else if (next.status === 'FAILED' || next.status === 'EXPIRED') {
          await prisma.accountConnection.update({ where: { id: row.id }, data: { pendingComposioConnectedAccountId: null } });
        }
        return;
      }
      if (row.status === 'PENDING' && row.composioConnectedAccountId) {
        const account = await composio.connectedAccounts.get(row.composioConnectedAccountId);
        if (account.status === 'ACTIVE') {
          await prisma.accountConnection.update({
            where: { id: row.id },
            data: { status: 'CONNECTED', externalLabel: extractLabel(account.data), connectedAt: new Date() },
          });
        } else if (account.status === 'FAILED' || (markFailures && account.status === 'EXPIRED')) {
          await prisma.accountConnection.update({ where: { id: row.id }, data: { status: 'FAILED' } });
        }
      }
    } catch {
      // Leave the row as it is.
    }
  }

  /**
   * Re-checks every unfinished sign-in for a brand with the connection
   * service. A sign-in can finish somewhere this app never hears about — a
   * different browser, another device, a link sent to whoever runs the
   * account — and without this the brand page would say "not finished"
   * forever even though the account is in fact connected.
   *
   * Only ever moves a row from PENDING to CONNECTED (or FAILED when the
   * service says the attempt is dead). Never touches a connected account.
   * Best-effort: any error leaves the row exactly as it was.
   */
  async refreshPending(brandId: string): Promise<void> {
    const composio = this.composio;
    if (!composio) return;
    const [rows, brand] = await Promise.all([
      prisma.socialConnection.findMany({
        where: { brandId, status: 'PENDING', composioConnectedAccountId: { not: null } },
      }),
      prisma.brand.findUnique({ where: { id: brandId }, select: { accountId: true } }),
    ]);
    await Promise.all([
      ...rows.map(async (row) => {
        try {
          const account = await composio.connectedAccounts.get(row.composioConnectedAccountId as string);
          if (account.status === 'ACTIVE') {
            await prisma.socialConnection.update({
              where: { id: row.id },
              data: { status: 'CONNECTED', externalLabel: extractLabel(account.data), connectedAt: new Date() },
            });
          } else if (account.status === 'FAILED') {
            await prisma.socialConnection.update({ where: { id: row.id }, data: { status: 'FAILED' } });
          }
        } catch {
          // Leave the row as it is.
        }
      }),
      ...(brand ? SHARED_LOGIN_PLATFORMS.map((platform) => this.settleSharedLogin(brand.accountId, platform, false)) : []),
    ]);
  }

  /**
   * The Facebook Pages the business's Facebook sign-in can manage — what a
   * brand picks its Page from. Never asks Facebook for the Pages' access
   * tokens (they are part of its default answer, so the fields are named
   * explicitly here).
   */
  async listFacebookPages(accountId: string): Promise<FacebookPageOption[]> {
    const composio = this.requireComposio();
    const shared = await prisma.accountConnection.findUnique({
      where: { accountId_platform: { accountId, platform: 'FACEBOOK' } },
    });
    if (!shared || shared.status !== 'CONNECTED' || !shared.composioConnectedAccountId) return [];

    const session = await composio.create(sharedLoginUserId(accountId), {
      toolkits: ['facebook'],
      connectedAccounts: { facebook: shared.composioConnectedAccountId },
    });
    const pages: FacebookPageOption[] = [];
    let after: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const result = await session.execute('FACEBOOK_LIST_MANAGED_PAGES', {
        fields: 'id,name,category,tasks',
        limit: 100,
        ...(after ? { after } : {}),
      });
      if (result.resultType !== 'completed') {
        throw new Error('Facebook did not return the list of Pages. Try again in a moment.');
      }
      const data = result.data as
        | { data?: Array<{ id?: string; name?: string; category?: string; tasks?: string[] }>; paging?: { cursors?: { after?: string }; next?: string } }
        | undefined;
      for (const entry of data?.data ?? []) {
        if (!entry.id) continue;
        pages.push({
          id: entry.id,
          name: entry.name?.trim() || entry.id,
          category: entry.category ?? null,
          canPost: !entry.tasks || entry.tasks.includes('CREATE_CONTENT') || entry.tasks.includes('MANAGE'),
        });
      }
      after = data?.paging?.next ? data.paging.cursors?.after : undefined;
      if (!after) break;
    }
    return pages;
  }

  /**
   * Sets which Facebook Page a brand posts to. The Page must be one the
   * brand's own business can manage through its Facebook sign-in — an id
   * that is not on that list is refused, so a brand can never be pointed
   * at a Page from someone else's login.
   */
  async setFacebookPage(brandId: string, pageId: string): Promise<FacebookPageOption> {
    const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { accountId: true } });
    const pages = await this.listFacebookPages(brand.accountId);
    const page = pages.find((entry) => entry.id === pageId);
    if (!page) throw new Error('That Page is not one your Facebook sign-in manages. Reload and pick from the list.');
    if (!page.canPost) throw new Error(`Your Facebook sign-in can see "${page.name}" but is not allowed to post to it.`);
    await prisma.brand.update({ where: { id: brandId }, data: { facebookPageId: page.id, facebookPageName: page.name } });
    return page;
  }

  /** Signs the whole business out of a shared-login platform; every brand loses its Page choice. */
  async disconnectSharedLogin(accountId: string, platform: ConnectablePlatform): Promise<void> {
    const row = await prisma.accountConnection.findUnique({ where: { accountId_platform: { accountId, platform } } });
    if (!row) return;
    for (const id of [row.composioConnectedAccountId, row.pendingComposioConnectedAccountId]) {
      if (id && this.composio) await this.composio.connectedAccounts.delete(id).catch(() => undefined);
    }
    await prisma.$transaction([
      prisma.accountConnection.update({
        where: { id: row.id },
        data: {
          status: 'DISCONNECTED',
          composioConnectedAccountId: null,
          pendingComposioConnectedAccountId: null,
          externalLabel: null,
          connectedAt: null,
        },
      }),
      prisma.brand.updateMany({ where: { accountId }, data: { facebookPageId: null, facebookPageName: null } }),
    ]);
  }

  /**
   * Ends one sign-in at Composio by its id, for the clean-up after a brand
   * or a business is erased (account-erasure.service.ts) — the local rows
   * are already gone by then. A sign-in that no longer exists counts as done.
   */
  async revokeConnectedAccount(connectedAccountId: string): Promise<void> {
    const composio = this.requireComposio();
    try {
      await composio.connectedAccounts.delete(connectedAccountId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/not[ _]?found|\b404\b|does not exist/i.test(message)) return;
      throw err;
    }
  }

  async disconnect(brandId: string, platform: ConnectablePlatform): Promise<void> {
    if (SHARED_LOGIN_PLATFORMS.includes(platform)) {
      // The sign-in belongs to the whole business, so "disconnect" on one
      // brand only removes that brand's own Page choice.
      await prisma.brand.update({ where: { id: brandId }, data: { facebookPageId: null, facebookPageName: null } });
      return;
    }
    const row = await prisma.socialConnection.findUnique({
      where: { brandId_platform: { brandId, platform } },
    });
    if (!row) return;

    if (row.composioConnectedAccountId && this.composio) {
      // Best-effort upstream revoke — the local row is cleared either way,
      // whether this succeeds, the account was already gone, or the toolkit
      // doesn't support programmatic revocation.
      await this.composio.connectedAccounts.delete(row.composioConnectedAccountId).catch(() => undefined);
    }

    await prisma.socialConnection.update({
      where: { id: row.id },
      data: { status: 'DISCONNECTED', composioConnectedAccountId: null, externalLabel: null, connectedAt: null },
    });
  }
}

/** How a business-wide sign-in reads on one brand's page. */
function sharedView(
  platform: ConnectablePlatform,
  shared: { status: string; externalLabel: string | null; connectedAt: Date | null } | undefined,
  brand: { facebookPageId: string | null; facebookPageName: string | null } | null,
): SocialConnectionView {
  if (!shared || shared.status === 'DISCONNECTED') {
    return { platform, status: 'NOT_CONNECTED', externalLabel: null, connectedAt: null };
  }
  if (shared.status !== 'CONNECTED') {
    return { platform, status: shared.status as SocialConnectionStatus, externalLabel: null, connectedAt: null };
  }
  if (!brand?.facebookPageId) {
    return { platform, status: 'CHOOSE_PAGE', externalLabel: shared.externalLabel, connectedAt: shared.connectedAt };
  }
  return {
    platform,
    status: 'CONNECTED',
    externalLabel: brand.facebookPageName ?? brand.facebookPageId,
    connectedAt: shared.connectedAt,
  };
}

function extractLabel(data: Record<string, unknown> | undefined): string | null {
  if (!data) return null;
  for (const key of ['name', 'channel_title', 'username', 'email', 'login']) {
    const value = data[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}
