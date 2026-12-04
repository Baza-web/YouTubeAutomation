import { Composio } from '@composio/core';
import { prisma } from '../prisma/client.js';

const LIST_PAGE_SIZE = 25;
const DOWNLOAD_TIMEOUT_MS = 20_000;

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

/**
 * Brand-supplied video clips from Google Drive (Composio's `googledrive`
 * toolkit, same `@composio/core` client already used for YouTube/Gemini —
 * no separate API key). Opt-in per brand (Brand.driveFolderId) and only
 * does anything once the brand has also connected GOOGLE_DRIVE
 * (SocialConnectionService) — same per-brand Composio "user" convention
 * (brand.slug) everything else in this app uses.
 *
 * Split into three steps so each can be bounded/best-effort on its own:
 *  - syncDriveQueue: lists the folder and queues new files. Listing can be
 *    slow/paginated, so it's called from its own cron tick (drive-sync),
 *    never from inside a render.
 *  - claimNextDriveClip: FIFO-claims one already-queued row — a fast,
 *    Prisma-only read+update, cheap enough to call from inside render().
 *  - downloadDriveClip: fetches the claimed file's real bytes — the one
 *    step with real network/time cost inside the render step itself.
 *
 * Like gemini-image-background.ts and pixabay-footage.ts, every function
 * here is best-effort: any failure (no key, no connection, bad folder,
 * timeout) returns null/0 rather than throwing, so a flaky Drive call
 * never fails a render — the renderer just falls through to its next
 * background source instead.
 */
export async function syncDriveQueue(
  brand: { id: string; slug: string; driveFolderId: string },
  connectedAccountId: string,
): Promise<number> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return 0;
  try {
    const composio = new Composio({ apiKey });
    // Composio's session auto-discovery by userId doesn't reliably find an
    // existing connected account (confirmed empirically — it threw "No
    // active connection found" even for a genuinely ACTIVE account) — the
    // connected account has to be wired in explicitly.
    const session = await composio.create(brand.slug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connectedAccountId },
    });
    const result = await withTimeout(
      session.execute('GOOGLEDRIVE_FIND_FILE', {
        folder_id: brand.driveFolderId,
        q: "mimeType contains 'video/' and trashed = false",
        fields: 'files(id,name)',
        pageSize: LIST_PAGE_SIZE,
        orderBy: 'createdTime',
      }),
      15_000,
      'Drive folder listing',
    );
    if (result.resultType !== 'completed') {
      console.error('[drive-source] syncDriveQueue: tool call did not complete', brand.slug, result);
      return 0;
    }
    const files = (result.data as { files?: { id: string; name: string }[] } | undefined)?.files ?? [];

    let added = 0;
    for (const file of files) {
      const inserted = await prisma.driveSourceClip
        .create({ data: { brandId: brand.id, driveFileId: file.id, fileName: file.name, status: 'QUEUED' } })
        .catch(() => null); // unique(brandId, driveFileId) — already-queued/used files just no-op
      if (inserted) added++;
    }
    return added;
  } catch (err) {
    console.error('[drive-source] syncDriveQueue threw', brand.slug, err);
    return 0;
  }
}

/**
 * Lists the connected Drive account's folders (any depth, not just root) so
 * the brand edit form can offer a real picker instead of asking the operator
 * to copy a folder ID out of a Drive URL. Best-effort like everything else
 * here — an empty array just means the form falls back to the manual field.
 */
export async function listDriveFolders(
  brandSlug: string,
  connectedAccountId: string,
): Promise<{ id: string; name: string }[]> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return [];
  try {
    const composio = new Composio({ apiKey });
    const session = await composio.create(brandSlug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connectedAccountId },
    });
    const result = await withTimeout(
      session.execute('GOOGLEDRIVE_FIND_FILE', {
        q: "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
        fields: 'files(id,name)',
        pageSize: 100,
        orderBy: 'name',
      }),
      15_000,
      'Drive folder list',
    );
    if (result.resultType !== 'completed') {
      console.error('[drive-source] listDriveFolders: tool call did not complete', brandSlug, result);
      return [];
    }
    const files = (result.data as { files?: { id: string; name: string }[] } | undefined)?.files ?? [];
    return files.map((f) => ({ id: f.id, name: f.name }));
  } catch (err) {
    console.error('[drive-source] listDriveFolders threw', brandSlug, err);
    return [];
  }
}

/**
 * TEMPORARY one-off repair — not part of the product. Composio defaults a
 * freshly-created managed auth config's
 * toolAccessConfig.toolsAvailableForExecution to an empty array, which
 * silently blocks every tool call against accounts under it (this is the
 * confirmed cause of the "No active connection found for toolkit(s)
 * 'googledrive'" error even though the connected account itself is
 * ACTIVE). Explicitly grants execution for the two Drive tools this app
 * actually calls. Delete alongside the other debug helpers once run.
 */
export async function fixGoogleDriveAuthConfig(): Promise<Record<string, unknown>> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return { error: 'COMPOSIO_API_KEY not set' };
  try {
    const composio = new Composio({ apiKey });
    const authConfigs = await composio.authConfigs.list({ toolkit: 'googledrive' });
    if (authConfigs.items.length === 0) return { error: 'no googledrive auth config found' };
    const results = [];
    for (const config of authConfigs.items) {
      const updated = await composio.authConfigs.update(config.id, {
        type: 'default',
        toolAccessConfig: {
          toolsAvailableForExecution: ['GOOGLEDRIVE_FIND_FILE', 'GOOGLEDRIVE_DOWNLOAD_FILE'],
        },
      });
      results.push({ id: config.id, updated });
    }
    return { results };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * TEMPORARY diagnostic helper — not part of the product. Checks every
 * stored SocialConnection row (any brand, any platform) against the
 * *current* COMPOSIO_API_KEY, to see which ones still resolve after a key
 * rotation. Delete alongside debugDriveAccess once diagnosed.
 */
export async function debugAllConnections(): Promise<Record<string, unknown>> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return { error: 'COMPOSIO_API_KEY not set' };
  const composio = new Composio({ apiKey });
  const rows = await prisma.socialConnection.findMany({
    where: { status: 'CONNECTED' },
    include: { brand: { select: { slug: true, name: true } } },
  });
  const checked = await Promise.all(
    rows.map(async (row) => {
      if (!row.composioConnectedAccountId) return { ...row, liveCheck: 'no composioConnectedAccountId' };
      try {
        const account = await composio.connectedAccounts.get(row.composioConnectedAccountId);
        return {
          brandSlug: row.brand.slug,
          platform: row.platform,
          composioConnectedAccountId: row.composioConnectedAccountId,
          liveStatus: account.status,
          authConfigId: (account as Record<string, unknown>).authConfig,
        };
      } catch (e) {
        return {
          brandSlug: row.brand.slug,
          platform: row.platform,
          composioConnectedAccountId: row.composioConnectedAccountId,
          liveCheck: 'threw',
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }),
  );
  return { checked };
}

/**
 * TEMPORARY diagnostic helper — not part of the product. Returns the raw
 * Composio result (including thrown errors) for a brand's googledrive
 * session, so a silent failure that listDriveFolders/syncDriveQueue
 * deliberately swallow can actually be inspected. Called from a
 * debug-only route; delete both once the empty-folder-list issue is
 * diagnosed.
 */
export async function debugDriveAccess(brandSlug: string): Promise<Record<string, unknown>> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return { error: 'COMPOSIO_API_KEY not set' };
  try {
    const composio = new Composio({ apiKey });

    let authConfigInfo: unknown = null;
    try {
      const authConfigs = await composio.authConfigs.list({ toolkit: 'googledrive' });
      authConfigInfo = authConfigs.items.map((c) => ({ id: c.id, toolkit: c.toolkit, raw: c }));
    } catch (e) {
      authConfigInfo = { error: e instanceof Error ? e.message : String(e) };
    }

    let youtubeAuthConfigInfo: unknown = null;
    try {
      const authConfigs = await composio.authConfigs.list({ toolkit: 'youtube' });
      youtubeAuthConfigInfo = authConfigs.items.map((c) => ({
        id: c.id,
        isComposioManaged: (c as Record<string, unknown>).isComposioManaged,
        toolAccessConfig: (c as Record<string, unknown>).toolAccessConfig,
      }));
    } catch (e) {
      youtubeAuthConfigInfo = { error: e instanceof Error ? e.message : String(e) };
    }

    const brand = await prisma.brand.findUnique({ where: { slug: brandSlug } });
    let storedConnection: unknown = null;
    let connectedAccountRaw: unknown = null;
    if (brand) {
      const row = await prisma.socialConnection.findUnique({
        where: { brandId_platform: { brandId: brand.id, platform: 'GOOGLE_DRIVE' } },
      });
      storedConnection = row;
      if (row?.composioConnectedAccountId) {
        try {
          connectedAccountRaw = await composio.connectedAccounts.get(row.composioConnectedAccountId);
        } catch (e) {
          connectedAccountRaw = { error: e instanceof Error ? e.message : String(e) };
        }
      }
    }

    let allConnectedAccounts: unknown = null;
    try {
      const list = await composio.connectedAccounts.list({ toolkitSlugs: ['googledrive'] });
      allConnectedAccounts = list.items;
    } catch (e) {
      allConnectedAccounts = { error: e instanceof Error ? e.message : String(e) };
    }

    const session = await composio.create(brandSlug, { toolkits: ['googledrive'] });

    let folderResult: unknown;
    try {
      folderResult = await session.execute('GOOGLEDRIVE_FIND_FILE', {
        q: "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
        fields: 'files(id,name)',
        pageSize: 20,
        orderBy: 'name',
      });
    } catch (e) {
      folderResult = { threw: e instanceof Error ? e.message : String(e) };
    }

    let anyFileResult: unknown;
    try {
      anyFileResult = await session.execute('GOOGLEDRIVE_FIND_FILE', {
        q: 'trashed = false',
        fields: 'files(id,name,mimeType)',
        pageSize: 5,
      });
    } catch (e) {
      anyFileResult = { threw: e instanceof Error ? e.message : String(e) };
    }

    // Testing whether the session needs the connected account wired in
    // explicitly rather than relying on auto-discovery by userId.
    let explicitAccountResult: unknown;
    try {
      const connAcctId = (storedConnection as { composioConnectedAccountId?: string } | null)
        ?.composioConnectedAccountId;
      if (connAcctId) {
        const explicitSession = await composio.create(brandSlug, {
          toolkits: ['googledrive'],
          connectedAccounts: { googledrive: connAcctId },
        });
        explicitAccountResult = await explicitSession.execute('GOOGLEDRIVE_FIND_FILE', {
          q: 'trashed = false',
          fields: 'files(id,name,mimeType)',
          pageSize: 5,
        });
      } else {
        explicitAccountResult = { skipped: 'no composioConnectedAccountId' };
      }
    } catch (e) {
      explicitAccountResult = { threw: e instanceof Error ? e.message : String(e) };
    }

    return {
      brandSlug,
      authConfigInfo,
      youtubeAuthConfigInfo,
      storedConnection,
      connectedAccountRaw,
      allConnectedAccounts,
      folderResult,
      anyFileResult,
      explicitAccountResult,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** FIFO-claims (marks USED) the oldest queued clip for this brand, or null if the queue is empty. */
export async function claimNextDriveClip(brandId: string): Promise<{ driveFileId: string; fileName: string } | null> {
  try {
    const next = await prisma.driveSourceClip.findFirst({
      where: { brandId, status: 'QUEUED' },
      orderBy: { createdAt: 'asc' },
    });
    if (!next) return null;
    await prisma.driveSourceClip.update({ where: { id: next.id }, data: { status: 'USED', usedAt: new Date() } });
    return { driveFileId: next.driveFileId, fileName: next.fileName };
  } catch {
    return null;
  }
}

/** Downloads one claimed clip's real bytes. */
export async function downloadDriveClip(
  brandSlug: string,
  driveFileId: string,
  connectedAccountId: string,
): Promise<Buffer | null> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return null;
  try {
    const composio = new Composio({ apiKey });
    const session = await composio.create(brandSlug, {
      toolkits: ['googledrive'],
      connectedAccounts: { googledrive: connectedAccountId },
    });
    const result = await withTimeout(
      session.execute('GOOGLEDRIVE_DOWNLOAD_FILE', { fileId: driveFileId }),
      DOWNLOAD_TIMEOUT_MS,
      'Drive clip download',
    );
    if (result.resultType !== 'completed') return null;
    const fileUrl = (result.data as { downloaded_file_content?: { s3url?: string } } | undefined)
      ?.downloaded_file_content?.s3url;
    if (!fileUrl) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(fileUrl, { signal: controller.signal });
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
