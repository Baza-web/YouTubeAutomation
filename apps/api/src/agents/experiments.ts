import { prisma } from '../prisma/client.js';
import { noteAgentRun } from './agent-run.js';
import { isSameWording } from './owner-voice.js';

/**
 * Automatic experiments, Human Studio.
 *
 * One brand tests one thing at a time. While a test runs, new captions are
 * written in one of two ways, evenly shared. Every caption still waits for
 * the owner; one whose wording was changed is left out of the count. Once
 * enough of each kind have been posted and measured, the numbers decide: the
 * winner is handed to the writers, or the test ends as "no real difference".
 *
 * Reads only what the measuring agents stored. Posts and changes nothing.
 */

export type Arm = 'A' | 'B';
interface Test {
  kind: string;
  question: string;
  arms: Record<Arm, { name: string; tell: string }>;
  /** Whether a finished caption really was written that way. */
  fits: (caption: string, arm: Arm) => boolean;
  /** Clashes with how an owner lays out their captions: not run once their style has been learned. */
  layout: boolean;
}

/** The caption without its hashtags and product code. */
const body = (caption: string) =>
  caption
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !/^\[[A-Z-]+\d+\]$/.test(line));

export const TESTS: Test[] = [
  {
    kind: 'CLOSING',
    question: 'How should a caption end?',
    arms: {
      A: { name: 'a question to the viewer', tell: 'End the caption with one short question to the viewer that is easy to answer. Do not ask them to save or share.' },
      B: { name: 'a reason to save or share', tell: 'End the caption by giving the viewer a reason to save it or send it to someone. Do not ask a question anywhere in the caption.' },
    },
    fits: (caption, arm) => {
      const all = body(caption).join('\n');
      const asks = all.includes('?');
      return arm === 'A' ? asks : !asks && /\b(save|share|send|tag)\b/i.test(all);
    },
    layout: false,
  },
  {
    kind: 'OPENING',
    question: 'How should a caption start?',
    arms: {
      A: { name: 'a question', tell: 'Write the first line of the caption as a short question a curious buyer would ask.' },
      B: { name: 'the name of the piece', tell: 'Start the first line of the caption by plainly naming what is shown, in the words people search for. The first line is not a question.' },
    },
    fits: (caption, arm) => (body(caption)[0] ?? '').includes('?') === (arm === 'A'),
    layout: true,
  },
  {
    kind: 'LENGTH',
    question: 'How long should a caption be?',
    arms: {
      A: { name: 'a very short caption', tell: 'Keep the whole caption, without hashtags, under 140 characters.' },
      B: { name: 'a more detailed one', tell: 'Write four to six short lines about what can be seen, at least 280 characters without hashtags. Add no fact you were not given.' },
    },
    fits: (caption, arm) => {
      const length = body(caption).join(' ').length;
      return arm === 'A' ? length <= 170 : length >= 240;
    },
    layout: true,
  },
];

const testOf = (kind: string) => TESTS.find((test) => test.kind === kind);

/** Videos of each kind before the first look, and before the last one. Two looks only, so luck is not mistaken for a win. */
export const FIRST_LOOK = 10;
export const LAST_LOOK = 16;
const FIRST_P = 0.05;
const LAST_P = 0.1;
const MAX_DAYS = 75;
/** A question is asked again after this long. */
const REPEAT_DAYS = 120;
/** Below this the numbers are mostly luck: at least this many measured posts, and this many views on a typical one. */
const MIN_MEASURED = 4;
const MIN_TYPICAL_VIEWS = 20;
const DAY = 86_400_000;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Whether this brand's posts are seen enough for a test to mean anything. */
async function enoughViews(brandId: string, now: Date): Promise<boolean> {
  const rows = await prisma.postMeasurement.findMany({ where: { brandId, publishedAt: { gte: new Date(now.getTime() - 45 * DAY) } }, select: { views: true } });
  return rows.length >= MIN_MEASURED && median(rows.map((row) => row.views)) >= MIN_TYPICAL_VIEWS;
}

/** The running test, or a new one when the brand is ready for it. */
async function currentTest(brandId: string, now: Date) {
  const running = await prisma.contentExperiment.findUnique({ where: { openFor: brandId } });
  if (running) return running;
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { contentMode: true, audience: true, experimentsOff: true, ownerVoice: true } });
  if (!brand || brand.experimentsOff || brand.contentMode !== 'DRIVE_LIBRARY' || brand.audience === 'MADE_FOR_KIDS') return null;
  if (!(await enoughViews(brandId, now))) return null;
  const past = await prisma.contentExperiment.findMany({ where: { brandId, endedAt: { gte: new Date(now.getTime() - REPEAT_DAYS * DAY) } }, select: { kind: true } });
  const next = TESTS.find((test) => !(test.layout && brand.ownerVoice) && !past.some((row) => row.kind === test.kind));
  if (!next) return null;
  // openFor is unique: when two clips arrive together, one of them starts the test and the other joins it.
  return prisma.contentExperiment
    .create({ data: { brandId, openFor: brandId, kind: next.kind, startedAt: now } })
    .catch(() => prisma.contentExperiment.findUnique({ where: { openFor: brandId } }));
}

export interface Trial {
  experimentId: string;
  kind: string;
  arm: Arm;
  /** The one line the writer gets. */
  tell: string;
}

/** Which way the next caption is written. Null when nothing is being tested. Never throws. */
export async function nextTrial(brandId: string, now = new Date()): Promise<Trial | null> {
  try {
    const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { experimentsOff: true } });
    if (!brand || brand.experimentsOff) return null;
    const running = await currentTest(brandId, now);
    const test = running && testOf(running.kind);
    if (!running || !test) return null;
    const videos = await prisma.experimentVideo.findMany({ where: { experimentId: running.id }, select: { arm: true, contentItemId: true } });
    const rejected = new Set(
      (await prisma.contentItem.findMany({ where: { id: { in: videos.map((row) => row.contentItemId) }, status: 'REJECTED' }, select: { id: true } })).map((row) => row.id),
    );
    const kept = videos.filter((row) => !rejected.has(row.contentItemId));
    const a = kept.filter((row) => row.arm === 'A').length;
    const b = kept.length - a;
    const arm: Arm = a === b ? (Math.random() < 0.5 ? 'A' : 'B') : a < b ? 'A' : 'B';
    return { experimentId: running.id, kind: running.kind, arm, tell: test.arms[arm].tell };
  } catch (err) {
    console.error('[experiments] nextTrial', brandId, err);
    return null;
  }
}

/** Notes a finished caption as part of the test, when it really was written that way. Never throws. */
export async function joinTrial(trial: Trial | null, video: { brandId: string; contentItemId: string; caption: string }): Promise<boolean> {
  try {
    if (!trial || !testOf(trial.kind)?.fits(video.caption, trial.arm)) return false;
    await prisma.experimentVideo.create({ data: { experimentId: trial.experimentId, arm: trial.arm, ...video } });
    return true;
  } catch (err) {
    console.error('[experiments] joinTrial', video.contentItemId, err);
    return false;
  }
}

/**
 * How often shuffling the labels gives a gap at least this big. The shuffles
 * are the same every time, so the same numbers always give the same answer.
 */
export function chanceOfGap(a: number[], b: number[], rounds = 4000): number {
  const all = [...a, ...b];
  const gap = Math.abs(mean(a) - mean(b));
  let seed = 12345;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let hits = 0;
  for (let round = 0; round < rounds; round += 1) {
    for (let i = all.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [all[i], all[j]] = [all[j]!, all[i]!];
    }
    if (Math.abs(mean(all.slice(0, a.length)) - mean(all.slice(a.length))) >= gap - 1e-12) hits += 1;
  }
  return (hits + 1) / (rounds + 1);
}

/** One number per measured video: how it did against a typical video of this test on the same platform. */
async function scores(experimentId: string): Promise<Record<Arm, number[]>> {
  const videos = await prisma.experimentVideo.findMany({ where: { experimentId } });
  const ids = videos.map((video) => video.contentItemId);
  const items = await prisma.contentItem.findMany({
    where: { OR: [{ id: { in: ids } }, { copyOfId: { in: ids } }] },
    select: { id: true, copyOfId: true, caption: true, publishLogs: { select: { externalId: true, platform: true, placement: true } } },
  });
  const posts = items.flatMap((item) => {
    const video = videos.find((row) => row.contentItemId === (item.copyOfId ?? item.id));
    // Someone changed the wording: it no longer tests anything.
    if (!video || !isSameWording(item.caption, video.caption)) return [];
    return item.publishLogs.filter((log) => log.placement !== 'STORY').map((log) => ({ video: video.contentItemId, arm: video.arm as Arm, platform: log.platform, externalId: log.externalId }));
  });
  const measured = await prisma.postMeasurement.findMany({ where: { externalId: { in: posts.map((post) => post.externalId) } }, select: { platform: true, externalId: true, views: true, reach: true } });
  const seen = posts.flatMap((post) => {
    const row = measured.find((entry) => entry.externalId === post.externalId && entry.platform === post.platform);
    return row ? [{ ...post, value: row.reach ?? row.views }] : [];
  });
  const typical = new Map([...new Set(seen.map((post) => post.platform))].map((platform) => [platform, median(seen.filter((post) => post.platform === platform).map((post) => post.value))]));
  const out: Record<Arm, number[]> = { A: [], B: [] };
  for (const id of new Set(seen.map((post) => post.video))) {
    const mine = seen.filter((post) => post.video === id);
    // Logarithms, so one lucky video does not decide the test by itself.
    out[mine[0]!.arm].push(mean(mine.map((post) => Math.log((post.value + 1) / (typical.get(post.platform)! + 1)))));
  }
  return out;
}

export interface Verdict {
  result: Arm | 'NONE';
  /** How much more the winner was seen, in percent. */
  lift: number;
}

export function decide(a: number[], b: number[], alreadyLooked: boolean): Verdict | 'wait' {
  const least = Math.min(a.length, b.length);
  const last = least >= LAST_LOOK;
  if (!last && (alreadyLooked || least < FIRST_LOOK)) return 'wait';
  if (chanceOfGap(a, b) < (last ? LAST_P : FIRST_P)) {
    const gap = mean(a) - mean(b);
    return { result: gap > 0 ? 'A' : 'B', lift: Math.round((Math.exp(Math.abs(gap)) - 1) * 100) };
  }
  return last ? { result: 'NONE', lift: 0 } : 'wait';
}

/** Looks at every running test and ends the ones that have their answer. */
export async function runExperimentPass(now = new Date()): Promise<Array<{ brandId: string; kind: string; a: number; b: number; result: string }>> {
  const out: Array<{ brandId: string; kind: string; a: number; b: number; result: string }> = [];
  for (const running of await prisma.contentExperiment.findMany({ where: { openFor: { not: null } } })) {
    try {
      const { A, B } = await scores(running.id);
      let verdict = decide(A, B, running.lookedAt !== null);
      const tooLong = now.getTime() - running.startedAt.getTime() > MAX_DAYS * DAY;
      if (verdict === 'wait' && tooLong) verdict = { result: 'NONE', lift: 0 };
      const looked = Math.min(A.length, B.length) >= FIRST_LOOK;
      await prisma.contentExperiment.update({
        where: { id: running.id },
        data: {
          countA: A.length,
          countB: B.length,
          ...(looked && !running.lookedAt ? { lookedAt: now } : {}),
          ...(verdict === 'wait' ? {} : { openFor: null, endedAt: now, result: verdict.result, lift: verdict.lift }),
        },
      });
      const test = testOf(running.kind);
      if (verdict !== 'wait' && test) {
        await noteAgentRun(running.brandId, 'MANAGER', `Test finished. ${sentence({ ...running, countA: A.length, countB: B.length, result: verdict.result, lift: verdict.lift })}`, now);
      }
      out.push({ brandId: running.brandId, kind: running.kind, a: A.length, b: B.length, result: verdict === 'wait' ? 'running' : verdict.result });
    } catch (err) {
      console.error('[experiments]', running.id, err);
    }
  }
  return out;
}

function sentence(row: { kind: string; result: string | null; lift: number | null; countA: number; countB: number }): string {
  const test = testOf(row.kind);
  if (!test) return '';
  const seen = `${row.countA + row.countB} videos`;
  if (row.result === 'A' || row.result === 'B') {
    const lost = row.result === 'A' ? 'B' : 'A';
    return `${test.question} With ${test.arms[row.result].name}: videos were seen about ${row.lift}% more than with ${test.arms[lost].name} (${seen}).`;
  }
  if (Math.min(row.countA, row.countB) < LAST_LOOK) return `${test.question} Too few videos were posted in time to tell (${seen}).`;
  return `${test.question} No real difference between ${test.arms.A.name} and ${test.arms.B.name} (${seen}).`;
}

/** What the tests proved, for the writers. A question being tested again right now is left out. */
export async function loadExperimentBrief(brandId: string): Promise<string[]> {
  const rows = await prisma.contentExperiment.findMany({ where: { brandId }, orderBy: { startedAt: 'desc' } });
  const latest = TESTS.flatMap((test) => rows.find((row) => row.kind === test.kind) ?? []);
  return latest.flatMap((row) => (row.result === 'A' || row.result === 'B' ? [`- Proven by a test on this brand: ${testOf(row.kind)!.arms[row.result].tell}`] : []));
}

/** For the brand page. */
export async function experimentsView(brandId: string, now = new Date()) {
  const [brand, rows, ready] = await Promise.all([
    prisma.brand.findUnique({ where: { id: brandId }, select: { experimentsOff: true } }),
    prisma.contentExperiment.findMany({ where: { brandId }, orderBy: { startedAt: 'desc' }, take: 6 }),
    enoughViews(brandId, now),
  ]);
  const running = rows.find((row) => row.openFor);
  const test = running && testOf(running.kind);
  return {
    off: brand?.experimentsOff ?? false,
    ready,
    needed: FIRST_LOOK,
    running: running && test ? { question: test.question, a: { name: test.arms.A.name, count: running.countA }, b: { name: test.arms.B.name, count: running.countB }, startedAt: running.startedAt } : null,
    finished: rows.filter((row) => row.endedAt).map((row) => ({ id: row.id, text: sentence(row), won: row.result !== 'NONE' })),
  };
}
