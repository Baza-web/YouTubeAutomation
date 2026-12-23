import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { setDriveListerForTests, type DriveListedFile, type DriveLister } from './drive-listing.js';
import { PER_FOLDER_LIMIT, MAX_DEEP_VIDEO_BYTES, chooseFromHeld, driveScanProgress, foldersInside, syncDeepDriveQueue } from './drive-deep-scan.js';
import { DRIVE_PULL_LIMIT, claimNextDriveClip, syncDriveQueue } from './drive-source.js';

// The deep search of a Human Studio brand's main Drive folder. Runs against
// the local test database only. Nothing here talks to Google Drive: a small
// pretend Drive (folders and videos held in memory) answers the listings.

before(() => {
  const url = process.env.DATABASE_URL ?? '';
  assert.ok(/localhost|127\.0\.0\.1/.test(url), 'drive-deep-scan.test.ts only runs against a local database');
});

const made: { accounts: string[]; brands: string[] } = { accounts: [], brands: [] };

after(async () => {
  setDriveListerForTests(null);
  await prisma.driveSourceClip.deleteMany({ where: { brandId: { in: made.brands } } });
  await prisma.driveScanState.deleteMany({ where: { brandId: { in: made.brands } } });
  await prisma.brand.deleteMany({ where: { id: { in: made.brands } } });
  await prisma.account.deleteMany({ where: { id: { in: made.accounts } } });
  await prisma.$disconnect();
});

let counter = 0;
const unique = (label: string) => `deep-test-${label}-${Date.now()}-${++counter}`;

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
      driveFolderId: 'MAIN',
      enabledPlatforms: JSON.stringify(['YOUTUBE']),
      ...overrides,
    },
  });
  made.brands.push(brand.id);
  return { id: brand.id, slug: brand.slug, driveFolderId: brand.driveFolderId! };
}

/** A pretend Drive. Listings behave like the real one: newest first, a page at a time, filtered by the dates in the query. */
class PretendDrive implements DriveLister {
  folders: Array<DriveListedFile & { createdTime: string }> = [];
  videos: DriveListedFile[] = [];
  calls = { folders: 0, videos: 0 };
  failVideos = false;
  private n = 0;
  constructor(private readonly pageSize = 50) {}

  folder(id: string, parent: string, name = id, createdTime = '2020-01-01T00:00:00.000Z') {
    this.folders.push({ id, name, parents: [parent], createdTime });
    return this;
  }
  /** `day` is a day number: a bigger number is a newer file. */
  video(folderId: string, day: number, opts: { name?: string; md5?: string; size?: number; id?: string } = {}) {
    const n = ++this.n;
    const id = opts.id ?? `vid${n}`;
    this.videos.push({
      id,
      name: opts.name ?? `${id}.mov`,
      parents: [folderId],
      createdTime: new Date(Date.UTC(2026, 0, 1) + day * 86_400_000 + n).toISOString(),
      size: String(opts.size ?? 1_000_000),
      md5Checksum: opts.md5 ?? `md5-${id}`,
      mimeType: 'video/quicktime',
    });
    return id;
  }
  /** A photo; `mimeType` defaults to JPEG. */
  photo(folderId: string, day: number, opts: { name?: string; mimeType?: string } = {}) {
    const n = ++this.n;
    const id = `pic${n}`;
    this.videos.push({
      id,
      name: opts.name ?? `${id}.jpg`,
      parents: [folderId],
      createdTime: new Date(Date.UTC(2026, 0, 1) + day * 86_400_000 + n).toISOString(),
      size: '2000000',
      md5Checksum: `md5-${id}`,
      mimeType: opts.mimeType ?? 'image/jpeg',
    });
    return id;
  }

  async list(args: { q: string; pageToken?: string }) {
    const isFolders = args.q.includes('google-apps.folder');
    if (isFolders) this.calls.folders++;
    else this.calls.videos++;
    if (!isFolders && this.failVideos) return null;
    const bound = (op: string) => {
      const match = args.q.match(new RegExp(`createdTime ${op} '([^']+)'`));
      return match ? new Date(match[1]!).getTime() : null;
    };
    const after = bound('>');
    const from = bound('>=');
    const upTo = bound('<=');
    // Like Drive: only the file types the query asks for.
    const typeAsked = (type = '') =>
      isFolders || (type.startsWith('video/') ? args.q.includes("mimeType contains 'video/'") : args.q.includes(`mimeType = '${type}'`));
    const parents = [...args.q.matchAll(/'([^']+)' in parents/g)].map((match) => match[1]!);
    let files = (isFolders ? this.folders : this.videos).filter((file) => {
      if (parents.length > 0 && !(file.parents ?? []).some((parent) => parents.includes(parent))) return false;
      if (!typeAsked(file.mimeType)) return false;
      const t = new Date(file.createdTime!).getTime();
      return (after === null || t > after) && (from === null || t >= from) && (upTo === null || t <= upTo);
    });
    files = [...files].sort((a, b) => (a.createdTime! < b.createdTime! ? 1 : -1));
    const start = Number(args.pageToken ?? 0);
    const page = files.slice(start, start + this.pageSize);
    return { files: page, nextPageToken: start + this.pageSize < files.length ? String(start + this.pageSize) : undefined };
  }
}

const clipsOf = (brandId: string, status?: string) =>
  prisma.driveSourceClip.findMany({ where: { brandId, ...(status ? { status } : {}) }, orderBy: { driveCreatedAt: 'desc' } });
const queuedNames = async (brandId: string) => (await clipsOf(brandId, 'QUEUED')).map((clip) => clip.fileName);
/** Marks everything in line as loaded onto the review list, the way a pull does. */
const loadAllQueued = (brandId: string) =>
  prisma.driveSourceClip.updateMany({ where: { brandId, status: 'QUEUED' }, data: { status: 'USED', usedAt: new Date() } });
const run = (brand: { id: string; slug: string; driveFolderId: string }, drive: DriveLister, now?: Date) =>
  syncDeepDriveQueue(brand, drive, { limit: DRIVE_PULL_LIMIT, now });

test('Folders inside folders are found, however deep — and nothing outside the main folder', () => {
  const map = foldersInside('MAIN', [
    { id: 'A', name: 'Rings', parents: ['MAIN'] },
    { id: 'A1', name: 'BZ1415', parents: ['A'] },
    { id: 'A1x', name: 'Edited', parents: ['A1'] },
    { id: 'OTHER', name: 'Another business', parents: ['root'] },
    { id: 'O1', name: 'BZ1415', parents: ['OTHER'] },
  ]);
  assert.deepEqual(Object.keys(map).sort(), ['A', 'A1', 'A1x', 'MAIN']);
  assert.deepEqual(map.A1x, ['Edited', 'A1']);
});

test('Videos are found in subfolders several levels down, newest first', async () => {
  const brand = await makeBrand('deep');
  const drive = new PretendDrive().folder('A', 'MAIN').folder('B', 'A').folder('C', 'B', 'GB111').folder('X', 'ELSEWHERE');
  drive.video('MAIN', 1, { name: 'top-level.mov' });
  drive.video('B', 2, { name: 'two-down.mov' });
  drive.video('C', 3, { name: 'three-down.mov' });
  drive.video('X', 9, { name: 'other-business.mov' });
  assert.equal(await run(brand, drive), 3);
  assert.deepEqual(await queuedNames(brand.id), ['three-down.mov', 'two-down.mov', 'top-level.mov']);
  const deepest = (await clipsOf(brand.id)).find((clip) => clip.fileName === 'three-down.mov')!;
  assert.equal(deepest.folderId, 'C');
  assert.equal(deepest.folderName, 'GB111');
  // The newest one is handed out first.
  assert.equal((await claimNextDriveClip(brand.id))?.fileName, 'three-down.mov');
});

test('A product folder with many takes gives only a few; the rest wait', async () => {
  const brand = await makeBrand('cap');
  const drive = new PretendDrive(10).folder('GB111', 'MAIN').folder('BZ123', 'MAIN'); // 10 files per page
  for (let i = 0; i < 15; i++) drive.video('GB111', 100 + i, { name: `gb111-${i}.mov` });
  for (let i = 0; i < 12; i++) drive.video('BZ123', 50 + i, { name: `bz123-${i}.mov` });
  for (let i = 0; i < 120; i++) drive.video('ELSEWHERE', i % 40, { name: `other-business-${i}.mov` });

  // The search is still working back through an older part of the Drive.
  // There are 16 free places and only two product folders found so far —
  // each still gives just its four newest. The free places stay free.
  await run(brand, drive);
  assert.equal((await driveScanProgress(brand.id))?.finished, false);
  assert.deepEqual(
    (await queuedNames(brand.id)).sort(),
    ['bz123-10.mov', 'bz123-11.mov', 'bz123-8.mov', 'bz123-9.mov', 'gb111-11.mov', 'gb111-12.mov', 'gb111-13.mov', 'gb111-14.mov'],
  );
  assert.equal((await clipsOf(brand.id, 'HELD')).length, 19, 'the other takes of the same two products wait');

  // Another run while the search is still going: still no more from those two folders.
  await run(brand, drive);
  assert.equal((await driveScanProgress(brand.id))?.finished, false);
  assert.equal((await clipsOf(brand.id, 'QUEUED')).length, 8);
});

test('Only when the whole search has finished and every folder has had its turn does a folder give more', async () => {
  const brand = await makeBrand('round');
  const drive = new PretendDrive().folder('GB111', 'MAIN').folder('BZ123', 'MAIN');
  for (let i = 0; i < 15; i++) drive.video('GB111', 100 + i, { name: `gb111-${i}.mov` });
  for (let i = 0; i < 12; i++) drive.video('BZ123', 50 + i, { name: `bz123-${i}.mov` });

  // A small Drive: one run reaches the oldest video, so it is known there are
  // only these two folders. The free places are then shared between them.
  await run(brand, drive);
  assert.equal((await driveScanProgress(brand.id))?.finished, true);
  const queued = await clipsOf(brand.id, 'QUEUED');
  assert.equal(queued.length, DRIVE_PULL_LIMIT);
  const perFolder = (id: string) => queued.filter((clip) => clip.folderId === id).length;
  assert.ok(Math.abs(perFolder('GB111') - perFolder('BZ123')) <= 1, 'the extra places are shared out evenly');
});

test('Videos sitting directly in the main folder are not limited to a few', async () => {
  const brand = await makeBrand('flat');
  const drive = new PretendDrive(10).folder('GB111', 'MAIN'); // 10 files per page
  for (let i = 0; i < 12; i++) drive.video('MAIN', 200 + i, { name: `loose-${i}.mov` });
  for (let i = 0; i < 9; i++) drive.video('GB111', 100 + i, { name: `gb111-${i}.mov` });
  for (let i = 0; i < 40; i++) drive.video('ELSEWHERE', i);

  await run(brand, drive);
  assert.equal((await driveScanProgress(brand.id))?.finished, false);
  const queued = await clipsOf(brand.id, 'QUEUED');
  assert.equal(queued.filter((clip) => clip.folderId === 'MAIN').length, 12, 'all twelve loose videos');
  assert.equal(queued.filter((clip) => clip.folderId === 'GB111').length, PER_FOLDER_LIMIT, 'four from the product folder');
});

test('With plenty of folders to choose from, no folder gives more than its share', async () => {
  const brand = await makeBrand('many');
  const drive = new PretendDrive();
  for (let f = 0; f < 10; f++) {
    drive.folder(`P${f}`, 'MAIN', `BZ${1400 + f}`);
    for (let i = 0; i < 12; i++) drive.video(`P${f}`, f * 20 + i, { name: `p${f}-${i}.mov` });
  }
  await run(brand, drive);
  const queued = await clipsOf(brand.id, 'QUEUED');
  assert.equal(queued.length, DRIVE_PULL_LIMIT);
  const counts = new Map<string, number>();
  for (const clip of queued) counts.set(clip.folderId!, (counts.get(clip.folderId!) ?? 0) + 1);
  assert.ok([...counts.values()].every((count) => count <= PER_FOLDER_LIMIT), 'at most 4 from one folder');
  // Newest folders first: P9 … P5 give four each.
  assert.deepEqual([...counts.keys()].sort(), ['P5', 'P6', 'P7', 'P8', 'P9']);

  // Those 20 go onto the review list; the next run takes the next folders, not more of the same.
  await loadAllQueued(brand.id);
  await run(brand, drive);
  const next = await clipsOf(brand.id, 'QUEUED');
  assert.deepEqual([...new Set(next.map((clip) => clip.folderId))].sort(), ['P0', 'P1', 'P2', 'P3', 'P4']);
  // Only when every folder has given four does a folder give a fifth.
  await loadAllQueued(brand.id);
  await run(brand, drive);
  const round2 = await clipsOf(brand.id, 'QUEUED');
  assert.equal(round2.length, DRIVE_PULL_LIMIT);
  const again = new Map<string, number>();
  for (const clip of round2) again.set(clip.folderId!, (again.get(clip.folderId!) ?? 0) + 1);
  assert.ok([...again.values()].every((count) => count === 2), 'second round: two more from each of the ten folders');
});

test('A rejected clip still counts towards its folder; one the agent set aside does not', () => {
  const held = [
    { id: 'a5', folderId: 'A' },
    { id: 'b1', folderId: 'B' },
  ];
  // Folder A has four that were shown (some rejected) — it waits. Folder B gives.
  assert.deepEqual(chooseFromHeld(held, new Map([['A', 4]]), 1, false), ['b1']);
  // Nothing counted against A (its earlier clips were set aside as off topic): A gives.
  assert.deepEqual(chooseFromHeld(held, new Map(), 1, false), ['a5']);
  // No room, nothing chosen.
  assert.deepEqual(chooseFromHeld(held, new Map(), 0, true), []);
  // The main folder itself is never "full".
  assert.deepEqual(chooseFromHeld(held, new Map([['A', 9]]), 1, false, 'A'), ['a5']);
});

test('A new video added later is picked up ahead of older ones still waiting', async () => {
  const brand = await makeBrand('new');
  const drive = new PretendDrive().folder('OLD', 'MAIN');
  for (let i = 0; i < 30; i++) drive.video('OLD', i, { name: `old-${i}.mov` });
  await run(brand, drive);
  await loadAllQueued(brand.id);

  // A new product folder is made and filmed today.
  drive.folder('NEW', 'MAIN', 'GGB099', new Date().toISOString());
  drive.video('NEW', 400, { name: 'brand-new.mov' });
  await run(brand, drive);
  const queued = await queuedNames(brand.id);
  assert.equal(queued[0], 'brand-new.mov');
  assert.equal((await claimNextDriveClip(brand.id))?.fileName, 'brand-new.mov');
});

test('A big Drive is worked through a few pages at a time and remembered between runs', async () => {
  const brand = await makeBrand('pages');
  const drive = new PretendDrive(10); // 10 files per page
  for (let f = 0; f < 30; f++) {
    drive.folder(`F${f}`, 'MAIN');
    for (let i = 0; i < 4; i++) drive.video(`F${f}`, f * 10 + i);
  }
  // 120 videos = 12 pages. One run reads only as far as it needs to fill 20 places.
  await run(brand, drive);
  const afterFirst = drive.calls.videos;
  assert.ok(afterFirst <= 4, `first run read ${afterFirst} pages`);
  let progress = await driveScanProgress(brand.id);
  assert.equal(progress?.finished, false);
  assert.equal(progress?.folders, 30);
  assert.ok(progress!.found >= 20 && progress!.found <= 40);

  // Later runs carry on from where the last one stopped until the oldest file is reached.
  for (let i = 0; i < 20 && !(await driveScanProgress(brand.id))?.finished; i++) {
    await loadAllQueued(brand.id);
    await run(brand, drive);
  }
  progress = await driveScanProgress(brand.id);
  assert.equal(progress?.finished, true);
  assert.equal(progress?.found, 120);
  assert.equal(new Set((await clipsOf(brand.id)).map((clip) => clip.driveFileId)).size, 120, 'every video recorded exactly once');
});

test('The same video stored twice is offered once; a file too big to fetch is passed over', async () => {
  const brand = await makeBrand('copies');
  const drive = new PretendDrive().folder('A', 'MAIN').folder('B', 'MAIN');
  drive.video('A', 5, { name: 'ring.mov', md5: 'same' });
  drive.video('B', 4, { name: 'ring copy.mov', md5: 'same' });
  drive.video('A', 3, { name: 'huge-raw-shoot.mov', size: MAX_DEEP_VIDEO_BYTES + 1 });
  assert.equal(await run(brand, drive), 1);
  const all = await clipsOf(brand.id);
  assert.equal(all.find((clip) => clip.fileName === 'ring.mov')?.status, 'QUEUED');
  assert.equal(all.find((clip) => clip.fileName === 'ring copy.mov')?.status, 'DUPLICATE');
  assert.equal(all.some((clip) => clip.fileName === 'huge-raw-shoot.mov'), false);
});

test('Clips the brand already had are kept, not offered twice, and count towards their folder', async () => {
  const brand = await makeBrand('legacy');
  const drive = new PretendDrive().folder('A', 'MAIN').folder('B', 'MAIN');
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) seen.push(drive.video('A', 10 + i, { name: `a-shown-${i}.mov` }));
  drive.video('A', 20, { name: 'a-new.mov' });
  drive.video('B', 5, { name: 'b-new.mov' });
  // Pulled before the deep search existed: no folder on record. One was rejected.
  for (const [i, id] of seen.entries()) {
    await prisma.driveSourceClip.create({ data: { brandId: brand.id, driveFileId: id, fileName: `a-shown-${i}.mov`, status: i === 0 ? 'REJECTED' : 'USED' } });
  }
  const added = await syncDeepDriveQueue(brand, drive, { limit: 1 });
  assert.equal(added, 1);
  // Folder A has already given four (one rejected), so B's video goes first even though A's is newer.
  assert.deepEqual(await queuedNames(brand.id), ['b-new.mov']);
  const old = await prisma.driveSourceClip.findMany({ where: { brandId: brand.id, driveFileId: { in: seen } } });
  assert.ok(old.every((clip) => clip.folderId === 'A' && clip.driveCreatedAt !== null));
  assert.equal(old.find((clip) => clip.fileName === 'a-shown-0.mov')?.status, 'REJECTED', 'a reject stays a reject');
  assert.equal(await prisma.driveSourceClip.count({ where: { brandId: brand.id } }), 6);
});

test('Pointing the brand at a different folder starts afresh; clips already shown are kept', async () => {
  const brand = await makeBrand('move');
  const drive = new PretendDrive().folder('A', 'MAIN').folder('Z1', 'SECOND');
  for (let i = 0; i < 30; i++) drive.video('A', i, { name: `main-${i}.mov` });
  drive.video('Z1', 99, { name: 'second-folder.mov' });
  await run(brand, drive);
  await loadAllQueued(brand.id);
  assert.ok((await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'HELD' } })) > 0);

  await prisma.brand.update({ where: { id: brand.id }, data: { driveFolderId: 'SECOND' } });
  await run({ ...brand, driveFolderId: 'SECOND' }, drive);
  assert.deepEqual(await queuedNames(brand.id), ['second-folder.mov']);
  assert.equal(await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'HELD' } }), 0, 'unshown clips from the old folder are forgotten');
  assert.equal(await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'USED' } }), DRIVE_PULL_LIMIT, 'clips already shown stay on record');
  assert.equal((await prisma.driveScanState.findUnique({ where: { brandId: brand.id } }))?.rootFolderId, 'SECOND');
});

test('Two brands on the same Drive each see only their own main folder', async () => {
  const gems = await makeBrand('gems', { driveFolderId: 'GEMS' });
  const silver = await makeBrand('silver', { driveFolderId: 'SILVER' });
  const drive = new PretendDrive().folder('G1', 'GEMS').folder('S1', 'SILVER');
  drive.video('G1', 3, { name: 'sapphire.mov' });
  drive.video('S1', 2, { name: 'silver-ring.mov' });
  await run(gems, drive);
  await run(silver, drive);
  assert.deepEqual(await queuedNames(gems.id), ['sapphire.mov']);
  assert.deepEqual(await queuedNames(silver.id), ['silver-ring.mov']);
});

test('A Drive that does not answer loses nothing: the next run carries on', async () => {
  const brand = await makeBrand('down');
  const drive = new PretendDrive().folder('A', 'MAIN');
  drive.video('A', 1, { name: 'one.mov' });
  drive.failVideos = true;
  assert.equal(await run(brand, drive), 0);
  drive.failVideos = false;
  assert.equal(await run(brand, drive), 1);
  assert.deepEqual(await queuedNames(brand.id), ['one.mov']);
});

test('Files moved into the folders later are found when the sweep starts over', async () => {
  const brand = await makeBrand('rescan');
  const drive = new PretendDrive().folder('A', 'MAIN');
  drive.video('A', 10, { name: 'first.mov' });
  const start = new Date('2026-12-01T00:00:00Z');
  await run(brand, drive, start);
  await loadAllQueued(brand.id);
  assert.equal((await driveScanProgress(brand.id))?.finished, true);

  // An old video (filmed long ago) is moved into a new subfolder.
  drive.folder('ARCHIVE', 'A', 'Old shoots', '2026-12-02T00:00:00.000Z');
  drive.video('ARCHIVE', -500, { name: 'moved-in-old.mov' });
  // Next day: not found yet — it is older than anything new, and the sweep is finished.
  assert.equal(await run(brand, drive, new Date('2026-12-02T12:00:00Z')), 0);
  // A few days on the sweep starts over and finds it.
  assert.equal(await run(brand, drive, new Date('2026-12-05T12:00:00Z')), 1);
  assert.deepEqual(await queuedNames(brand.id), ['moved-in-old.mov']);
});

test('Only Human Studio brands with a real folder use the deep search', async () => {
  const drive = new PretendDrive().folder('A', 'MAIN');
  drive.video('A', 1, { name: 'in-subfolder.mov' });
  setDriveListerForTests(drive);

  const human = await makeBrand('human');
  assert.equal(await syncDriveQueue(human, 'not-a-real-connection'), 1);
  assert.deepEqual(await queuedNames(human.id), ['in-subfolder.mov']);

  // Auto Post publishes without approval, so it never reaches into subfolders;
  // and a brand pointed at the whole of "My Drive" keeps its old behaviour.
  const before = drive.calls.videos + drive.calls.folders;
  const auto = await makeBrand('auto', { contentMode: 'DRIVE_AUTO_POST' });
  const wholeDrive = await makeBrand('root', { driveFolderId: 'root' });
  await syncDriveQueue(auto, 'not-a-real-connection');
  await syncDriveQueue(wholeDrive, 'not-a-real-connection');
  assert.equal(drive.calls.videos + drive.calls.folders, before, 'the deep search was not used');
  assert.equal(await prisma.driveScanState.count({ where: { brandId: { in: [auto.id, wholeDrive.id] } } }), 0);
  setDriveListerForTests(null);
});

// ── Several main folders on one brand (2026-12-16) ─────────────────────────

test('A brand with two main folders gets videos from both, and nothing from elsewhere', async () => {
  const brand = await makeBrand('two-folders', { driveFolderId: 'GEMS', extraDriveFolders: JSON.stringify([{ id: 'EXTRA', name: 'Extra' }]) });
  const drive = new PretendDrive().folder('G1', 'GEMS').folder('E1', 'EXTRA').folder('O1', 'OTHER');
  drive.video('G1', 3, { name: 'gems.mov' });
  drive.video('E1', 2, { name: 'extra.mov' });
  drive.video('EXTRA', 1, { name: 'extra-loose.mov' });
  drive.video('O1', 4, { name: 'other-business.mov' });
  setDriveListerForTests(drive);
  assert.equal(await syncDriveQueue(brand, 'not-a-real-connection'), 3);
  setDriveListerForTests(null);
  assert.deepEqual(await queuedNames(brand.id), ['gems.mov', 'extra.mov', 'extra-loose.mov']);
  assert.equal((await prisma.driveScanState.findUnique({ where: { brandId: brand.id } }))?.rootFolderId, 'GEMS,EXTRA');
  const progress = await driveScanProgress(brand.id);
  assert.equal(progress?.folders, 2, 'the two main folders themselves are not counted as folders inside');
});

test('Adding a folder keeps what was already found and finds the new folder too', async () => {
  const brand = await makeBrand('add-folder');
  const drive = new PretendDrive().folder('A', 'MAIN').folder('N1', 'NEW');
  for (let i = 0; i < 30; i++) drive.video('A', 100 + i, { name: `main-${i}.mov` });
  drive.video('N1', 1, { name: 'new-folder-old-video.mov' });
  await run(brand, drive);
  await loadAllQueued(brand.id);
  const heldBefore = await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'HELD' } });
  assert.ok(heldBefore > 0);

  await run({ ...brand, driveFolderIds: ['MAIN', 'NEW'] } as never, drive);
  const names = await queuedNames(brand.id);
  assert.ok(names.includes('new-folder-old-video.mov'), 'the added folder is searched, even its old videos');
  assert.ok(names.some((n) => n.startsWith('main-')), 'videos already found in the first folder are still offered');
  assert.equal((await prisma.driveScanState.findUnique({ where: { brandId: brand.id } }))?.rootFolderId, 'MAIN,NEW');
});

test('Removing a folder forgets its unshown videos; clips already shown are kept', async () => {
  const brand = await makeBrand('remove-folder');
  const drive = new PretendDrive().folder('A', 'MAIN').folder('B1', 'SECOND');
  for (let i = 0; i < 30; i++) drive.video('B1', 100 + i, { name: `second-${i}.mov` });
  drive.video('A', 1, { name: 'main.mov' });
  await run({ ...brand, driveFolderIds: ['MAIN', 'SECOND'] } as never, drive);
  await loadAllQueued(brand.id);

  await run({ ...brand, driveFolderIds: ['MAIN'] } as never, drive);
  assert.equal(await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'HELD', folderId: 'B1' } }), 0);
  assert.equal(await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'USED' } }), DRIVE_PULL_LIMIT, 'clips already shown stay on record');
  assert.ok((await queuedNames(brand.id)).every((n) => !n.startsWith('second-')), 'nothing new comes from the removed folder');
});

test('Videos sitting directly in any of the main folders are not limited to a few', () => {
  const held = [
    ...Array.from({ length: 6 }, (_, i) => ({ id: `a${i}`, folderId: 'MAIN' })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, folderId: 'EXTRA' })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, folderId: 'PRODUCT' })),
  ];
  const picks = chooseFromHeld(held, new Map(), 20, false, ['MAIN', 'EXTRA']);
  assert.equal(picks.filter((id) => id.startsWith('a')).length, 6);
  assert.equal(picks.filter((id) => id.startsWith('b')).length, 6);
  assert.equal(picks.filter((id) => id.startsWith('p')).length, PER_FOLDER_LIMIT);
});

test('Photos are found next to videos, newest first; iPhone HEIC is left out', async () => {
  const brand = await makeBrand('photos');
  const drive = new PretendDrive().folder('P', 'MAIN', 'BZ900').folder('Q', 'MAIN', 'BZ901');
  for (let day = 1; day <= 3; day++) drive.video('P', day, { name: `take-${day}.mov` });
  for (let day = 4; day <= 6; day++) drive.photo('P', day, { name: `shot-${day}.jpg` });
  drive.photo('Q', 7, { name: 'flat-lay.png', mimeType: 'image/png' });
  drive.photo('Q', 8, { name: 'iphone.heic', mimeType: 'image/heic' });
  await run(brand, drive);
  const queued = await clipsOf(brand.id, 'QUEUED');
  // Newest first, photos and videos mixed. (The search has finished and
  // nothing else is waiting, so BZ900 may give more than its share.)
  assert.deepEqual(
    queued.map((clip) => clip.fileName),
    ['flat-lay.png', 'shot-6.jpg', 'shot-5.jpg', 'shot-4.jpg', 'take-3.mov', 'take-2.mov', 'take-1.mov'],
  );
  assert.deepEqual(
    queued.map((clip) => clip.isPhoto),
    [true, true, true, true, false, false, false],
  );
  assert.equal((await clipsOf(brand.id)).some((clip) => clip.fileName === 'iphone.heic'), false);
  const progress = await driveScanProgress(brand.id);
  assert.equal(progress?.found, 7);
  assert.equal(progress?.photos, 4);
  // The claimed clip says it is a photo, so loading can note it.
  assert.equal((await claimNextDriveClip(brand.id))?.isPhoto, true);
});

test('A search made before photos were offered starts again once and finds the photos it passed', async () => {
  const brand = await makeBrand('photos-late');
  const drive = new PretendDrive().folder('P', 'MAIN', 'BZ902');
  drive.video('P', 5, { name: 'take.mov' });
  drive.photo('P', 1, { name: 'old-shot.jpg' });
  await run(brand, drive);
  await loadAllQueued(brand.id);
  // As the record was before this change: finished, and photos never looked for.
  await prisma.driveSourceClip.deleteMany({ where: { brandId: brand.id, isPhoto: true } });
  await prisma.driveScanState.update({ where: { brandId: brand.id }, data: { photosIncluded: false, backlogDoneAt: new Date() } });
  await run(brand, drive);
  assert.deepEqual(await queuedNames(brand.id), ['old-shot.jpg']);
  assert.equal((await prisma.driveScanState.findUniqueOrThrow({ where: { brandId: brand.id } })).photosIncluded, true);
  // Only once: the video already shown is not offered again.
  assert.equal((await clipsOf(brand.id)).filter((clip) => clip.fileName === 'take.mov').length, 1);
});

test('Photos and videos share one per-folder limit while other folders are still waiting', () => {
  // chooseFromHeld does not look at file type: a photo uses up a folder's turn like a video.
  const held = [
    { id: 'photo-a', folderId: 'P' },
    { id: 'photo-b', folderId: 'P' },
    { id: 'video-c', folderId: 'P' },
    { id: 'video-d', folderId: 'P' },
    { id: 'video-e', folderId: 'P' },
    { id: 'other', folderId: 'Q' },
  ];
  assert.deepEqual(chooseFromHeld(held, new Map(), 10, false), ['photo-a', 'photo-b', 'video-c', 'video-d', 'other'].slice(0, PER_FOLDER_LIMIT).concat('other'));
});

// ---- Priority folders (drive-priority.ts) ----

const withPriority = (label: string) => makeBrand(label, { priorityDriveFolders: JSON.stringify([{ id: 'PRIO_FOLDER_1', name: 'Post first' }]) });
/** What the hourly check does, with the pretend Drive. */
const sync = async (brand: { id: string; slug: string; driveFolderId: string }, drive: DriveLister) => {
  setDriveListerForTests(drive);
  return syncDriveQueue(brand, 'not-a-real-account');
};
const statusOf = async (brandId: string, driveFileId: string) =>
  prisma.driveSourceClip.findUnique({ where: { brandId_driveFileId: { brandId, driveFileId } }, select: { status: true, isPriority: true } });

test('Priority videos are handed out before every general one, even when the line was already full', async () => {
  const brand = await withPriority('prio-first');
  const drive = new PretendDrive().folder('PRIO_FOLDER_1', 'ELSEWHERE').folder('PSUB', 'PRIO_FOLDER_1');
  for (let i = 0; i < 40; i++) drive.video('MAIN', 200 + i, { name: `general-${i}.mov` });
  await sync(brand, drive);
  assert.equal((await clipsOf(brand.id, 'QUEUED')).length, DRIVE_PULL_LIMIT);
  // Older than every general video, one of them in a folder inside.
  const a = drive.video('PRIO_FOLDER_1', 1);
  const b = drive.video('PSUB', 2);
  await sync(brand, drive);
  const first = [await claimNextDriveClip(brand.id), await claimNextDriveClip(brand.id)];
  assert.deepEqual(first.map((clip) => clip?.driveFileId).sort(), [a, b].sort());
  assert.ok(first.every((clip) => clip?.isPriority));
  assert.equal((await claimNextDriveClip(brand.id))?.isPriority, false, 'then the general ones');
});

test('A video moved into the priority folder goes first; one already shown, posted or rejected is not offered again', async () => {
  const brand = await withPriority('prio-moved');
  const drive = new PretendDrive().folder('PRIO_FOLDER_1', 'MAIN').folder('A', 'MAIN');
  const ids = Object.fromEntries(['QUEUED', 'SHUFFLED', 'OFF_TOPIC', 'USED', 'REJECTED'].map((status, i) => [status, drive.video('A', i)]));
  await sync(brand, drive);
  for (const [status, driveFileId] of Object.entries(ids)) await prisma.driveSourceClip.updateMany({ where: { brandId: brand.id, driveFileId }, data: { status } });
  for (const video of drive.videos) video.parents = ['PRIO_FOLDER_1'];
  await sync(brand, drive);
  for (const status of ['QUEUED', 'SHUFFLED', 'OFF_TOPIC']) assert.deepEqual(await statusOf(brand.id, ids[status]!), { status: 'QUEUED', isPriority: true }, status);
  for (const status of ['USED', 'REJECTED']) assert.equal((await statusOf(brand.id, ids[status]!))?.status, status);
});

test('A copy in the priority folder takes over from the general one, but never revives a rejected video', async () => {
  const brand = await withPriority('prio-copy');
  const drive = new PretendDrive().folder('PRIO_FOLDER_1', 'ELSEWHERE');
  const general = drive.video('MAIN', 5, { md5: 'same' });
  const rejected = drive.video('MAIN', 6, { md5: 'no' });
  await sync(brand, drive);
  await prisma.driveSourceClip.updateMany({ where: { brandId: brand.id, driveFileId: rejected }, data: { status: 'REJECTED' } });
  const copy = drive.video('PRIO_FOLDER_1', 7, { md5: 'same' });
  const again = drive.video('PRIO_FOLDER_1', 8, { md5: 'no' });
  await sync(brand, drive);
  assert.deepEqual(await statusOf(brand.id, copy), { status: 'QUEUED', isPriority: true });
  assert.equal((await statusOf(brand.id, general))?.status, 'DUPLICATE');
  assert.equal((await statusOf(brand.id, again))?.status, 'DUPLICATE');
});

test('Taken out of the priority folder, a video goes back to being a general one; a failed listing changes nothing', async () => {
  const brand = await withPriority('prio-out');
  const drive = new PretendDrive().folder('PRIO_FOLDER_1', 'ELSEWHERE');
  const id = drive.video('PRIO_FOLDER_1', 5);
  await sync(brand, drive);
  drive.failVideos = true;
  await sync(brand, drive);
  assert.deepEqual(await statusOf(brand.id, id), { status: 'QUEUED', isPriority: true });
  drive.failVideos = false;
  drive.videos[0]!.parents = ['MAIN'];
  await sync(brand, drive);
  assert.deepEqual(await statusOf(brand.id, id), { status: 'QUEUED', isPriority: false });
  // The folder is taken off the brand: nothing from it stays in line.
  drive.videos[0]!.parents = ['PRIO_FOLDER_1'];
  await sync(brand, drive);
  await prisma.brand.update({ where: { id: brand.id }, data: { priorityDriveFolders: '[]' } });
  await sync(brand, drive);
  assert.equal(await statusOf(brand.id, id), null);
});

test("Two brands sharing a main folder: one brand's priority videos are not offered to the other", async () => {
  const a = await makeBrand('share-a', { priorityDriveFolders: JSON.stringify([{ id: 'PRIO_SHARE_A', name: 'A first' }]) });
  const accountId = (await prisma.brand.findUniqueOrThrow({ where: { id: a.id } })).accountId;
  const b = await makeBrand('share-b', { accountId, priorityDriveFolders: JSON.stringify([{ id: 'PRIO_SHARE_B', name: 'B first' }]) });
  const drive = new PretendDrive().folder('PRIO_SHARE_A', 'MAIN').folder('INSIDE_A', 'PRIO_SHARE_A').folder('PRIO_SHARE_B', 'MAIN');
  const forA = [drive.video('PRIO_SHARE_A', 9), drive.video('INSIDE_A', 8)];
  const forB = drive.video('PRIO_SHARE_B', 7);
  const both = drive.video('MAIN', 1);
  await sync(a, drive);
  await sync(b, drive);
  const files = async (id: string) => (await clipsOf(id, 'QUEUED')).map((clip) => clip.driveFileId).sort();
  assert.deepEqual(await files(a.id), [...forA, both].sort());
  assert.deepEqual(await files(b.id), [forB, both].sort());
});
