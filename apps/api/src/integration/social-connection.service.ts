import { Composio } from '@composio/core';
import { prisma } from '../prisma/client.js';

// GOOGLE_DRIVE isn't a publish target like the other three — it's a content
// *source* (see drive-source.ts) — but it goes through the exact same
// Composio OAuth connect/disconnect flow, so it reuses this list and the
// generic /api/connections/* routes rather than duplicating them.
export const CONNECTABLE_PLATFORMS = ['YOUTUBE', 'INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'GOOGLE_DRIVE'] as const;
export type ConnectablePlatform = (typeof CONNECTABLE_PLATFORMS)[number];

const TOOLKIT_SLUG: Record<ConnectablePlatform, string> = {
  YOUTUBE: 'youtube',
  INSTAGRAM: 'instagram',
  FACEBOOK: 'facebook',
  TIKTOK: 'tiktok',
  GOOGLE_DRIVE: 'googledrive',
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
};

export type SocialConnectionStatus = 'NOT_CONNECTED' | 'PENDING' | 'CONNECTED' | 'FAILED';

export interface SocialConnectionView {
  platform: ConnectablePlatform;
  status: SocialConnectionStatus;
  externalLabel: string | null;
  connectedAt: Date | null;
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
    const rows = await prisma.socialConnection.findMany({ where: { brandId } });
    const byPlatform = new Map(rows.map((row) => [row.platform, row]));
    return CONNECTABLE_PLATFORMS.map((platform) => {
      const row = byPlatform.get(platform);
      // A DISCONNECTED row is kept for audit but reads the same as never
      // having connected — the operator can just hit Connect again.
      const status: SocialConnectionStatus =
        !row || row.status === 'DISCONNECTED' ? 'NOT_CONNECTED' : (row.status as SocialConnectionStatus);
      return {
        platform,
        status,
        externalLabel: row?.externalLabel ?? null,
        connectedAt: row?.connectedAt ?? null,
      };
    });
  }

  /** The brand's own connected Composio account for a platform, or null if not CONNECTED. */
  async getConnectedAccount(
    brandId: string,
    platform: ConnectablePlatform,
  ): Promise<{ composioConnectedAccountId: string } | null> {
    const row = await prisma.socialConnection.findUnique({
      where: { brandId_platform: { brandId, platform } },
    });
    if (!row || row.status !== 'CONNECTED' || !row.composioConnectedAccountId) return null;
    return { composioConnectedAccountId: row.composioConnectedAccountId };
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

  /** Starts (or restarts) an OAuth connection; returns the URL to send the browser to. */
  async startConnection(
    brand: { id: string; slug: string },
    platform: ConnectablePlatform,
    callbackUrl: string,
  ): Promise<string> {
    const composio = this.requireComposio();
    const toolkit = TOOLKIT_SLUG[platform];
    const authConfigId = await this.resolveAuthConfigId(platform, toolkit);
    const request = await composio.connectedAccounts.link(brand.slug, authConfigId, {
      callbackUrl,
      allowMultiple: true,
    });

    if (!request.redirectUrl) {
      throw new Error(`Composio did not return a redirect URL for ${platform}`);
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

  /** Called from the OAuth callback route; confirms the real status with Composio and persists it. */
  async confirmConnection(brandId: string, platform: ConnectablePlatform): Promise<SocialConnectionView> {
    const composio = this.requireComposio();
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
    const rows = await prisma.socialConnection.findMany({
      where: { brandId, status: 'PENDING', composioConnectedAccountId: { not: null } },
    });
    await Promise.all(
      rows.map(async (row) => {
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
    );
  }

  async disconnect(brandId: string, platform: ConnectablePlatform): Promise<void> {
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

function extractLabel(data: Record<string, unknown> | undefined): string | null {
  if (!data) return null;
  for (const key of ['name', 'channel_title', 'username', 'email', 'login']) {
    const value = data[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}
