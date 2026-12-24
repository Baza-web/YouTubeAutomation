import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { prisma } from '../prisma/client.js';
import { BrandService } from '../brand/brand.service.js';
import { HOUSE_ACCOUNT_EMAIL } from './house-account.js';
import { roleCan } from './roles.js';
import { StaffError, acceptInvite, addStaff, createBusiness, listStaff, readInvite, removeStaff, renewInvite, setStaffActive, setStaffRole, staffForSession } from './staff.service.js';

before(() => {
  if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? '')) throw new Error('These tests write to the database: local only.');
});
after(() => prisma.$disconnect());

let n = Date.now();
const mail = (who: string) => `${who}-${n++}@example.test`;
const company = (name: string) => createBusiness({ name: `${name} ${n++}`, plan: 'UNLIMITED' });

test('roles: an editor prepares, a manager approves, only an owner owns, an unknown role gets nothing', () => {
  assert.deepEqual((['view', 'edit', 'approve', 'setup', 'own'] as const).map((p) => roleCan('EDITOR', p)), [true, true, false, false, false]);
  assert.deepEqual((['edit', 'approve', 'setup', 'own'] as const).map((p) => roleCan('MANAGER', p)), [true, true, true, false]);
  assert.equal(roleCan('VIEWER', 'edit'), false);
  assert.equal(roleCan('OWNER', 'own'), true);
  assert.equal(roleCan('SUPER', 'view'), false);
});

test('a link works once, sets the person’s own password, and nothing secret is listed', async () => {
  const { accountId } = await company('One');
  const { id, token } = await addStaff(accountId, { name: ' Nimal  P ', email: mail('NIMAL').toUpperCase(), role: 'EDITOR' });
  assert.equal(await staffForSession(id, 1), null, 'no sign-in before a password is set');
  assert.equal((await readInvite(token))?.name, 'Nimal P');
  const [first, second] = await Promise.all([acceptInvite(token, 'hash-a'), acceptInvite(token, 'hash-b')]);
  assert.equal([first, second].filter(Boolean).length, 1);
  assert.equal(await readInvite(token), null);
  const session = (first ?? second)!;
  assert.equal((await staffForSession(session.id, session.sessionVersion))?.role, 'EDITOR');
  const [row] = await listStaff(accountId);
  assert.equal(row!.joined, true);
  assert.equal(JSON.stringify(row).includes('hash'), false);
  const stored = await prisma.staffMember.findUniqueOrThrow({ where: { id } });
  assert.equal(JSON.stringify(stored).includes(token), false);
});

test('links expire, a new link kills the old one, and pausing signs out at once', async () => {
  const { accountId } = await company('Two');
  const { id, token } = await addStaff(accountId, { name: 'Sara', email: mail('sara'), role: 'MANAGER' });
  assert.equal(await acceptInvite(token, 'x', new Date(Date.now() + 8 * 86_400_000)), null);
  const fresh = await renewInvite(accountId, id);
  assert.equal(await acceptInvite(token, 'x'), null);
  const session = (await acceptInvite(fresh, 'x'))!;
  await setStaffRole(accountId, id, 'VIEWER');
  assert.equal((await staffForSession(id, session.sessionVersion))?.role, 'VIEWER', 'a new role counts straight away');
  const open = await renewInvite(accountId, id);
  await setStaffActive(accountId, id, false);
  assert.equal(await staffForSession(id, session.sessionVersion), null);
  assert.equal(await acceptInvite(open, 'x'), null);
  await setStaffActive(accountId, id, true);
  assert.equal(await staffForSession(id, session.sessionVersion), null, 'an old sign-in does not come back');
});

test('one business can never touch another business’s people', async () => {
  const a = await company('Mine');
  const b = await company('Theirs');
  const { id } = await addStaff(a.accountId, { name: 'Ann', email: mail('ann'), role: 'EDITOR' });
  await assert.rejects(setStaffRole(b.accountId, id, 'OWNER'), StaffError);
  await assert.rejects(setStaffActive(b.accountId, id, false), StaffError);
  await assert.rejects(renewInvite(b.accountId, id), StaffError);
  await assert.rejects(removeStaff(b.accountId, id), StaffError);
  assert.equal((await listStaff(b.accountId)).length, 0);
  assert.equal((await listStaff(a.accountId))[0]!.role, 'EDITOR');
});

test('one email is one sign-in, the platform owner’s email is never given out, and bad input is refused', async () => {
  const a = await company('Emails');
  const b = await company('Emails too');
  const email = mail('dup');
  await addStaff(a.accountId, { name: 'D', email, role: 'EDITOR' });
  await assert.rejects(addStaff(b.accountId, { name: 'D', email: email.toUpperCase(), role: 'EDITOR' }), /already has a sign-in/);
  await assert.rejects(addStaff(a.accountId, { name: 'X', email: HOUSE_ACCOUNT_EMAIL, role: 'OWNER' }), /already has a sign-in/);
  await assert.rejects(addStaff(a.accountId, { name: 'X', email: 'nope', role: 'EDITOR' }), StaffError);
  await assert.rejects(addStaff(a.accountId, { name: 'X', email: mail('x'), role: 'ADMIN' }), StaffError);
});

test('a new business: with or without an owner; a refused owner leaves no half-made business', async () => {
  const name = `Prime ${n++}`;
  const made = await createBusiness({ name, plan: 'UNLIMITED', owner: { name: 'Boss', email: mail('boss') } });
  assert.equal((await readInvite(made.token!))?.role, 'OWNER');
  await assert.rejects(createBusiness({ name: name.toUpperCase(), plan: 'LIMITED' }), /already a business/);
  const half = `Half ${n++}`;
  await assert.rejects(createBusiness({ name: half, plan: 'LIMITED', owner: { name: 'B', email: HOUSE_ACCOUNT_EMAIL } }), StaffError);
  assert.equal(await prisma.account.count({ where: { name: half } }), 0);
});

test('a brand address held by one business cannot be taken over by another', async () => {
  const a = await company('Brand A');
  const b = await company('Brand B');
  const brands = new BrandService();
  const slug = `shared-${n++}`;
  const base = { slug, niche: 'gems', audience: 'GENERAL' as const, enabledPlatforms: ['YOUTUBE' as const] };
  await brands.register({ ...base, accountId: a.accountId, name: 'First' });
  await assert.rejects(brands.register({ ...base, accountId: b.accountId, name: 'Second' }), /taken/);
  assert.equal((await prisma.brand.findUniqueOrThrow({ where: { slug } })).name, 'First');
});
