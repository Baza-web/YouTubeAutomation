import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { memoryBrief, parseBrandMemory } from './brand-memory.js';
import { AGENT_DECIDER, FREEDOM, freedomPassForBrand, trustFrom } from './earned-freedom.js';
import { localDay, parseBrief } from './manager-brief.js';

// Local test database only. The keys are removed, so no Claude call is made and nothing can be posted.
const tag = `manager-${Date.now()}`;
delete process.env.COMPOSIO_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

after(async () => {
  const where = { contentItem: { brand: { slug: { startsWith: tag } } } };
  await prisma.approvalDecision.deleteMany({ where });
  await prisma.activityLogEntry.deleteMany({ where });
  await prisma.contentItem.deleteMany({ where: { brand: { slug: { startsWith: tag } } } });
  await prisma.agentRun.deleteMany({ where: { brand: { slug: { startsWith: tag } } } });
  await prisma.brand.deleteMany({ where: { slug: { startsWith: tag } } });
  await prisma.account.deleteMany({ where: { name: tag } });
  await prisma.$disconnect();
});

const day = (n: number) => new Date(Date.UTC(2026, 11, 21) - n * 86_400_000);

test('trust is earned by approvals, lost by rejects, and paused after a stop', () => {
  const now = day(0);
  const approvals = (count: number) => Array.from({ length: count }, (_, i) => ({ decision: 'APPROVED', decidedBy: 'owner', decidedAt: day(i + 1) }));
  assert.equal(trustFrom(approvals(FREEDOM.minOwnerApprovals - 1), [], now).level, 'ASKS');
  assert.equal(trustFrom(approvals(FREEDOM.minOwnerApprovals), [], now).level, 'ACTS');
  // The agent's own approvals never count towards its trust.
  const agentOnly = Array.from({ length: 30 }, (_, i) => ({ decision: 'APPROVED', decidedBy: AGENT_DECIDER, decidedAt: day(i) }));
  assert.equal(trustFrom(agentOnly, [], now).level, 'ASKS');
  const someRejects = [...approvals(12), ...Array.from({ length: 6 }, (_, i) => ({ decision: 'REJECTED', decidedBy: 'owner', decidedAt: day(i) }))];
  assert.equal(trustFrom(someRejects, [], now).level, 'ASKS');
  const stopped = trustFrom(approvals(20), [day(3)], now);
  assert.equal(stopped.level, 'ASKS');
  assert.match(stopped.note, /stopped/);
  assert.equal(trustFrom(approvals(20), [day(FREEDOM.coolOffDays + 1)], now).level, 'ACTS');
});

test('memory and brief are read strictly', () => {
  assert.equal(parseBrandMemory(null), null);
  assert.equal(parseBrandMemory('not json'), null);
  const memory = parseBrandMemory(JSON.stringify({ summary: 'Silver rings sell on close-ups.', works: ['close-ups', 7], avoid: [], voice: 'warm', timing: '', watch: [] }));
  assert.ok(memory);
  assert.deepEqual(memory!.works, ['close-ups']);
  const lines = memoryBrief(memory);
  assert.match(lines[0]!, /^BRAND MEMORY/);
  assert.ok(lines.join('\n').includes('close-ups'));
  assert.deepEqual(memoryBrief(null), []);

  const brief = parseBrief('```json\n{"headline":"Two videos went out.","wins":["A"],"problems":[],"decisions":[{"brand":"X","ask":"Approve 3 videos"},{"brand":"Y"}],"plan":["B"]}\n```');
  assert.ok(brief);
  assert.equal(brief!.decisions.length, 1);
  assert.equal(parseBrief('{"wins":["no headline"]}'), null);
  assert.deepEqual(localDay(new Date('2026-12-21T01:30:00Z'), 'Asia/Colombo'), { day: '2026-12-21', hour: 7 });
});

test('earned freedom does nothing while off, and when on approves one strong video at least 12 hours out', async () => {
  const account = await prisma.account.create({ data: { name: tag, email: `${tag}@example.test`, passwordHash: 'not-a-real-hash' } });
  const brand = await prisma.brand.create({
    data: { accountId: account.id, slug: `${tag}-a`, name: 'A', niche: 'silver rings', contentMode: 'DRIVE_LIBRARY', enabledPlatforms: '["YOUTUBE"]', audienceTimeZone: 'UTC' },
  });
  const now = new Date();
  // Twelve past approvals by the owner.
  for (let i = 0; i < 12; i++) {
    const item = await prisma.contentItem.create({ data: { brandId: brand.id, topic: `old ${i}`, platform: 'YOUTUBE', status: 'PUBLISHED', assetPath: 'x.mp4' } });
    await prisma.approvalDecision.create({ data: { contentItemId: item.id, decision: 'APPROVED', decidedBy: 'owner', decidedAt: new Date(now.getTime() - (i + 2) * 86_400_000) } });
  }
  const strong = await prisma.contentItem.create({
    data: { brandId: brand.id, topic: 'strong', platform: 'YOUTUBE', status: 'PENDING_APPROVAL', assetPath: 'https://example.test/a.mp4', reachCheck: JSON.stringify({ score: 9 }) },
  });
  const weak = await prisma.contentItem.create({
    data: { brandId: brand.id, topic: 'weak', platform: 'YOUTUBE', status: 'PENDING_APPROVAL', assetPath: 'https://example.test/b.mp4', reachCheck: JSON.stringify({ score: 5 }) },
  });

  const off = await freedomPassForBrand(brand.id, now);
  assert.equal(off.level, 'ACTS');
  assert.equal(off.approved, null);
  assert.equal((await prisma.contentItem.findUniqueOrThrow({ where: { id: strong.id } })).status, 'PENDING_APPROVAL');

  await prisma.brand.update({ where: { id: brand.id }, data: { earnedFreedom: true } });
  const on = await freedomPassForBrand(brand.id, now);
  assert.equal(on.approved, strong.id);
  const approved = await prisma.contentItem.findUniqueOrThrow({ where: { id: strong.id } });
  assert.equal(approved.status, 'APPROVED');
  assert.ok(approved.scheduledFor && approved.scheduledFor.getTime() >= now.getTime() + FREEDOM.stopWindowHours * 3_600_000 - 1000);
  assert.equal((await prisma.contentItem.findUniqueOrThrow({ where: { id: weak.id } })).status, 'PENDING_APPROVAL');

  // Only one a day.
  const again = await freedomPassForBrand(brand.id, now);
  assert.equal(again.approved, null);

  // The owner withdraws it: trust drops back to asking.
  await prisma.contentItem.update({ where: { id: strong.id }, data: { status: 'PENDING_APPROVAL', scheduledFor: null } });
  const later = await freedomPassForBrand(brand.id, new Date(now.getTime() + 2 * 86_400_000));
  assert.equal(later.level, 'ASKS');
  assert.equal(later.approved, null);
});
