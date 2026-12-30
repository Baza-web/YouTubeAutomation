import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { HOUSE_ACCOUNT_EMAIL } from './house-account.js';

/**
 * Erasing a business ("Delete account") or one brand.
 *
 * Two parts, in this order:
 *
 * 1. One database transaction removes every row that belongs to the
 *    business and, in the same transaction, writes down what still has to
 *    be removed OUTSIDE the database (ErasureTask): sign-ins held by
 *    Composio, stored files, the Stripe subscription. Either all of it
 *    happens or none of it does.
 * 2. processPending() works through those tasks. It runs straight after an
 *    erasure and again from the hourly clean-up cron, so a request that is
 *    cut short, or a service that is down, only delays the clean-up.
 *
 * What is never touched: anything in the business's Google Drive (only the
 * site's own working copies are removed), and posts already published to a
 * social account. The owner's own ("house") account cannot be erased.
 */

export type ErasureScope = 'ACCOUNT' | 'BRAND';
export type ErasureRequester = 'SELF' | 'OWNER';
export type ErasureTaskKind = 'COMPOSIO_CONNECTION' | 'BLOB_URL' | 'BLOB_PREFIX' | 'STRIPE_SUBSCRIPTION';

/** Shown to the person as it is. */
export class ErasureRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ErasureRefusedError';
  }
}

const BLOB_HOST_SUFFIX = '.public.blob.vercel-storage.com';
/** A task that keeps failing is left for a person to look at (admin panel) instead of being retried forever. */
export const MAX_TASK_ATTEMPTS = 10;

interface Target {
  /** Set only when the whole business goes. */
  accountId: string | null;
  brandIds: string[];
}

type WhereBuilder = (target: Target) => Record<string, unknown> | null;

const byContentItem: WhereBuilder = ({ brandIds }) => ({ contentItem: { brandId: { in: brandIds } } });
const byBrand: WhereBuilder = ({ brandIds }) => ({ brandId: { in: brandIds } });
/** Rows that carry both ids: everything of the account, or only this brand's rows. */
const byBrandOrAccount: WhereBuilder = ({ accountId, brandIds }) =>
  accountId ? { OR: [{ accountId }, { brandId: { in: brandIds } }] } : { brandId: { in: brandIds } };
/** Rows that belong to the business as a whole: left alone when only a brand goes. */
const byAccountOnly: WhereBuilder = ({ accountId }) => (accountId ? { accountId } : null);

/**
 * Every table that holds a business's data, children before parents so the
 * database's own links never block a delete. account-erasure.test.ts fails
 * when a table with a brandId / accountId / contentItemId / leadId column
 * is missing here, so a table added later cannot be forgotten.
 */
export const ERASE_PLAN: ReadonlyArray<readonly [Prisma.ModelName, WhereBuilder]> = [
  ['Notification', byBrandOrAccount],
  ['WatchdogIssue', byBrandOrAccount],
  ['ManagerBrief', byAccountOnly],
  ['TelegramChat', byAccountOnly],
  ['StaffMember', byAccountOnly],
  ['DuplicatePost', byBrand],
  ['ActivityLogEntry', byContentItem],
  ['ApprovalDecision', byContentItem],
  ['PublishLog', byContentItem],
  ['PostMeasurement', byBrand],
  ['AgentRun', byBrand],
  ['EngagementTask', byBrand],
  ['OwnerEdit', byBrand],
  ['SellAnythingTask', byBrand],
  ['ExperimentVideo', byBrand],
  ['ContentExperiment', byBrand],
  ['BestTimeProfile', byBrand],
  ['Moodboard', byBrand],
  ['SocialConnection', byBrand],
  ['DriveSourceClip', byBrand],
  ['DriveScanState', byBrand],
  ['ContentItem', byBrand],
  ['AdLeadActivity', ({ brandIds }) => ({ lead: { brandId: { in: brandIds } } })],
  ['AdLead', byBrand],
  ['AdLaunch', byBrandOrAccount],
  [
    'AdCampaign',
    ({ accountId, brandIds }) =>
      accountId ? { OR: [{ brandId: { in: brandIds } }, { adAccount: { accountId } }] } : { brandId: { in: brandIds } },
  ],
  ['AdCreative', byBrand],
  ['AdAssetRef', byBrand],
  ['AdPostResolution', byBrand],
  ['AdContentSource', byBrand],
  ['AdBudget', byBrandOrAccount],
  ['AdSpendRecord', byBrand],
  ['AdBillingRecord', byBrand],
  ['AdApprovalRequest', byBrandOrAccount],
  ['AdRecommendation', byBrand],
  ['AdAuditLog', byBrandOrAccount],
  ['AdInsight', byBrandOrAccount],
  ['AdAgentRun', byBrandOrAccount],
  ['AdAgentBrand', byBrandOrAccount],
  ['AdDecision', byBrandOrAccount],
  ['AdRemoteDaily', byBrand],
  ['AdRemoteAd', byBrandOrAccount],
  ['AdRemoteCampaign', byBrandOrAccount],
  ['AdSyncRun', byBrandOrAccount],
  // An ad account belongs to the business, not to one brand: deleting a
  // brand only un-assigns it (see eraseRows), deleting the business removes it.
  ['AdAccount', byAccountOnly],
  ['AdSettings', byAccountOnly],
  ['MusicTrack', byAccountOnly],
  ['AccountConnection', byAccountOnly],
  ['Brand', ({ brandIds }) => ({ id: { in: brandIds } })],
  ['Account', ({ accountId }) => (accountId ? { id: accountId } : null)],
];

function delegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

/** The path inside the site's own file store, or null for anything else (a local path, another site). */
function blobPathOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !url.hostname.endsWith(BLOB_HOST_SUFFIX)) return null;
    return decodeURIComponent(url.pathname).replace(/^\//, '');
  } catch {
    return null;
  }
}

export interface ErasureHandlers {
  /** Ends a sign-in held by Composio. Must not throw when it is already gone. */
  revokeConnection?: (connectedAccountId: string) => Promise<void>;
  /** Removes one stored file. Must not throw when it is already gone. */
  deleteBlobUrl?: (url: string) => Promise<void>;
  /** Removes every stored file under a folder that was saved on or before `uploadedBefore`. */
  deleteBlobPrefix?: (prefix: string, uploadedBefore: Date) => Promise<void>;
  /** Cancels a Stripe subscription. Must not throw when it is already cancelled or gone. */
  cancelSubscription?: (subscriptionId: string) => Promise<void>;
}

export interface ErasureResult {
  erasureId: string;
  brandCount: number;
  itemCount: number;
  tasksQueued: number;
}

export interface PendingSummary {
  done: number;
  failed: number;
  /** Tasks nobody could take: no handler for their kind on this call (e.g. Stripe from a cron without billing). */
  skipped: number;
  left: number;
}

async function defaultDeleteBlobUrl(url: string): Promise<void> {
  const { del } = await import('@vercel/blob');
  await del(url);
}

async function defaultDeleteBlobPrefix(prefix: string, uploadedBefore: Date): Promise<void> {
  const { list, del } = await import('@vercel/blob');
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, cursor, limit: 500 });
    // A brand's address can be used again by a new brand after this one is
    // gone. Only files that existed when the erasure happened are removed,
    // so a new brand's files under the same folder are never touched.
    const urls = page.blobs.filter((blob) => blob.uploadedAt.getTime() <= uploadedBefore.getTime()).map((blob) => blob.url);
    if (urls.length > 0) await del(urls);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
}

export class AccountErasureService {
  constructor(private readonly defaults: ErasureHandlers = {}) {}

  /**
   * Removes a whole business. Refuses the owner's own account, whoever asks.
   * The caller is responsible for knowing who is asking (the signed-in
   * business with its password, or the site owner in the admin panel).
   */
  async eraseAccount(accountId: string, requestedBy: ErasureRequester): Promise<ErasureResult> {
    const account = await prisma.account.findUnique({ where: { id: accountId }, select: { id: true, email: true } });
    if (!account) throw new ErasureRefusedError('That account no longer exists.');
    if (account.email === HOUSE_ACCOUNT_EMAIL) {
      throw new ErasureRefusedError("This is the site owner's own account. It cannot be deleted.");
    }
    return this.erase('ACCOUNT', accountId, null, requestedBy);
  }

  /** Removes one brand and everything that belongs to it. The business itself, its music and its shared sign-ins stay. */
  async eraseBrand(brandId: string, requestedBy: ErasureRequester): Promise<ErasureResult> {
    return this.erase('BRAND', null, brandId, requestedBy);
  }

  private async erase(
    scope: ErasureScope,
    accountId: string | null,
    brandId: string | null,
    requestedBy: ErasureRequester,
  ): Promise<ErasureResult> {
    return prisma.$transaction(
      async (tx) => {
        const brands = await tx.brand.findMany({
          where: accountId ? { accountId } : { id: brandId! },
          select: { id: true, slug: true },
        });
        if (scope === 'BRAND' && brands.length === 0) throw new ErasureRefusedError('That brand no longer exists.');
        const brandIds = brands.map((brand) => brand.id);
        const target: Target = { accountId, brandIds };

        // What has to go outside the database, read before the rows do.
        const tasks = new Map<string, { kind: ErasureTaskKind; ref: string }>();
        const add = (kind: ErasureTaskKind, ref: string | null | undefined) => {
          if (ref) tasks.set(`${kind}:${ref}`, { kind, ref });
        };

        const prefixes = brands.flatMap((brand) => [`renders/${brand.slug}/`, `drive-library/${brand.slug}/`]);
        if (accountId) prefixes.push(`music/${accountId}/`);
        for (const prefix of prefixes) add('BLOB_PREFIX', prefix);

        const addBlobUrl = (raw: string | null | undefined) => {
          const path = blobPathOf(raw);
          // Files inside a folder that goes as a whole need no task of their own.
          if (path && !prefixes.some((prefix) => path.startsWith(prefix))) add('BLOB_URL', raw);
        };

        const items = await tx.contentItem.findMany({
          where: { brandId: { in: brandIds } },
          select: { assetPath: true, rawAssetPath: true, coverPath: true },
        });
        for (const item of items) {
          addBlobUrl(item.assetPath);
          addBlobUrl(item.rawAssetPath);
          addBlobUrl(item.coverPath);
        }

        const socials = await tx.socialConnection.findMany({
          where: { brandId: { in: brandIds } },
          select: { composioConnectedAccountId: true },
        });
        for (const row of socials) add('COMPOSIO_CONNECTION', row.composioConnectedAccountId);

        if (accountId) {
          const shared = await tx.accountConnection.findMany({
            where: { accountId },
            select: { composioConnectedAccountId: true, pendingComposioConnectedAccountId: true },
          });
          for (const row of shared) {
            add('COMPOSIO_CONNECTION', row.composioConnectedAccountId);
            add('COMPOSIO_CONNECTION', row.pendingComposioConnectedAccountId);
          }
          const tracks = await tx.musicTrack.findMany({ where: { accountId }, select: { url: true } });
          for (const track of tracks) addBlobUrl(track.url);
          const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { stripeSubscriptionId: true } });
          add('STRIPE_SUBSCRIPTION', account.stripeSubscriptionId);
        }

        await eraseRows(tx, target);

        const erasure = await tx.accountErasure.create({
          data: {
            scope,
            requestedBy,
            brandCount: brands.length,
            itemCount: items.length,
            finishedAt: tasks.size === 0 ? new Date() : null,
            tasks: { create: [...tasks.values()] },
          },
          select: { id: true },
        });
        return { erasureId: erasure.id, brandCount: brands.length, itemCount: items.length, tasksQueued: tasks.size };
      },
      { timeout: 45_000, maxWait: 10_000 },
    );
  }

  /**
   * Works through the outside clean-up for up to `budgetMs`. Safe to call
   * at any time and from anywhere: each task is tried on its own, a failure
   * is written on the task and the next one still runs.
   */
  async processPending(budgetMs: number, overrides: ErasureHandlers = {}): Promise<PendingSummary> {
    const handlers: ErasureHandlers = {
      deleteBlobUrl: defaultDeleteBlobUrl,
      deleteBlobPrefix: defaultDeleteBlobPrefix,
      ...this.defaults,
      ...overrides,
    };
    const deadline = Date.now() + budgetMs;
    const tasks = await prisma.erasureTask.findMany({
      where: { attempts: { lt: MAX_TASK_ATTEMPTS } },
      orderBy: [{ attempts: 'asc' }, { createdAt: 'asc' }],
      take: 200,
    });

    const summary: PendingSummary = { done: 0, failed: 0, skipped: 0, left: 0 };
    for (const task of tasks) {
      if (Date.now() >= deadline) break;
      try {
        const ran = await this.runTask(task, handlers);
        if (!ran) {
          summary.skipped += 1;
          continue;
        }
        await prisma.erasureTask.delete({ where: { id: task.id } });
        summary.done += 1;
      } catch (err) {
        summary.failed += 1;
        const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
        await prisma.erasureTask
          .update({ where: { id: task.id }, data: { attempts: { increment: 1 }, lastError: message } })
          .catch(() => undefined);
      }
    }

    await prisma.accountErasure.updateMany({
      where: { finishedAt: null, tasks: { none: {} } },
      data: { finishedAt: new Date() },
    });
    summary.left = await prisma.erasureTask.count();
    return summary;
  }

  /** False when no handler is available for this kind on this call; the task stays as it is. */
  private async runTask(
    task: { kind: string; ref: string; createdAt: Date },
    handlers: ErasureHandlers,
  ): Promise<boolean> {
    switch (task.kind as ErasureTaskKind) {
      case 'COMPOSIO_CONNECTION': {
        // Defensive: a sign-in some remaining row still uses is not ours to end.
        const stillUsed =
          (await prisma.socialConnection.count({ where: { composioConnectedAccountId: task.ref } })) +
          (await prisma.accountConnection.count({
            where: { OR: [{ composioConnectedAccountId: task.ref }, { pendingComposioConnectedAccountId: task.ref }] },
          }));
        if (stillUsed > 0) return true;
        if (!handlers.revokeConnection) return false;
        await handlers.revokeConnection(task.ref);
        return true;
      }
      case 'BLOB_URL': {
        // Defensive: never remove a file some remaining row still points at.
        const stillUsed =
          (await prisma.contentItem.count({ where: { OR: [{ assetPath: task.ref }, { rawAssetPath: task.ref }, { coverPath: task.ref }] } })) +
          (await prisma.musicTrack.count({ where: { url: task.ref } }));
        if (stillUsed > 0) return true;
        if (!handlers.deleteBlobUrl) return false;
        await handlers.deleteBlobUrl(task.ref);
        return true;
      }
      case 'BLOB_PREFIX': {
        if (!handlers.deleteBlobPrefix) return false;
        await handlers.deleteBlobPrefix(task.ref, task.createdAt);
        return true;
      }
      case 'STRIPE_SUBSCRIPTION': {
        if (!handlers.cancelSubscription) return false;
        await handlers.cancelSubscription(task.ref);
        return true;
      }
      default:
        throw new Error(`Unknown clean-up kind "${task.kind}"`);
    }
  }

  /** For the admin panel: what has been erased lately and what clean-up is still open. No names — none are kept. */
  async overview() {
    const [recent, openTasks, stuckTasks] = await Promise.all([
      prisma.accountErasure.findMany({
        orderBy: { erasedAt: 'desc' },
        take: 10,
        include: { _count: { select: { tasks: true } } },
      }),
      prisma.erasureTask.count(),
      prisma.erasureTask.count({ where: { attempts: { gte: MAX_TASK_ATTEMPTS } } }),
    ]);
    return { recent, openTasks, stuckTasks };
  }
}

/** Deletes the rows, in ERASE_PLAN order. Only ever called inside a transaction. */
async function eraseRows(tx: Prisma.TransactionClient, target: Target): Promise<void> {
  for (const [model, where] of ERASE_PLAN) {
    if (model === 'AdAccount' && !target.accountId) {
      await tx.adAccount.updateMany({ where: { brandId: { in: target.brandIds } }, data: { brandId: null } });
      continue;
    }
    const filter = where(target);
    if (!filter) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (tx as any)[delegateName(model)].deleteMany({ where: filter });
  }
}
