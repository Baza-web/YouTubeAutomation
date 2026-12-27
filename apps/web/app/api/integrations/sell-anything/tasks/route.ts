import { NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '@baza/api';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const secret = process.env.SELL_ANYTHING_SHARED_SECRET;
  const brandSlug = process.env.SELL_ANYTHING_BRAND_SLUG;
  if (!secret || !brandSlug) return NextResponse.json({ error: 'Sell Anything receiver is not configured.' }, { status: 503 });

  const timestamp = request.headers.get('x-baza-timestamp') ?? '';
  const signature = request.headers.get('x-baza-signature') ?? '';
  if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 300_000) {
    return NextResponse.json({ error: 'Expired or invalid request timestamp.' }, { status: 401 });
  }
  const raw = await request.text();
  const expected = createHmac('sha256', secret).update(timestamp + '.' + raw).digest('hex');
  try {
    if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      return NextResponse.json({ error: 'Invalid signature.' }, { status: 401 });
    }
  } catch {
    return NextResponse.json({ error: 'Invalid signature.' }, { status: 401 });
  }

  let body: any;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: 'Invalid JSON.' }, { status: 400 }); }
  const task = body?.task;
  const externalTaskId = typeof body?.handoffId === 'string' ? body.handoffId : '';
  const title = typeof task?.title === 'string' ? task.title.trim() : '';
  const instruction = typeof task?.instruction === 'string' ? task.instruction.trim() : '';
  if (body?.schemaVersion !== '1.0' || !externalTaskId || title.length < 3 || title.length > 120 || instruction.length < 5 || instruction.length > 5000) {
    return NextResponse.json({ error: 'Invalid task payload.' }, { status: 400 });
  }
  if (body?.source !== 'sell-anything' || body?.approval?.required !== true || !body?.approval?.approvedBy) {
    return NextResponse.json({ error: 'A verified Sell Anything approval record is required.' }, { status: 403 });
  }

  const brand = await prisma.brand.findUnique({ where: { slug: brandSlug } });
  if (!brand) return NextResponse.json({ error: 'Configured Sell Anything brand was not found.' }, { status: 503 });

  const existing = await prisma.sellAnythingTask.findUnique({ where: { externalTaskId } });
  if (existing) return NextResponse.json({ jobId: existing.externalTaskId, status: existing.status, duplicate: true }, { status: 200 });

  try {
    const created = await prisma.$transaction(async (tx) => {
      const job = await tx.sellAnythingTask.create({
        data: {
          externalTaskId, brandId: brand.id, title, instruction,
          risk: typeof task.risk === 'string' ? task.risk : 'LOW',
          status: 'IN_PROGRESS', payload: raw,
        },
      });
      const contentItem = await tx.contentItem.create({
        data: {
          brandId: brand.id,
          platform: 'INSTAGRAM',
          topic: '[SELL-ANYTHING-TASK:' + externalTaskId + '] ' + title,
          caption: instruction,
          status: 'IDEA',
          madeForKids: false,
        },
      });
      const result = {
        contentItemId: contentItem.id,
        contentStatus: contentItem.status,
        productionQueue: 'HUMAN_STUDIO_IDEAS',
        previewReady: false,
        note: 'Creative brief has entered the Human Studio Ideas queue. A human editor must prepare and review media before approval or publishing.',
      };
      await tx.sellAnythingTask.update({
        where: { id: job.id },
        data: { status: 'DRAFT_READY', result: JSON.stringify(result) },
      });
      return { job, contentItem, result };
    });
    return NextResponse.json({
      jobId: created.job.externalTaskId,
      status: 'DRAFT_READY',
      contentItem: { id: created.contentItem.id, status: created.contentItem.status },
      result: created.result,
      accepted: true,
      message: 'Creative brief entered the Human Studio Ideas queue. No media was rendered and nothing was published.',
    }, { status: 202 });
  } catch (error) {
    const raced = await prisma.sellAnythingTask.findUnique({ where: { externalTaskId } });
    if (raced) return NextResponse.json({ jobId: raced.externalTaskId, status: raced.status, duplicate: true }, { status: 200 });
    console.error('[sell-anything-receiver] task persistence failed', error);
    return NextResponse.json({ error: 'Could not persist task.' }, { status: 500 });
  }
}
