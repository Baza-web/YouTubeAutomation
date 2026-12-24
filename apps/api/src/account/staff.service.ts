import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { HOUSE_ACCOUNT_EMAIL } from './house-account.js';
import { isStaffRole, type StaffRole } from './roles.js';

/**
 * The people who can sign in to a business.
 *
 * Nobody types a password for someone else: adding a person makes a
 * private link, and the person picks their own password with it. Only a
 * hash of the link and of the password is stored. Every call takes the
 * accountId of the signed-in business and only ever touches its people.
 */
export const INVITE_DAYS = 7;

/** Shown to the person as it is. */
export class StaffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaffError';
  }
}

const hash = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
const looksLikeToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);

function newInvite(now: Date) {
  const token = randomBytes(32).toString('base64url');
  return { token, data: { inviteTokenHash: hash(token), inviteExpiresAt: new Date(now.getTime() + INVITE_DAYS * 86_400_000) } };
}

function cleanPerson(input: { name: string; email: string }) {
  const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 80);
  const email = input.email.trim().toLowerCase();
  if (!name) throw new StaffError('Type the person’s name.');
  if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new StaffError('That email does not look right.');
  return { name, email };
}

/** One email is one sign-in on the whole site, so a sign-in can never open two businesses. */
async function assertEmailFree(tx: Prisma.TransactionClient, email: string): Promise<void> {
  const taken =
    email === HOUSE_ACCOUNT_EMAIL ||
    (await tx.account.findUnique({ where: { email }, select: { id: true } })) ||
    (await tx.staffMember.findUnique({ where: { email }, select: { id: true } }));
  if (taken) throw new StaffError('That email already has a sign-in here. Use another one.');
}

async function createPerson(tx: Prisma.TransactionClient, accountId: string, person: { name: string; email: string }, role: StaffRole, now: Date) {
  await assertEmailFree(tx, person.email);
  const invite = newInvite(now);
  const row = await tx.staffMember.create({ data: { accountId, ...person, role, ...invite.data }, select: { id: true } });
  return { id: row.id, token: invite.token };
}

const emailRace = (err: unknown): never => {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new StaffError('That email already has a sign-in here. Use another one.');
  throw err;
};

export async function listStaff(accountId: string) {
  const rows = await prisma.staffMember.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' } });
  // The hashes stay here.
  return rows.map(({ passwordHash, inviteTokenHash, sessionVersion: _v, ...row }) => ({
    ...row,
    joined: passwordHash !== null,
    inviteOpen: inviteTokenHash !== null && row.inviteExpiresAt !== null && row.inviteExpiresAt > new Date(),
  }));
}
export type StaffRow = Awaited<ReturnType<typeof listStaff>>[number];

export async function addStaff(accountId: string, input: { name: string; email: string; role: string }, now = new Date()): Promise<{ id: string; token: string }> {
  const person = cleanPerson(input);
  if (!isStaffRole(input.role)) throw new StaffError('Pick what this person may do.');
  const role = input.role;
  return prisma.$transaction((tx) => createPerson(tx, accountId, person, role, now)).catch(emailRace);
}

/** A fresh link: for someone who lost theirs, or forgot their password. Any older link stops working. */
export async function renewInvite(accountId: string, staffId: string, now = new Date()): Promise<string> {
  const invite = newInvite(now);
  const done = await prisma.staffMember.updateMany({ where: { id: staffId, accountId, active: true }, data: invite.data });
  if (done.count === 0) throw new StaffError('That person is not in this business, or is paused.');
  return invite.token;
}

export async function setStaffRole(accountId: string, staffId: string, role: string): Promise<void> {
  if (!isStaffRole(role)) throw new StaffError('Pick what this person may do.');
  const done = await prisma.staffMember.updateMany({ where: { id: staffId, accountId }, data: { role } });
  if (done.count === 0) throw new StaffError('That person is not in this business.');
}

/** Pausing signs the person out everywhere at once and cancels an open link. */
export async function setStaffActive(accountId: string, staffId: string, active: boolean): Promise<void> {
  const done = await prisma.staffMember.updateMany({
    where: { id: staffId, accountId },
    data: { active, sessionVersion: { increment: 1 }, ...(active ? {} : { inviteTokenHash: null, inviteExpiresAt: null }) },
  });
  if (done.count === 0) throw new StaffError('That person is not in this business.');
}

/** Removes the sign-in only. What the person did stays in the history. */
export async function removeStaff(accountId: string, staffId: string): Promise<void> {
  const done = await prisma.staffMember.deleteMany({ where: { id: staffId, accountId } });
  if (done.count === 0) throw new StaffError('That person is not in this business.');
}

/** Who a link is for, or null when it is wrong, used, replaced or too old. */
export async function readInvite(token: string, now = new Date()) {
  if (!looksLikeToken(token)) return null;
  return prisma.staffMember.findFirst({
    where: { inviteTokenHash: hash(token), inviteExpiresAt: { gt: now }, active: true },
    select: { name: true, email: true, role: true, account: { select: { name: true } } },
  });
}

/** Sets the person's own password and uses the link up. One conditional update, so a link works once. */
export async function acceptInvite(token: string, passwordHash: string, now = new Date()): Promise<{ id: string; sessionVersion: number } | null> {
  if (!looksLikeToken(token)) return null;
  const inviteTokenHash = hash(token);
  const person = await prisma.staffMember.findFirst({ where: { inviteTokenHash }, select: { id: true } });
  if (!person) return null;
  const done = await prisma.staffMember.updateMany({
    where: { id: person.id, inviteTokenHash, inviteExpiresAt: { gt: now }, active: true },
    data: { passwordHash, inviteTokenHash: null, inviteExpiresAt: null, sessionVersion: { increment: 1 }, lastSignInAt: now },
  });
  if (done.count === 0) return null;
  return prisma.staffMember.findUnique({ where: { id: person.id }, select: { id: true, sessionVersion: true } });
}

/** The person a sign-in belongs to, read fresh on every request: a pause, a removal or a new role counts at once. */
export async function staffForSession(staffId: string, sessionVersion: number) {
  const row = await prisma.staffMember.findUnique({
    where: { id: staffId },
    select: { id: true, accountId: true, name: true, role: true, active: true, passwordHash: true, sessionVersion: true, account: { select: { name: true, email: true } } },
  });
  if (!row || !row.active || !row.passwordHash || row.sessionVersion !== sessionVersion) return null;
  return { id: row.id, accountId: row.accountId, name: row.name, role: row.role, companyName: row.account.name, companyEmail: row.account.email };
}

/** A new business, with its first owner when their details are known. */
export async function createBusiness(
  input: { name: string; plan: string; owner?: { name: string; email: string } | null },
  now = new Date(),
): Promise<{ accountId: string; token: string | null }> {
  const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) throw new StaffError('Type the business name.');
  const owner = input.owner ? cleanPerson(input.owner) : null;
  return prisma
    .$transaction(async (tx) => {
      const same = await tx.account.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } });
      if (same) throw new StaffError(`There is already a business called "${name}".`);
      const account = await tx.account.create({ data: { name, plan: input.plan }, select: { id: true } });
      const person = owner ? await createPerson(tx, account.id, owner, 'OWNER', now) : null;
      return { accountId: account.id, token: person?.token ?? null };
    })
    .catch(emailRace);
}
