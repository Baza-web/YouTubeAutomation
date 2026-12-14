/**
 * Tests for each brand's own Facebook login for ads. LOCAL test database
 * only; Facebook is replaced by a fake, so nothing is sent anywhere.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5433/baza_ads_test \
 *   DIRECT_URL=$DATABASE_URL npm run test:meta-login -w @baza/api
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { prisma } from '../prisma/client.js';
import { AdAccessError, AdRuleError, type AdActor } from './access.js';
import { verifyAdAccount } from './accounts.service.js';
import { brandMetaLogin, linkMetaAdAccount, parseMetaAdAccounts, setMetaLoginGateway, type MetaLoginAdAccount } from './meta-login.js';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  throw new Error('These tests write ad tables: DATABASE_URL must point at a local test database.');
}
delete process.env.META_ADS_ACCESS_TOKEN; // the server-wide token must never be used from here

const ids = { acctA: '', acctB: '', gems: '', kids: '', other: '' };
let owner: AdActor;
let ownerB: AdActor;
let analyst: AdActor;
let ai: AdActor;

/** What each brand's fake Facebook login can see, by brand id. */
const logins = new Map<string, { label: string; accounts: MetaLoginAdAccount[] }>();
const asked: string[] = [];
const acct = (id: string, name: string, accountStatus = 'ACTIVE', currency = 'USD'): MetaLoginAdAccount => ({
  externalAccountId: id,
  name,
  currency,
  accountStatus,
  businessName: 'Test Business',
});

async function wipe() {
  const accts = await prisma.account.findMany({ where: { email: { endsWith: '@metalogin-test.local' } }, select: { id: true } });
  const acctIds = accts.map((a) => a.id);
  const brandIds = (await prisma.brand.findMany({ where: { accountId: { in: acctIds } }, select: { id: true } })).map((b) => b.id);
  await prisma.adAccount.deleteMany({ where: { accountId: { in: acctIds } } });
  await prisma.adAuditLog.deleteMany({ where: { brandId: { in: brandIds } } });
  await prisma.brand.deleteMany({ where: { id: { in: brandIds } } });
  await prisma.account.deleteMany({ where: { id: { in: acctIds } } });
}

const rejects = async (fn: () => Promise<unknown>, kind: typeof AdAccessError | typeof AdRuleError, match?: RegExp) => {
  await assert.rejects(fn, (err: Error) => {
    assert.ok(err instanceof kind, `expected ${kind.name}, got ${err.name}: ${err.message}`);
    if (match) assert.match(err.message, match);
    return true;
  });
};

before(async () => {
  await wipe();
  const a = await prisma.account.create({ data: { name: 'ML House', email: 'house@metalogin-test.local', passwordHash: 'not-a-real-hash' } });
  const b = await prisma.account.create({ data: { name: 'ML Other', email: 'other@metalogin-test.local', passwordHash: 'not-a-real-hash' } });
  ids.acctA = a.id;
  ids.acctB = b.id;
  ids.gems = (await prisma.brand.create({ data: { accountId: a.id, slug: 'metalogin-gems', name: 'Gems', niche: 'gems', enabledPlatforms: '[]' } })).id;
  ids.kids = (await prisma.brand.create({ data: { accountId: a.id, slug: 'metalogin-kids', name: 'Kids', niche: 'kids', enabledPlatforms: '[]' } })).id;
  ids.other = (await prisma.brand.create({ data: { accountId: b.id, slug: 'metalogin-other', name: 'Other', niche: 'shoes', enabledPlatforms: '[]' } })).id;
  // One supplied account the business has but no brand yet, one that belongs to Kids.
  await prisma.adAccount.create({ data: { accountId: a.id, platform: 'META', externalAccountId: '5550001', name: 'Supplied', currency: 'USD', createdBy: 'owner' } });
  await prisma.adAccount.create({ data: { accountId: a.id, brandId: ids.kids, platform: 'META', externalAccountId: '5550002', name: 'Kids Ads', currency: 'USD', createdBy: 'owner' } });

  owner = { accountId: a.id, id: 'owner', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  ownerB = { accountId: b.id, id: 'owner-b', kind: 'USER', role: 'SUPER_ADMIN', brandIds: 'ALL' };
  analyst = { accountId: a.id, id: 'analyst', kind: 'USER', role: 'ADVERTISING_ANALYST', brandIds: 'ALL' };
  ai = { accountId: a.id, id: 'ai', kind: 'AI', role: 'SUPER_ADMIN', brandIds: 'ALL' };

  // Gems signed in with one Facebook login, Kids with a different one, Other not at all.
  logins.set(ids.gems, { label: 'Gem Owner', accounts: [acct('5550001', 'Supplied'), acct('5550002', 'Kids Ads'), acct('5550003', 'New Gem Ads', 'ACTIVE', 'LKR'), acct('5550004', 'Old Ads', 'DISABLED')] });
  logins.set(ids.kids, { label: 'Kids Owner', accounts: [acct('5550002', 'Kids Ads')] });
  setMetaLoginGateway({
    isConfigured: () => true,
    status: async (brandId) => {
      const login = logins.get(brandId);
      return login ? { status: 'CONNECTED', label: login.label, connectedAt: new Date() } : { status: 'NOT_CONNECTED', label: null, connectedAt: null };
    },
    listAdAccounts: async (brand) => {
      asked.push(brand.slug);
      const login = logins.get(brand.id);
      if (!login) throw new AdRuleError('This brand has not connected Facebook for ads yet.');
      return login.accounts;
    },
  });
});

after(async () => {
  setMetaLoginGateway(null);
  await wipe();
  await prisma.$disconnect();
});

describe('Facebook login for ads, per brand', () => {
  test("lists only the brand's own login's accounts, marked by who has them", async () => {
    const view = await brandMetaLogin(owner, ids.gems);
    assert.equal(view.status, 'CONNECTED');
    assert.equal(view.label, 'Gem Owner');
    const linked = Object.fromEntries(view.accounts.map((a) => [a.externalAccountId, a.linked]));
    assert.deepEqual(linked, { '5550001': 'UNASSIGNED', '5550002': 'OTHER_BRAND', '5550003': 'NO', '5550004': 'NO' });
    // Kids uses a different Facebook login and sees only its own account.
    const kids = await brandMetaLogin(owner, ids.kids);
    assert.equal(kids.label, 'Kids Owner');
    assert.deepEqual(kids.accounts.map((a) => a.externalAccountId), ['5550002']);
    assert.deepEqual(asked.slice(-2), ['metalogin-gems', 'metalogin-kids'], 'each brand is asked through its own sign-in');
  });

  test('a brand with no login says so and asks Facebook nothing', async () => {
    asked.length = 0;
    const view = await brandMetaLogin(ownerB, ids.other);
    assert.equal(view.status, 'NOT_CONNECTED');
    assert.equal(view.accounts.length, 0);
    assert.equal(asked.length, 0);
  });

  test('links a new account from the login, with the name and currency Meta gave', async () => {
    const row = await linkMetaAdAccount(owner, ids.gems, 'act_5550003');
    assert.equal(row.brandId, ids.gems);
    assert.equal(row.name, 'New Gem Ads');
    assert.equal(row.currency, 'LKR');
    assert.equal(row.status, 'VERIFIED');
    const audit = await prisma.adAuditLog.findFirst({ where: { action: 'ad_account.linked_from_login', entityId: row.id } });
    assert.ok(audit, 'linking is in the audit log');
  });

  test("gives the business's unassigned account to the brand instead of making a second one", async () => {
    const row = await linkMetaAdAccount(owner, ids.gems, '5550001');
    assert.equal(row.brandId, ids.gems);
    assert.equal(await prisma.adAccount.count({ where: { accountId: ids.acctA, externalAccountId: '5550001' } }), 1);
  });

  test("never takes an account that belongs to another brand", async () => {
    await rejects(() => linkMetaAdAccount(owner, ids.gems, '5550002'), AdRuleError, /another brand/);
    const row = await prisma.adAccount.findFirstOrThrow({ where: { accountId: ids.acctA, externalAccountId: '5550002' } });
    assert.equal(row.brandId, ids.kids);
  });

  test("refuses an id the brand's login cannot use, even one typed into the form", async () => {
    await rejects(() => linkMetaAdAccount(owner, ids.gems, '9999999'), AdRuleError, /cannot use that ad account/);
    await rejects(() => linkMetaAdAccount(owner, ids.kids, '5550003'), AdRuleError, /cannot use that ad account/);
    assert.equal(await prisma.adAccount.count({ where: { externalAccountId: '9999999' } }), 0);
  });

  test('an account Meta reports as disabled is linked but marked as a problem', async () => {
    const row = await linkMetaAdAccount(owner, ids.gems, '5550004');
    assert.equal(row.status, 'ACCESS_ERROR');
    assert.match(row.statusNote ?? '', /DISABLED/);
  });

  test('another business, an analyst and an AI cannot link anything', async () => {
    await rejects(() => linkMetaAdAccount(ownerB, ids.gems, '5550003'), AdAccessError);
    await rejects(() => brandMetaLogin(ownerB, ids.gems), AdAccessError);
    await rejects(() => linkMetaAdAccount(analyst, ids.gems, '5550003'), AdAccessError);
    await rejects(() => linkMetaAdAccount(ai, ids.gems, '5550003'), AdAccessError);
  });

  test('a brand without a login cannot link', async () => {
    await rejects(() => linkMetaAdAccount(ownerB, ids.other, '5550003'), AdRuleError, /Connect Facebook/);
  });

  test("Check access uses the brand's own login, not the server-wide token", async () => {
    const row = await prisma.adAccount.findFirstOrThrow({ where: { accountId: ids.acctA, externalAccountId: '5550003' } });
    const checked = await verifyAdAccount(owner, row.id);
    assert.equal(checked.status, 'VERIFIED');
    assert.match(checked.statusNote ?? '', /this brand's Facebook login/);
    // The login loses access: the next check says so.
    logins.get(ids.gems)!.accounts = logins.get(ids.gems)!.accounts.filter((a) => a.externalAccountId !== '5550003');
    const again = await verifyAdAccount(owner, row.id);
    assert.equal(again.status, 'ACCESS_ERROR');
    assert.match(again.statusNote ?? '', /can no longer use/);
  });
});

describe("reading Meta's answer", () => {
  test('keeps real accounts and drops anything malformed', () => {
    const parsed = parseMetaAdAccounts({
      data: [
        { id: 'act_123456', account_id: '123456', name: 'Shop Ads', currency: 'USD', account_status: 1, business_name: 'Shop' },
        { id: 'act_123456', account_id: '123456', name: 'duplicate' },
        { id: 'not-a-number', name: 'junk' },
        { account_id: '7654321', currency: 'usd', account_status: 2 },
        'nonsense',
      ],
    });
    assert.deepEqual(parsed, [
      { externalAccountId: '123456', name: 'Shop Ads', currency: 'USD', accountStatus: 'ACTIVE', businessName: 'Shop' },
      { externalAccountId: '7654321', name: 'Ad account 7654321', currency: null, accountStatus: 'DISABLED', businessName: null },
    ]);
    assert.deepEqual(parseMetaAdAccounts({ response_data: { data: [{ account_id: '111111', name: 'Wrapped' }] } }).map((a) => a.name), ['Wrapped']);
    assert.deepEqual(parseMetaAdAccounts(null), []);
  });
});
