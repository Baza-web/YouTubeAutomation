import { NextResponse, type NextRequest } from 'next/server';
import { put } from '@vercel/blob';
import { prisma, logActivity } from '@baza/api';
import { currentViewer } from '../../../../lib/account-context';

/**
 * Owner-only: takes a finished kids reel that the reel maker
 * (tools/kids-reel/make_reel.py) saved in this project's public GitHub
 * repository, copies it into the app's own video storage, and adds it to
 * an AI Studio brand as a video waiting for approval.
 *
 * It never approves, schedules or posts anything: the video lands in the
 * brand's approval queue like any other AI Studio video, and a person
 * decides from there.
 *
 * Only the owner can call it, only for a brand in the owner's own
 * business, only for AI Studio brands, and only for .mp4 files under
 * backups/characters/ of this repository at an exact commit.
 */
const REPO_RAW = 'https://raw.githubusercontent.com/Baza-web/YouTubeAutomation';
const MAX_BYTES = 100 * 1024 * 1024;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const PATH_RE = /^backups\/characters\/[a-z0-9][a-z0-9\-/]*\.mp4$/;

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const viewer = await currentViewer();
  const accountId = viewer?.accountId;
  if (viewer?.kind !== 'PLATFORM' || !accountId) return NextResponse.json({ error: 'Only the owner can do this.' }, { status: 403 });

  let body: { brandSlug?: string; commit?: string; repoPath?: string; title?: string; caption?: string; script?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const { brandSlug, commit, repoPath } = body;
  const title = (body.title ?? '').trim().slice(0, 200);
  const caption = (body.caption ?? '').trim().slice(0, 5000);
  if (!brandSlug || !commit || !repoPath || !title) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
  if (!COMMIT_RE.test(commit) || !PATH_RE.test(repoPath) || repoPath.includes('..')) {
    return NextResponse.json({ error: 'Not an allowed file' }, { status: 400 });
  }

  const brand = await prisma.brand.findUnique({ where: { slug: brandSlug } });
  if (!brand || brand.accountId !== accountId) return NextResponse.json({ error: 'Brand not found' }, { status: 404 });
  if (brand.contentMode !== 'AUTOMATED') return NextResponse.json({ error: 'Only AI Studio brands' }, { status: 400 });

  // Sending the same reel twice gives back the first draft instead of a second one.
  const existing = await prisma.contentItem.findFirst({
    where: { brandId: brand.id, topic: title, status: { notIn: ['REJECTED', 'FAILED'] } },
    select: { id: true, status: true },
  });
  if (existing) return NextResponse.json({ id: existing.id, status: existing.status, alreadyThere: true });

  const source = await fetch(`${REPO_RAW}/${commit}/${repoPath}`);
  if (!source.ok) return NextResponse.json({ error: `Could not fetch the video (HTTP ${source.status})` }, { status: 502 });
  const bytes = Buffer.from(await source.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_BYTES) return NextResponse.json({ error: 'Video size not allowed' }, { status: 400 });
  // Must really be an MP4 (an "ftyp" box near the start).
  if (bytes.subarray(4, 8).toString('latin1') !== 'ftyp') return NextResponse.json({ error: 'Not an MP4 video' }, { status: 400 });

  const fileName = repoPath.split('/').pop()!;
  const blob = await put(`renders/${brand.slug}/${fileName}`, bytes, {
    access: 'public',
    contentType: 'video/mp4',
    addRandomSuffix: true,
  });

  const item = await prisma.contentItem.create({
    data: {
      brandId: brand.id,
      platform: 'YOUTUBE',
      topic: title,
      caption: caption || null,
      scriptText: (body.script ?? '').slice(0, 5000) || null,
      status: 'PENDING_APPROVAL',
      madeForKids: brand.audience === 'MADE_FOR_KIDS',
      assetPath: blob.url,
      musicAdded: true,
    },
  });
  await logActivity(item.id, 'Video Editor', 'Added a finished kids reel for approval', `From ${repoPath} at ${commit.slice(0, 7)}`);
  return NextResponse.json({ id: item.id, status: item.status, url: blob.url });
}
