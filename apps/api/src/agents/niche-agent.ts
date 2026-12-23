import { readFile } from 'node:fs/promises';
import { prisma } from '../prisma/client.js';
import { socialConnectionService } from '../bootstrap.js';
import {
  DRIVE_PULL_LIMIT,
  claimClipForScreening,
  downloadDriveClip,
  driveFileForItem,
  recordNicheRuling,
  releaseScreeningClaim,
  syncDriveQueue,
} from '../render/drive-source.js';
import { topUpDriveLibrary } from '../pipeline/drive-top-up.js';
import { logActivity } from '../activity/activity-log.service.js';
import { judgeClip, loadNicheContext, type NicheContext } from './niche-judge.js';
import { noteAgentRun } from './agent-run.js';
import { ensureRulingsMatchNiche } from './niche-reset.js';
import { refreshClipTaste } from './clip-taste.js';

/**
 * The niche agent — Human Studio only. Every 15 minutes, for every brand
 * that pulls its clips from a Drive folder, it:
 *
 *  1. looks at the clips already waiting for approval that nobody has
 *     checked against the niche yet, and FLAGS the ones that do not belong
 *     (it never rejects anything itself — taking a clip off the review
 *     list is the owner's decision, one button on the page);
 *  2. lists the folder for new files and looks at each queued clip before
 *     it is loaded: a match stays in line, first to be loaded; anything
 *     else is set aside on the "Not on topic" list. Each clip set aside
 *     frees a place in the queue, so the next pass reaches further into
 *     the folder — that is how it keeps digging until it finds matches;
 *  3. loads a couple of matching clips into the review list if it has room.
 *
 * Nothing here ever changes, moves or deletes a file in Drive.
 */

/** Most clips one brand's pass will look at. */
const LOOKS_PER_PASS = 8;
/** Most clips looked at per brand in any 24 hours. */
const LOOKS_PER_DAY = 120;
/**
 * After this many clips in a row with no match the agent says so on the
 * page. It does not slow down: several brands often share one Drive
 * folder, where long runs of another brand's clips are normal, and the
 * matching ones can only be found by looking.
 */
const NO_MATCH_STREAK = 30;
/** Matching clips loaded into the review list per pass (the hourly Drive check loads the rest). */
const LOADS_PER_PASS = 2;
/** One brand's share of a pass. */
const BRAND_SLICE_MS = 100_000;
const BRANDS_AT_ONCE = 3;

export interface NichePass {
  brand: string;
  ok: boolean;
  /** Waiting clips checked this pass, and how many of them were flagged. */
  audited: number;
  flagged: number;
  /** Queued clips looked at this pass. */
  screened: number;
  matched: number;
  setAside: number;
  /** New files found in the folder. */
  queued: number;
  /** Extra copies of videos the brand already has, skipped this pass. */
  copies: number;
  /** Matching clips loaded for review. */
  loaded: number;
  slow: boolean;
  summary: string;
  error?: string;
}

type ScoutBrand = Awaited<ReturnType<typeof prisma.brand.findMany>>[number];

async function fetchAsset(path: string): Promise<Buffer | null> {
  try {
    if (!/^https?:\/\//.test(path)) return await readFile(path);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const res = await fetch(path, { signal: controller.signal });
      return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/** How much looking this brand is allowed right now. */
async function allowance(brandId: string, now: Date): Promise<{ looks: number; slow: boolean }> {
  const [lookedToday, lastLooks] = await Promise.all([
    prisma.driveSourceClip.count({ where: { brandId, nicheCheckedAt: { gte: new Date(now.getTime() - 86_400_000) } } }),
    prisma.driveSourceClip.findMany({
      where: { brandId, nicheCheckedAt: { not: null }, forceInclude: false },
      orderBy: { nicheCheckedAt: 'desc' },
      take: NO_MATCH_STREAK,
      select: { nicheVerdict: true },
    }),
  ]);
  const slow = lastLooks.length >= NO_MATCH_STREAK && lastLooks.every((clip) => clip.nicheVerdict !== 'MATCH');
  return { looks: Math.max(0, Math.min(LOOKS_PER_PASS, LOOKS_PER_DAY - lookedToday)), slow };
}

/**
 * Clips already on the review list that were loaded before the agent was
 * on duty. Flag only — see the note at the top of this file.
 */
async function auditWaiting(
  brand: ScoutBrand,
  context: NicheContext,
  looks: number,
  deadline: number,
): Promise<{ audited: number; flagged: number; unreachable: boolean }> {
  let audited = 0;
  let flagged = 0;
  if (looks <= 0) return { audited, flagged, unreachable: false };
  const waiting = await prisma.contentItem.findMany({
    where: { brandId: brand.id, status: 'PENDING_APPROVAL', nicheCheckedAt: null },
    orderBy: { createdAt: 'asc' },
    take: looks + 4,
    select: { id: true, rawAssetPath: true },
  });
  for (const item of waiting) {
    if (audited >= looks || Date.now() > deadline) break;
    const source = await driveFileForItem(brand.id, item.rawAssetPath);
    if (!source || source.forceInclude) {
      // Not a Drive clip, or one the owner asked for by hand — not the agent's to judge.
      await prisma.contentItem.update({ where: { id: item.id }, data: { nicheVerdict: source ? 'OWNER' : null, nicheCheckedAt: new Date() } });
      continue;
    }
    const bytes = item.rawAssetPath ? await fetchAsset(item.rawAssetPath) : null;
    if (!bytes) {
      await prisma.contentItem.update({
        where: { id: item.id },
        data: { nicheVerdict: 'UNSURE', nicheNote: 'The niche agent could not open this clip to check it.', nicheCheckedAt: new Date() },
      });
      continue;
    }
    const ruling = await judgeClip(context, source.fileName, bytes);
    if (ruling.failed) return { audited, flagged, unreachable: true };
    audited += 1;
    await prisma.contentItem.update({
      where: { id: item.id },
      data: { nicheVerdict: ruling.verdict, nicheNote: ruling.reason.slice(0, 240) || null, nicheCheckedAt: new Date() },
    });
    // Kept on the file's own row too (what the agent saw, who judged) — its
    // place in the app does not change: it stays on the review list.
    await prisma.driveSourceClip.updateMany({
      where: { brandId: brand.id, driveFileId: source.driveFileId },
      data: { nicheVerdict: ruling.verdict, nicheSees: ruling.sees.slice(0, 200) || null, nicheCheckedAt: new Date(), nicheModel: ruling.model || null },
    });
    if (ruling.verdict !== 'MATCH') {
      flagged += 1;
      await logActivity(
        item.id,
        'Niche Agent',
        ruling.verdict === 'NO_MATCH' ? 'Flagged — does not match the niche' : 'Flagged — not sure it matches the niche',
        [ruling.sees, ruling.reason].filter(Boolean).join(' — ') || `Does not look like ${context.niche} content.`,
      );
    } else {
      await logActivity(item.id, 'Niche Agent', 'Checked it matches the niche', ruling.reason || `Fits ${context.niche}.`);
    }
  }
  return { audited, flagged, unreachable: false };
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export async function scoutBrand(brand: ScoutBrand, deadline: number, now = new Date()): Promise<NichePass> {
  const pass: NichePass = { brand: brand.slug, ok: true, audited: 0, flagged: 0, screened: 0, matched: 0, setAside: 0, queued: 0, copies: 0, loaded: 0, slow: false, summary: '' };
  const finish = async (summary: string) => {
    pass.summary = summary;
    await noteAgentRun(brand.id, 'NICHE', summary, now);
    return pass;
  };
  try {
    // Rulings made for a niche the brand no longer has are wiped first.
    await ensureRulingsMatchNiche(brand.id);
    // Before looking at anything: take in what the owner has approved and
    // rejected since the last round (a no-op unless there is enough new).
    await refreshClipTaste(brand.id);
    const context = await loadNicheContext(brand.id);
    if (!context) return await finish('Brand not found.');

    const { looks, slow } = await allowance(brand.id, now);
    pass.slow = slow;
    let looksLeft = looks;

    // 1. Clips already waiting for approval that have never been checked.
    // Needs nothing from Drive — the footage is already stored with the clip.
    const audit = await auditWaiting(brand, context, looksLeft, deadline);
    pass.audited = audit.audited;
    pass.flagged = audit.flagged;
    looksLeft -= audit.audited;
    let unreachable = audit.unreachable;
    const auditNote =
      pass.audited === 0
        ? ''
        : pass.flagged > 0
          ? `Checked ${plural(pass.audited, 'waiting clip')}: ${pass.flagged} flagged as not matching ${context.niche}. `
          : `Checked ${plural(pass.audited, 'waiting clip')}: all match ${context.niche}. `;

    if (!brand.driveFolderId) return await finish(`${auditNote}No Drive folder is set for this brand yet.`);
    const connected = socialConnectionService.isConfigured
      ? await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE')
      : null;
    if (!connected) return await finish(`${auditNote}Google Drive is not connected for this brand, so there is no folder to look through.`);

    // 2. New files in the folder, and every queued clip not looked at yet.
    const driveAccount = connected.composioConnectedAccountId;
    const folder = { id: brand.id, slug: brand.slug, driveFolderId: brand.driveFolderId };
    const copiesBefore = await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'DUPLICATE' } });
    pass.queued += await syncDriveQueue(folder, driveAccount);
    // Matches already in line go onto the review list before any more
    // looking. (Seen live: a round that used all its time looking at eight
    // clips found eight matches and loaded none of them, leaving the owner
    // with an empty list until the hourly Drive check.)
    const loadMatches = async () => {
      if (unreachable || pass.loaded >= LOADS_PER_PASS) return;
      const [onList, inLine] = await Promise.all([
        prisma.contentItem.count({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' } }),
        prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'QUEUED', OR: [{ nicheVerdict: 'MATCH' }, { forceInclude: true }, { isPriority: true }] } }),
      ]);
      const timeLeft = deadline - Date.now();
      if (inLine === 0 || onList >= DRIVE_PULL_LIMIT || timeLeft < 50_000) return;
      const result = await topUpDriveLibrary(brand, { maxClips: LOADS_PER_PASS - pass.loaded, budgetMs: Math.min(60_000, timeLeft - 40_000) });
      pass.loaded += result.loaded;
    };
    await loadMatches();

    let downloadsFailed = 0;
    while (!unreachable && looksLeft > 0 && Date.now() < deadline && downloadsFailed < 2) {
      const clip = await claimClipForScreening(brand.id);
      if (!clip) {
        // Everything queued has been looked at. Clips set aside this pass
        // freed places — reach further into the folder for more.
        if (pass.setAside === 0) break;
        const added = await syncDriveQueue(folder, driveAccount);
        pass.queued += added;
        if (added === 0) break;
        continue;
      }
      const bytes = await downloadDriveClip(brand.slug, clip.driveFileId, driveAccount);
      if (!bytes) {
        // Left claimed: it goes to the back of the line and is tried again on a later pass.
        downloadsFailed += 1;
        continue;
      }
      const ruling = await judgeClip(context, clip.fileName, bytes);
      if (ruling.failed) {
        await releaseScreeningClaim(clip.id);
        unreachable = true;
        break;
      }
      await recordNicheRuling(brand.id, clip.driveFileId, ruling);
      looksLeft -= 1;
      pass.screened += 1;
      if (ruling.verdict === 'MATCH') pass.matched += 1;
      else pass.setAside += 1;
    }

    pass.copies = (await prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'DUPLICATE' } })) - copiesBefore;

    // The niche can be edited while a round is running. Everything ruled in
    // this round was then ruled for the old one: drop it all and start again
    // next round rather than load a single clip on it.
    const current = await prisma.brand.findUnique({ where: { id: brand.id }, select: { niche: true } });
    if (current && current.niche !== context.niche) {
      await prisma.brand.update({ where: { id: brand.id }, data: { nicheScreenedFor: null } });
      await ensureRulingsMatchNiche(brand.id);
      return await finish(`The niche was changed to "${current.niche}" while this round was running, so its rulings were dropped. Starting again with the new niche next round.`);
    }

    // 3. Nothing was loaded before the search (no match was in line yet) —
    // load what this round found, if there is still time.
    await loadMatches();
    const [waiting, ready] = await Promise.all([
      prisma.contentItem.count({ where: { brandId: brand.id, status: 'PENDING_APPROVAL' } }),
      prisma.driveSourceClip.count({ where: { brandId: brand.id, status: 'QUEUED', OR: [{ nicheVerdict: 'MATCH' }, { forceInclude: true }, { isPriority: true }] } }),
    ]);

    const parts: string[] = [];
    if (auditNote) parts.push(auditNote.trim());
    if (pass.queued > 0) parts.push(`Found ${plural(pass.queued, 'new file')} in the folder.`);
    if (pass.copies > 0) parts.push(`Skipped ${plural(pass.copies, 'extra copy', 'extra copies')} of videos this brand already has.`);
    if (pass.screened > 0) parts.push(`Looked at ${plural(pass.screened, 'clip')}: ${pass.matched} matched, ${pass.setAside} set aside.`);
    if (pass.loaded > 0) parts.push(`Loaded ${plural(pass.loaded, 'matching clip')} for your review.`);
    if (ready > 0 && (pass.loaded > 0 || pass.matched > 0)) {
      parts.push(
        waiting >= DRIVE_PULL_LIMIT
          ? `${plural(ready, 'more match', 'more matches')} in line, waiting for room on your review list (${waiting} of ${DRIVE_PULL_LIMIT}).`
          : `${plural(ready, 'more match', 'more matches')} in line — loading a couple each round.`,
      );
    }
    if (unreachable) parts.push('Could not get a ruling this round (the AI model or the video tool did not answer), so the rest waits for the next round — nothing was loaded unchecked.');
    if (looks === 0) parts.push('Reached today\'s limit of clips to look at — carrying on tomorrow.');
    if (slow) parts.push(`None of the last ${NO_MATCH_STREAK} clips from this folder were about ${context.niche}. If the folder is shared with other brands that is expected, and the search carries on; if not, check the folder picked in Setup.`);
    if (parts.length === 0 || (parts.length === 1 && slow)) {
      parts.unshift(
        ready > 0
          ? `Nothing new in the folder. ${plural(ready, 'matching clip')} in line${waiting >= DRIVE_PULL_LIMIT ? ` — waiting for room on your review list (${waiting} of ${DRIVE_PULL_LIMIT})` : ''}.`
          : 'Nothing new in the folder.',
      );
    }
    return await finish(parts.join(' '));
  } catch (err) {
    console.error('[niche-agent] scoutBrand threw', brand.slug, err);
    pass.ok = false;
    pass.error = err instanceof Error ? err.message : String(err);
    return pass;
  }
}

/** One round over every Human Studio brand with a Drive folder — the brand checked longest ago goes first. */
export async function runNichePass(budgetMs: number): Promise<NichePass[]> {
  const started = Date.now();
  const deadline = started + budgetMs;
  const brands = await prisma.brand.findMany({ where: { contentMode: 'DRIVE_LIBRARY', driveFolderId: { not: null } } });
  const lastRuns = await prisma.agentRun.groupBy({ by: ['brandId'], where: { agent: 'NICHE' }, _max: { ranAt: true } });
  const lastRan = new Map(lastRuns.map((run) => [run.brandId, run._max.ranAt?.getTime() ?? 0]));
  brands.sort((a, b) => (lastRan.get(a.id) ?? 0) - (lastRan.get(b.id) ?? 0));

  const results: NichePass[] = [];
  for (let i = 0; i < brands.length; i += BRANDS_AT_ONCE) {
    // A brand is only started with enough time to finish a clip it begins.
    if (deadline - Date.now() < 40_000) break;
    const sliceEnd = Math.min(deadline, Date.now() + BRAND_SLICE_MS);
    results.push(...(await Promise.all(brands.slice(i, i + BRANDS_AT_ONCE).map((brand) => scoutBrand(brand, sliceEnd)))));
  }
  return results;
}
