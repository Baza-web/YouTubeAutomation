import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { AccountErasureService, ERASE_PLAN, ErasureRefusedError, MAX_TASK_ATTEMPTS } from './account-erasure.service.js';
import { HOUSE_ACCOUNT_EMAIL } from './house-account.js';

// "Delete account" and "Delete brand". Runs against the local test database
// only, and never talks to Composio, the file store or Stripe: every outside
// clean-up is a fake that records what it was asked to do.

const OWNER_COLUMNS = ['brandId', 'accountId', 'contentItemId', 'leadId'];
const BLOB = 'https://store123.public.blob.vercel-storage.com';

before(() => {
  const url = process.env.DATABASE_URL ?? '';
  assert.ok(/localhost|127\.0\.0\.1/.test(url), 'account-erasure.test.ts only runs against a local database');
});

after(async () => {
  await prisma.$disconnect();
});

let counter = 0;
const unique = (label: string) => `erase-test-${label}-${Date.now()}-${++counter}`;

function delegate(model: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (prisma as any)[model.charAt(0).toLowerCase() + model.slice(1)];
}

interface Seeded {
  accountId: string;
  brandId: string;
  /** model -> the primary key value of the row made for it */
  rows: Map<string, { key: string; value: string }>;
}

/**
 * One business with one brand and ONE ROW IN EVERY TABLE of the erase plan,
 * built from the schema itself (required columns filled by type), so a
 * table added later is seeded here without anyone remembering to.
 */
async function seedBusiness(label: string, overrides: Record<string, Record<string, unknown>> = {}): Promise<Seeded> {
  const ids: Record<string, string> = {};
  const rows = new Map<string, { key: string; value: string }>();
  const models = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));

  // Parents first: the erase plan read backwards.
  for (const [modelName] of [...ERASE_PLAN].reverse()) {
    const model = models.get(modelName)!;
    const data: Record<string, unknown> = {};
    for (const field of model.fields) {
      if (field.kind !== 'scalar' || field.isList) continue;
      const linked: Record<string, string | undefined> = {
        accountId: ids.Account,
        brandId: ids.Brand,
        contentItemId: ids.ContentItem,
        leadId: ids.AdLead,
        adAccountId: ids.AdAccount,
        experimentId: ids.ContentExperiment,
      };
      if (field.name in linked && linked[field.name]) {
        data[field.name] = linked[field.name];
        continue;
      }
      if (!field.isRequired || field.hasDefaultValue || field.isUpdatedAt) continue;
      switch (field.type) {
        case 'String':
          data[field.name] = unique(`${label}-${field.name}`);
          break;
        case 'Int':
        case 'BigInt':
          data[field.name] = 1;
          break;
        case 'Float':
        case 'Decimal':
          data[field.name] = 1;
          break;
        case 'Boolean':
          data[field.name] = false;
          break;
        case 'DateTime':
          data[field.name] = new Date();
          break;
        case 'Json':
          data[field.name] = {};
          break;
        default:
          throw new Error(`seedBusiness: no test value for ${modelName}.${field.name} (${field.type})`);
      }
    }
    Object.assign(data, overrides[modelName] ?? {});
    const created = await delegate(modelName).create({ data });
    const idField = model.fields.find((field) => field.isId)!;
    ids[modelName] = created[idField.name];
    rows.set(modelName, { key: idField.name, value: created[idField.name] });
  }
  return { accountId: ids.Account, brandId: ids.Brand, rows };
}

async function rowExists(seeded: Seeded, model: string): Promise<boolean> {
  const row = seeded.rows.get(model)!;
  return (await delegate(model).count({ where: { [row.key]: row.value } })) > 0;
}

async function clearCleanUp() {
  await prisma.erasureTask.deleteMany({});
  await prisma.accountErasure.deleteMany({});
}

/** Fakes that record what the clean-up asked for. */
function recorder(failing: Partial<Record<'revoke' | 'url' | 'prefix' | 'stripe', boolean>> = {}) {
  const calls = { revoke: [] as string[], url: [] as string[], prefix: [] as Array<[string, Date]>, stripe: [] as string[] };
  return {
    calls,
    handlers: {
      revokeConnection: async (id: string) => {
        if (failing.revoke) throw new Error('Composio is down');
        calls.revoke.push(id);
      },
      deleteBlobUrl: async (url: string) => {
        if (failing.url) throw new Error('file store is down');
        calls.url.push(url);
      },
      deleteBlobPrefix: async (prefix: string, before: Date) => {
        if (failing.prefix) throw new Error('file store is down');
        calls.prefix.push([prefix, before]);
      },
      cancelSubscription: async (id: string) => {
        if (failing.stripe) throw new Error('Stripe is down');
        calls.stripe.push(id);
      },
    },
  };
}

test('every table that holds a business’s data is in the erase plan', () => {
  const planned = new Set<string>(ERASE_PLAN.map(([model]) => model));
  const models = Prisma.dmmf.datamodel.models;
  const missing = models
    .filter((model) => model.fields.some((field) => field.kind === 'scalar' && OWNER_COLUMNS.includes(field.name)))
    .map((model) => model.name)
    .filter((name) => !planned.has(name));
  assert.deepEqual(missing, [], `Add these tables to ERASE_PLAN in account-erasure.service.ts: ${missing.join(', ')}`);

  const known = new Set(models.map((model) => model.name));
  for (const model of planned) assert.ok(known.has(model), `ERASE_PLAN names a table that does not exist: ${model}`);
  assert.equal(planned.size, ERASE_PLAN.length, 'a table is listed twice in ERASE_PLAN');
});

test('deleting a business removes its row from every table and leaves another business alone', async () => {
  await clearCleanUp();
  const gone = await seedBusiness('gone');
  const kept = await seedBusiness('kept');

  const service = new AccountErasureService();
  const result = await service.eraseAccount(gone.accountId, 'SELF');
  assert.equal(result.brandCount, 1);
  assert.equal(result.itemCount, 1);

  for (const [model] of ERASE_PLAN) {
    assert.equal(await rowExists(gone, model), false, `${model}: the deleted business still has a row`);
    assert.equal(await rowExists(kept, model), true, `${model}: the other business lost a row`);
  }

  await service.eraseAccount(kept.accountId, 'OWNER');
});

test('the clean-up outside the database is written down, then done, and holds no names', async () => {
  await clearCleanUp();
  const business = await seedBusiness('tasks', {
    Brand: { slug: 'erase-test-shop' },
    Account: { stripeSubscriptionId: 'sub_test_erase', name: 'Private Name Ltd', email: `${unique('mail')}@example.com` },
    SocialConnection: { composioConnectedAccountId: 'ca_brand_youtube' },
    AccountConnection: { composioConnectedAccountId: 'ca_shared_facebook', pendingComposioConnectedAccountId: 'ca_shared_pending' },
    ContentItem: {
      // Inside the brand's own folder: covered by the folder task.
      assetPath: `${BLOB}/renders/erase-test-shop/item.mp4`,
      // A hand-uploaded clip lives outside it and needs its own task.
      rawAssetPath: `${BLOB}/drive-library/manual/abc-123.mp4`,
    },
  });
  await prisma.musicTrack.updateMany({
    where: { accountId: business.accountId },
    data: { url: `${BLOB}/music/${business.accountId}/song.mp3` },
  });

  const { calls, handlers } = recorder();
  const service = new AccountErasureService(handlers);
  const result = await service.eraseAccount(business.accountId, 'SELF');

  const tasks = await prisma.erasureTask.findMany({ where: { erasureId: result.erasureId } });
  const refs = tasks.map((task) => `${task.kind} ${task.ref}`).sort();
  assert.deepEqual(refs, [
    `BLOB_PREFIX drive-library/erase-test-shop/`,
    `BLOB_PREFIX music/${business.accountId}/`,
    `BLOB_PREFIX renders/erase-test-shop/`,
    `BLOB_URL ${BLOB}/drive-library/manual/abc-123.mp4`,
    'COMPOSIO_CONNECTION ca_brand_youtube',
    'COMPOSIO_CONNECTION ca_shared_facebook',
    'COMPOSIO_CONNECTION ca_shared_pending',
    'STRIPE_SUBSCRIPTION sub_test_erase',
  ]);

  const erasure = await prisma.accountErasure.findUniqueOrThrow({ where: { id: result.erasureId } });
  assert.equal(erasure.finishedAt, null);
  assert.ok(!JSON.stringify({ erasure, tasks }).includes('Private Name'), 'the erasure record must not keep the business name');

  const summary = await service.processPending(10_000);
  assert.deepEqual(summary, { done: 8, failed: 0, skipped: 0, left: 0 });
  assert.deepEqual(calls.revoke.sort(), ['ca_brand_youtube', 'ca_shared_facebook', 'ca_shared_pending']);
  assert.deepEqual(calls.url, [`${BLOB}/drive-library/manual/abc-123.mp4`]);
  assert.deepEqual(calls.stripe, ['sub_test_erase']);
  assert.equal(calls.prefix.length, 3);
  // Only files that existed at the erasure go: the cut-off handed over is the task's own time.
  for (const [, uploadedBefore] of calls.prefix) assert.ok(uploadedBefore.getTime() <= Date.now());

  const finished = await prisma.accountErasure.findUniqueOrThrow({ where: { id: result.erasureId } });
  assert.ok(finished.finishedAt, 'the erasure is marked finished once nothing is left');
});

test('a clean-up that fails is kept and retried; one with nobody to do it waits', async () => {
  await clearCleanUp();
  const business = await seedBusiness('retry', {
    Account: { stripeSubscriptionId: 'sub_test_retry' },
    SocialConnection: { composioConnectedAccountId: 'ca_retry' },
  });

  const down = recorder({ revoke: true });
  const service = new AccountErasureService();
  await service.eraseAccount(business.accountId, 'OWNER');

  // Composio is down, and this caller has no way to cancel a subscription.
  const first = await service.processPending(10_000, { ...down.handlers, cancelSubscription: undefined });
  assert.equal(first.failed, 1);
  assert.equal(first.skipped, 1);
  assert.equal(first.left, 2);
  const failedTask = await prisma.erasureTask.findFirstOrThrow({ where: { kind: 'COMPOSIO_CONNECTION' } });
  assert.equal(failedTask.attempts, 1);
  assert.match(failedTask.lastError ?? '', /Composio is down/);
  const waiting = await prisma.erasureTask.findFirstOrThrow({ where: { kind: 'STRIPE_SUBSCRIPTION' } });
  assert.equal(waiting.attempts, 0, 'waiting for a handler is not a failed attempt');

  const up = recorder();
  const second = await service.processPending(10_000, up.handlers);
  assert.equal(second.left, 0);
  assert.deepEqual(up.calls.revoke, ['ca_retry']);
  assert.deepEqual(up.calls.stripe, ['sub_test_retry']);

  // A task that has failed too often is left for a person, not retried forever.
  const stuckErasure = await prisma.accountErasure.create({ data: { scope: 'ACCOUNT', requestedBy: 'OWNER' } });
  await prisma.erasureTask.create({
    data: { erasureId: stuckErasure.id, kind: 'COMPOSIO_CONNECTION', ref: 'ca_stuck', attempts: MAX_TASK_ATTEMPTS },
  });
  const again = recorder();
  const third = await service.processPending(10_000, again.handlers);
  assert.deepEqual(again.calls.revoke, []);
  assert.equal(third.left, 1);
  await clearCleanUp();
});

test('a file or sign-in something else still uses is never removed', async () => {
  await clearCleanUp();
  const sharedFile = `${BLOB}/drive-library/manual/shared.mp4`;
  const gone = await seedBusiness('shared-gone', {
    ContentItem: { assetPath: sharedFile },
    SocialConnection: { composioConnectedAccountId: 'ca_shared_by_two' },
  });
  const kept = await seedBusiness('shared-kept', {
    ContentItem: { assetPath: sharedFile },
    SocialConnection: { composioConnectedAccountId: 'ca_shared_by_two' },
  });

  const { calls, handlers } = recorder();
  const service = new AccountErasureService(handlers);
  await service.eraseAccount(gone.accountId, 'SELF');
  await service.processPending(10_000);

  assert.deepEqual(calls.url, [], 'a file another business still points at must stay');
  assert.deepEqual(calls.revoke, [], 'a sign-in another row still uses must stay');
  assert.equal(await prisma.erasureTask.count(), 0);

  await service.eraseAccount(kept.accountId, 'OWNER');
  await clearCleanUp();
});

test('the site owner’s own account cannot be deleted', async () => {
  const house = await prisma.account.upsert({
    where: { email: HOUSE_ACCOUNT_EMAIL },
    update: {},
    create: { name: 'House', email: HOUSE_ACCOUNT_EMAIL, passwordHash: 'x' },
  });
  const service = new AccountErasureService();
  await assert.rejects(() => service.eraseAccount(house.id, 'SELF'), ErasureRefusedError);
  await assert.rejects(() => service.eraseAccount(house.id, 'OWNER'), ErasureRefusedError);
  assert.ok(await prisma.account.findUnique({ where: { id: house.id } }), 'the house account is still there');
  await assert.rejects(() => service.eraseAccount('no-such-account', 'OWNER'), ErasureRefusedError);
});

test('deleting one brand leaves the business, its music, its shared sign-in and its ad account', async () => {
  await clearCleanUp();
  const business = await seedBusiness('brand-only', {
    Brand: { slug: 'erase-test-one-brand' },
    Account: { stripeSubscriptionId: 'sub_test_keep' },
    SocialConnection: { composioConnectedAccountId: 'ca_one_brand' },
    AccountConnection: { composioConnectedAccountId: 'ca_business_wide' },
  });
  const sibling = await prisma.brand.create({
    data: { accountId: business.accountId, slug: unique('sibling'), name: 'Sibling', niche: 'n', audience: 'GENERAL', enabledPlatforms: '[]' },
  });

  const service = new AccountErasureService();
  const result = await service.eraseBrand(business.brandId, 'SELF');
  assert.equal(result.brandCount, 1);

  const staysWithBusiness = new Set(['Account', 'MusicTrack', 'AccountConnection', 'AdSettings', 'AdAccount', 'ManagerBrief', 'TelegramChat', 'StaffMember']);
  for (const [model] of ERASE_PLAN) {
    const exists = await rowExists(business, model);
    if (staysWithBusiness.has(model)) assert.equal(exists, true, `${model} belongs to the business and must stay`);
    else assert.equal(exists, false, `${model} belonged to the deleted brand and must go`);
  }
  assert.ok(await prisma.brand.findUnique({ where: { id: sibling.id } }), 'the other brand of the same business stays');
  const adAccount = await prisma.adAccount.findFirstOrThrow({ where: { accountId: business.accountId } });
  assert.equal(adAccount.brandId, null, 'the ad account is un-assigned, not deleted');

  const kinds = (await prisma.erasureTask.findMany({ where: { erasureId: result.erasureId } })).map((task) => `${task.kind} ${task.ref}`).sort();
  assert.deepEqual(kinds, [
    'BLOB_PREFIX drive-library/erase-test-one-brand/',
    'BLOB_PREFIX renders/erase-test-one-brand/',
    'COMPOSIO_CONNECTION ca_one_brand',
  ]);

  await clearCleanUp();
  await service.eraseAccount(business.accountId, 'OWNER');
  await clearCleanUp();
});
