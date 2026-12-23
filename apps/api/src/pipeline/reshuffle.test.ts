import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { reshuffleDriveLibrary } from './drive-reshuffle.js';
import { noteRejectedDriveClip } from './drive-top-up.js';
import { DRIVE_PULL_LIMIT, SHUFFLE_REST_MS, claimNextDriveClip, recycleShuffledClips, setAsideDuplicates } from '../render/drive-source.js';
import { loadNicheContext } from '../agents/niche-judge.js';
import { buildNicheBrief } from '../agents/niche-screener.js';
import { MockTasteWriter, TASTE_REFRESH_EVERY, loadOwnerDecisions, parseClipTaste, refreshClipTaste, type TasteWriter } from '../agents/clip-taste.js';
import { ensureRulingsMatchNiche } from '../agents/niche-reset.js';

// "Reshuffle" on a Human Studio brand, and what the niche agent learns from
// the owner's approvals and rejects. Runs against the local test database
// only. Nothing here talks to Drive, the file store or an AI model: clips
// and videos are rows made by hand, and the taste note is written by a fake.

before(() => {
  const url = process.env.DATABASE_URL ?? '';
  assert.ok(/localhost|127\.0\.0\.1/.test(url), 'reshuffle.test.ts only runs against a local database');
});

const made: { accounts: string[]; brands: string[] } = { accounts: [], brands: [] };

after(async () => {
  const items = await prisma.contentItem.findMany({ where: { brandId: { in: made.brands } }, select: { id: true } });
  const ids = items.map((item) => item.id);
  await prisma.activityLogEntry.deleteMany({ where: { contentItemId: { in: ids } } });
  await prisma.approvalDecision.deleteMany({ where: { contentItemId: { in: ids } } });
  await prisma.publishLog.deleteMany({ where: { contentItemId: { in: ids } } });
  await prisma.contentItem.deleteMany({ where: { brandId: { in: made.brands } } });
  await prisma.driveSourceClip.deleteMany({ where: { brandId: { in: made.brands } } });
  await prisma.agentRun.deleteMany({ where: { brandId: { in: made.brands } } });
  await prisma.brand.deleteMany({ where: { id: { in: made.brands } } });
  await prisma.account.deleteMany({ where: { id: { in: made.accounts } } });
  await prisma.$disconnect();
});

let counter = 0;
const unique = (label: string) => `reshuffle-test-${label}-${Date.now()}-${++counter}`;
/** A Drive file id the way Drive writes them (letters, digits, - and _; long). */
const fileId = (label: string) => `drv_${label}_${Date.now()}_${++counter}`.replace(/[^A-Za-z0-9_-]/g, '');

async function makeBrand(label: string, overrides: Record<string, unknown> = {}) {
  const account = await prisma.account.create({ data: { name: unique(label), email: `${unique(label)}@example.com`, passwordHash: 'not-a-real-hash' } });
  made.accounts.push(account.id);
  const brand = await prisma.brand.create({
    data: {
      accountId: account.id,
      slug: unique(label),
      name: `Test ${label}`,
      niche: 'sapphire jewellery',
      nicheScreenedFor: 'sapphire jewellery',
      contentMode: 'DRIVE_LIBRARY',
      driveFolderId: 'folder-for-tests',
      enabledPlatforms: JSON.stringify(['YOUTUBE']),
      ...overrides,
    },
  });
  made.brands.push(brand.id);
  return brand;
}

/** One Drive clip already loaded onto the brand's list, with its video row in the given state. */
async function loadClip(
  brand: { id: string; slug: string },
  label: string,
  opts: { status?: string; topic?: string; sees?: string | null; contentHash?: string; createdAt?: Date; driveFileId?: string } = {},
) {
  const driveFileId = opts.driveFileId ?? fileId(label);
  const clip = await prisma.driveSourceClip.create({
    data: {
      brandId: brand.id,
      driveFileId,
      fileName: `${label}.mp4`,
      status: 'USED',
      usedAt: new Date(),
      nicheVerdict: 'MATCH',
      nicheSees: opts.sees === undefined ? null : opts.sees,
      nicheCheckedAt: new Date(),
      contentHash: opts.contentHash ?? `md5:${driveFileId}`,
    },
  });
  const item = await prisma.contentItem.create({
    data: {
      brandId: brand.id,
      platform: 'YOUTUBE',
      topic: opts.topic ?? `Title for ${label}`,
      caption: `Caption for ${label}`,
      status: opts.status ?? 'PENDING_APPROVAL',
      assetPath: `https://files.example/drive-library/${brand.slug}/${driveFileId}.mp4`,
      rawAssetPath: `https://files.example/drive-library/${brand.slug}/${driveFileId}-raw.mp4`,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
  });
  await prisma.activityLogEntry.create({ data: { contentItemId: item.id, role: 'Content Creator', action: 'Wrote the title, caption and on-screen hook' } });
  return { clip, item, driveFileId };
}

/** The owner's reject, as the app records it: the decision row, the status, and the note on the Drive clip. */
async function reject(brand: { id: string; slug: string }, item: { id: string; rawAssetPath: string | null }, note?: string) {
  await prisma.approvalDecision.create({ data: { contentItemId: item.id, decision: 'REJECTED', decidedBy: 'operator', note: note ?? null } });
  await prisma.contentItem.update({ where: { id: item.id }, data: { status: 'REJECTED' } });
  assert.equal(await noteRejectedDriveClip(brand, item), 'noted');
}

const clipStatus = async (brandId: string, driveFileId: string) =>
  (await prisma.driveSourceClip.findUnique({ where: { brandId_driveFileId: { brandId, driveFileId } } }))?.status;

test('Reshuffle takes the waiting videos off the list and parks their clips — nothing is rejected', async () => {
  const brand = await makeBrand('basic');
  const waiting = [await loadClip(brand, 'w1'), await loadClip(brand, 'w2'), await loadClip(brand, 'w3')];
  const approved = await loadClip(brand, 'approved', { status: 'APPROVED' });
  const published = await loadClip(brand, 'published', { status: 'PUBLISHED' });
  const rejected = await loadClip(brand, 'rejected');
  await reject(brand, rejected.item);

  const result = await reshuffleDriveLibrary(brand);
  assert.deepEqual(result, { removed: 3, kept: 0 });

  // The three waiting videos are gone, with their trail.
  assert.equal(await prisma.contentItem.count({ where: { id: { in: waiting.map((entry) => entry.item.id) } } }), 0);
  assert.equal(await prisma.activityLogEntry.count({ where: { contentItemId: { in: waiting.map((entry) => entry.item.id) } } }), 0);
  // Their clips are parked, not rejected.
  for (const entry of waiting) assert.equal(await clipStatus(brand.id, entry.driveFileId), 'SHUFFLED');
  // Nothing was recorded as a decision by the reshuffle.
  assert.equal(await prisma.approvalDecision.count({ where: { contentItem: { brandId: brand.id }, decision: 'REJECTED' } }), 1);
  // Videos already decided on are exactly as they were.
  assert.equal((await prisma.contentItem.findUnique({ where: { id: approved.item.id } }))?.status, 'APPROVED');
  assert.equal((await prisma.contentItem.findUnique({ where: { id: published.item.id } }))?.status, 'PUBLISHED');
  assert.equal((await prisma.contentItem.findUnique({ where: { id: rejected.item.id } }))?.status, 'REJECTED');
  assert.equal(await clipStatus(brand.id, approved.driveFileId), 'USED');
  assert.equal(await clipStatus(brand.id, rejected.driveFileId), 'REJECTED');

  const after = await prisma.brand.findUnique({ where: { id: brand.id } });
  assert.ok(after?.reshuffledAt, 'the brand remembers when it was reshuffled');
  assert.ok(after!.reshuffleFillUntil! > new Date(), 'and keeps loading replacements for a while');
});

test('Reshuffle removes at most the 20 on screen; older ones held back move up', async () => {
  const brand = await makeBrand('cap');
  const base = Date.now() - 100 * 60_000;
  const all = [];
  for (let index = 0; index < DRIVE_PULL_LIMIT + 3; index++) {
    all.push(await loadClip(brand, `c${index}`, { createdAt: new Date(base + index * 60_000) }));
  }
  const result = await reshuffleDriveLibrary(brand);
  assert.equal(result.removed, DRIVE_PULL_LIMIT);
  const left = await prisma.contentItem.findMany({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' }, select: { id: true } });
  // The three oldest (the ones the page was holding back) are what is left.
  assert.deepEqual(left.map((item) => item.id).sort(), all.slice(0, 3).map((entry) => entry.item.id).sort());
});

test('Reshuffle leaves a waiting video that is in use elsewhere, was sent before, or is not a Drive clip', async () => {
  const brand = await makeBrand('keep');
  const plain = await loadClip(brand, 'plain');
  // One approval sent this video to a second social: that copy is scheduled.
  const shared = await loadClip(brand, 'shared');
  await prisma.contentItem.create({
    data: { brandId: brand.id, platform: 'INSTAGRAM', topic: 'copy', status: 'APPROVED', copyOfId: shared.item.id, rawAssetPath: shared.item.rawAssetPath },
  });
  // This one went out once before and was sent back for review.
  const sentBefore = await loadClip(brand, 'sent');
  await prisma.publishLog.create({ data: { contentItemId: sentBefore.item.id, platform: 'YOUTUBE', externalId: 'x', url: 'https://example.com/x' } });
  // A waiting video that did not come from this brand's Drive clips.
  const notDrive = await prisma.contentItem.create({ data: { brandId: brand.id, platform: 'YOUTUBE', topic: 'made here', status: 'PENDING_APPROVAL' } });

  const result = await reshuffleDriveLibrary(brand);
  assert.deepEqual(result, { removed: 1, kept: 3 });
  assert.equal(await prisma.contentItem.count({ where: { id: plain.item.id } }), 0);
  for (const id of [shared.item.id, sentBefore.item.id, notDrive.id]) {
    assert.equal((await prisma.contentItem.findUnique({ where: { id } }))?.status, 'PENDING_APPROVAL');
  }
  assert.equal(await clipStatus(brand.id, shared.driveFileId), 'USED');
  assert.equal(await clipStatus(brand.id, sentBefore.driveFileId), 'USED');
});

test('Reshuffle never reaches into another brand, even one holding the same Drive file', async () => {
  const mine = await makeBrand('mine');
  const theirs = await makeBrand('theirs');
  const sameFile = fileId('samefile');
  await loadClip(mine, 'mine1', { driveFileId: sameFile });
  const other = await loadClip(theirs, 'theirs1', { driveFileId: sameFile });
  const otherTrail = await prisma.activityLogEntry.count({ where: { contentItemId: other.item.id } });

  assert.equal((await reshuffleDriveLibrary(mine)).removed, 1);
  assert.equal(await clipStatus(mine.id, sameFile), 'SHUFFLED');
  assert.equal(await clipStatus(theirs.id, sameFile), 'USED');
  assert.equal((await prisma.contentItem.findUnique({ where: { id: other.item.id } }))?.status, 'PENDING_APPROVAL');
  assert.equal(await prisma.activityLogEntry.count({ where: { contentItemId: other.item.id } }), otherTrail);
  assert.equal((await prisma.brand.findUnique({ where: { id: theirs.id } }))?.reshuffledAt, null);
});

test('Reshuffle does nothing on a brand that is not Human Studio, or has no Drive folder', async () => {
  const ai = await makeBrand('ai', { contentMode: 'AUTOMATED' });
  const waiting = await loadClip(ai, 'ai1');
  assert.deepEqual(await reshuffleDriveLibrary(ai), { removed: 0, kept: 0, skipped: 'not-human-studio' });
  assert.equal((await prisma.contentItem.findUnique({ where: { id: waiting.item.id } }))?.status, 'PENDING_APPROVAL');

  const noFolder = await makeBrand('nofolder', { driveFolderId: null });
  await loadClip(noFolder, 'nf1');
  assert.deepEqual(await reshuffleDriveLibrary(noFolder), { removed: 0, kept: 0, skipped: 'no-folder' });
  assert.equal(await prisma.contentItem.count({ where: { brandId: noFolder.id, status: 'PENDING_APPROVAL' } }), 1);
});

test('Skipped clips come back only after everything newer, oldest first — and never the batch just removed', async () => {
  const brand = await makeBrand('recycle');
  const first = [await loadClip(brand, 'a1'), await loadClip(brand, 'a2')];
  const t1 = new Date(Date.now() - 3 * 60 * 60_000);
  await reshuffleDriveLibrary(brand, t1);

  // Straight after a reshuffle the batch it removed is not offered again.
  assert.equal(await recycleShuffledClips(brand.id, 20, new Date(t1.getTime() + 60_000)), 0);
  for (const entry of first) assert.equal(await clipStatus(brand.id, entry.driveFileId), 'SHUFFLED');

  // A second reshuffle removes a second batch; now the first one may return.
  const second = [await loadClip(brand, 'b1'), await loadClip(brand, 'b2')];
  const t2 = new Date(Date.now() - 2 * 60 * 60_000);
  await reshuffleDriveLibrary(brand, t2);
  assert.equal(await recycleShuffledClips(brand.id, 1, new Date(t2.getTime() + 60_000)), 1, 'only as many as there is room for');
  assert.equal(await recycleShuffledClips(brand.id, 20, new Date(t2.getTime() + 60_000)), 1);
  for (const entry of first) assert.equal(await clipStatus(brand.id, entry.driveFileId), 'QUEUED');
  for (const entry of second) assert.equal(await clipStatus(brand.id, entry.driveFileId), 'SHUFFLED');

  // A returning clip keeps the agent's ruling, so it is loaded without a second look.
  const back = await claimNextDriveClip(brand.id);
  assert.ok(back && first.some((entry) => entry.driveFileId === back.driveFileId));
  assert.equal(back!.nicheVerdict, 'MATCH');

  // With no further reshuffle, the second batch returns once it has rested a day.
  assert.equal(await recycleShuffledClips(brand.id, 20, new Date(t2.getTime() + SHUFFLE_REST_MS - 60_000)), 0);
  assert.equal(await recycleShuffledClips(brand.id, 20, new Date(t2.getTime() + SHUFFLE_REST_MS + 60_000)), 2);
});

test('A rejected video never comes back to that brand — not by reshuffle, not as a second copy of the file', async () => {
  const brand = await makeBrand('never');
  const other = await makeBrand('never-other');
  const sameFile = fileId('rej');
  const rejected = await loadClip(brand, 'rejected', { driveFileId: sameFile, contentHash: 'md5:the-same-video' });
  const elsewhere = await loadClip(other, 'elsewhere', { driveFileId: sameFile, contentHash: 'md5:the-same-video' });
  const waiting = await loadClip(brand, 'waiting');
  await reject(brand, rejected.item, 'too dark');
  assert.equal(await clipStatus(brand.id, sameFile), 'REJECTED');
  // The reject is for this brand only.
  assert.equal(await clipStatus(other.id, sameFile), 'USED');
  assert.equal((await prisma.contentItem.findUnique({ where: { id: elsewhere.item.id } }))?.status, 'PENDING_APPROVAL');

  // Reshuffle twice and wait out the rest period: everything parked returns, the reject does not.
  await reshuffleDriveLibrary(brand, new Date(Date.now() - 3 * SHUFFLE_REST_MS));
  await reshuffleDriveLibrary(brand, new Date(Date.now() - 2 * SHUFFLE_REST_MS));
  assert.equal(await recycleShuffledClips(brand.id, 20), 1);
  assert.equal(await clipStatus(brand.id, waiting.driveFileId), 'QUEUED');
  assert.equal(await clipStatus(brand.id, sameFile), 'REJECTED');

  // The same video uploaded to the folder again under a new file id is set aside as a copy.
  const copyId = fileId('rejcopy');
  await prisma.driveSourceClip.create({ data: { brandId: brand.id, driveFileId: copyId, fileName: 'again.mp4', status: 'QUEUED', contentHash: 'md5:the-same-video' } });
  await setAsideDuplicates(brand.id);
  assert.equal(await clipStatus(brand.id, copyId), 'DUPLICATE');

  // Whatever is handed out for loading from now on, it is never the rejected file or its copy.
  const handedOut: string[] = [];
  for (let next = await claimNextDriveClip(brand.id); next; next = await claimNextDriveClip(brand.id)) handedOut.push(next.driveFileId);
  assert.deepEqual(handedOut, [waiting.driveFileId]);
});

test('A second copy of a clip skipped with Reshuffle is not loaded behind its back', async () => {
  const brand = await makeBrand('shufflecopy');
  const skipped = await loadClip(brand, 'skipped', { contentHash: 'md5:skipped-video' });
  await reshuffleDriveLibrary(brand);
  const copyId = fileId('skipcopy');
  await prisma.driveSourceClip.create({ data: { brandId: brand.id, driveFileId: copyId, fileName: 'skipped-again.mp4', status: 'QUEUED', contentHash: 'md5:skipped-video' } });
  await setAsideDuplicates(brand.id);
  assert.equal(await clipStatus(brand.id, copyId), 'DUPLICATE');
  assert.equal(await clipStatus(brand.id, skipped.driveFileId), 'SHUFFLED');
});

test('The niche agent is shown what the owner approved and rejected — for that brand only', async () => {
  const brand = await makeBrand('learn');
  const other = await makeBrand('learn-other');
  await loadClip(brand, 'ok1', { status: 'APPROVED', topic: 'Blue sapphire ring on a hand', sees: 'A sapphire ring held up to the light.' });
  await loadClip(brand, 'ok2', { status: 'PUBLISHED', topic: 'Loose sapphires sorted on a tray' });
  const no1 = await loadClip(brand, 'no1', { topic: 'Street food stall at night', sees: 'A street food stall cooking at night.' });
  await reject(brand, no1.item, 'not our kind of video');
  // A video that was only swapped out with Reshuffle is not a decision.
  await loadClip(brand, 'swapped', { topic: 'Swapped out, never decided' });
  await reshuffleDriveLibrary(brand);
  // Another brand's decisions must not leak in.
  const theirs = await loadClip(other, 'theirs', { topic: 'Other brand reject' });
  await reject(other, theirs.item);

  const context = await loadNicheContext(brand.id);
  assert.ok(context);
  assert.deepEqual(context!.ownerApproved.map((entry) => entry.shows).sort(), [
    'A sapphire ring held up to the light. (titled "Blue sapphire ring on a hand")',
    'Loose sapphires sorted on a tray',
  ]);
  assert.deepEqual(context!.ownerRejected, [
    { shows: 'A street food stall cooking at night. (titled "Street food stall at night")', note: 'not our kind of video' },
  ]);

  const brief = buildNicheBrief({ ...context!, fileName: 'new.mp4', frameCount: 4 });
  assert.match(brief, /latest APPROVED clips[\s\S]*Loose sapphires sorted on a tray/);
  assert.match(brief, /latest REJECTED clips[\s\S]*street food stall[\s\S]*owner's note: not our kind of video/);
  assert.doesNotMatch(brief, /Swapped out|Other brand reject/);
});

test('Rejecting one social of a video that stays live on another is not counted as a "no" to the video', async () => {
  const brand = await makeBrand('dropsocial');
  const root = await loadClip(brand, 'root', { topic: 'Ring video dropped from YouTube only' });
  await prisma.contentItem.create({
    data: { brandId: brand.id, platform: 'INSTAGRAM', topic: 'copy', status: 'APPROVED', copyOfId: root.item.id, rawAssetPath: root.item.rawAssetPath },
  });
  await prisma.contentItem.update({ where: { id: root.item.id }, data: { status: 'REJECTED' } });
  const decisions = await loadOwnerDecisions(brand.id);
  assert.deepEqual(decisions.rejected, []);
});

test('The taste note is written after 5 decisions, rewritten every 5 more, and kept per brand', async () => {
  const brand = await makeBrand('taste');
  const other = await makeBrand('taste-other');
  let calls = 0;
  const writer: TasteWriter = {
    async write(input) {
      calls += 1;
      return { uses: `uses#${calls} from ${input.approved.length} approved`, avoids: `avoids#${calls} from ${input.rejected.length} rejected` };
    },
  };

  for (let index = 0; index < TASTE_REFRESH_EVERY - 1; index++) {
    const entry = await loadClip(brand, `r${index}`);
    await reject(brand, entry.item);
  }
  assert.equal(await refreshClipTaste(brand.id, writer), false, 'four decisions are not enough to learn from');
  assert.equal(calls, 0);

  await loadClip(brand, 'a0', { status: 'APPROVED' });
  assert.equal(await refreshClipTaste(brand.id, writer), true);
  assert.equal(calls, 1);
  let stored = await prisma.brand.findUnique({ where: { id: brand.id } });
  assert.deepEqual(parseClipTaste(stored!.clipTaste), { uses: 'uses#1 from 1 approved', avoids: 'avoids#1 from 4 rejected' });
  assert.equal(stored!.clipTasteDecisions, 5);

  // Nothing new: not rewritten (and no AI call made).
  assert.equal(await refreshClipTaste(brand.id, writer), false);
  for (let index = 0; index < TASTE_REFRESH_EVERY - 1; index++) await loadClip(brand, `b${index}`, { status: 'APPROVED' });
  assert.equal(await refreshClipTaste(brand.id, writer), false, 'four more are not enough for a rewrite');
  await loadClip(brand, 'b-last', { status: 'PUBLISHED' });
  assert.equal(await refreshClipTaste(brand.id, writer), true);
  assert.equal(calls, 2);
  stored = await prisma.brand.findUnique({ where: { id: brand.id } });
  assert.equal(stored!.clipTasteDecisions, 10);

  // The agent is told what it has learned — on this brand, not the other.
  const context = await loadNicheContext(brand.id);
  assert.equal(context!.taste?.uses, 'uses#2 from 6 approved');
  assert.match(buildNicheBrief({ ...context!, fileName: 'x.mp4', frameCount: 4 }), /it uses: uses#2[\s\S]*it turns down: avoids#2/);
  assert.equal((await loadNicheContext(other.id))!.taste, null);
  assert.equal((await prisma.brand.findUnique({ where: { id: other.id } }))!.clipTaste, null);

  // A failed write (no answer from the model) leaves the old note in place.
  await loadClip(brand, 'c0', { status: 'APPROVED' });
  for (let index = 1; index < TASTE_REFRESH_EVERY; index++) await loadClip(brand, `c${index}`, { status: 'APPROVED' });
  assert.equal(await refreshClipTaste(brand.id, { write: async () => null }), false);
  assert.equal(parseClipTaste((await prisma.brand.findUnique({ where: { id: brand.id } }))!.clipTaste)?.uses, 'uses#2 from 6 approved');
});

test('Changing the niche forgets what was learned about the old one', async () => {
  const brand = await makeBrand('nichechange');
  for (let index = 0; index < TASTE_REFRESH_EVERY; index++) {
    const entry = await loadClip(brand, `old${index}`, { topic: `Old niche clip ${index}` });
    await reject(brand, entry.item);
  }
  const parked = await loadClip(brand, 'parked');
  await reshuffleDriveLibrary(brand);
  assert.equal(await refreshClipTaste(brand.id, new MockTasteWriter()), true);
  assert.ok((await loadNicheContext(brand.id))!.ownerRejected.length > 0);

  await prisma.brand.update({ where: { id: brand.id }, data: { niche: 'travel vlogs' } });
  await ensureRulingsMatchNiche(brand.id);

  const after = await prisma.brand.findUnique({ where: { id: brand.id } });
  assert.equal(after!.clipTaste, null);
  assert.equal(after!.clipTasteDecisions, 0);
  const context = await loadNicheContext(brand.id);
  assert.equal(context!.taste, null);
  assert.deepEqual(context!.ownerRejected, [], 'rejects made under the old niche are no longer shown to the agent');
  // …but the rejected files themselves still never come back.
  assert.equal(await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'REJECTED' } }), TASTE_REFRESH_EVERY);
  // A clip parked by Reshuffle loses its old-niche ruling, so it is judged again when it returns.
  const parkedClip = await prisma.driveSourceClip.findUnique({ where: { brandId_driveFileId: { brandId: brand.id, driveFileId: parked.driveFileId } } });
  assert.equal(parkedClip!.status, 'SHUFFLED');
  assert.equal(parkedClip!.nicheVerdict, null);
});

test('Reshuffle keeps priority videos unless another priority video can take their place, and brings them back first', async () => {
  const brand = await makeBrand('priority');
  const general = await loadClip(brand, 'general');
  const prio = await loadClip(brand, 'prio');
  await prisma.driveSourceClip.update({ where: { id: prio.clip.id }, data: { isPriority: true } });
  assert.deepEqual(await reshuffleDriveLibrary(brand), { removed: 1, kept: 1, keptPriority: 1 });
  assert.equal(await clipStatus(brand.id, general.driveFileId), 'SHUFFLED');
  assert.equal(await clipStatus(brand.id, prio.driveFileId), 'USED');

  await prisma.driveSourceClip.create({ data: { brandId: brand.id, driveFileId: fileId('fresh'), fileName: 'fresh.mp4', status: 'QUEUED', isPriority: true } });
  assert.deepEqual(await reshuffleDriveLibrary(brand), { removed: 1, kept: 0 });
  const later = new Date(Date.now() + SHUFFLE_REST_MS + 60_000);
  assert.equal(await recycleShuffledClips(brand.id, 1, later), 1);
  assert.equal(await clipStatus(brand.id, prio.driveFileId), 'QUEUED', 'the priority one returns before the general one');
});
