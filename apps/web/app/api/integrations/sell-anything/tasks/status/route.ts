import { NextResponse } from 'next/server';
import { prisma } from '@baza/api';
import { timingSafeEqual } from 'node:crypto';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export async function GET(request: Request) {
  const secret = process.env.SELL_ANYTHING_SHARED_SECRET;
  if (!secret) return NextResponse.json({ error: 'Receiver is not configured.' }, { status: 503 });
  const supplied = request.headers.get('x-baza-status-secret') ?? '';
  if (supplied.length !== secret.length || !timingSafeEqual(Buffer.from(supplied), Buffer.from(secret))) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  const url = new URL(request.url);
  const externalTaskId = url.searchParams.get('taskId');
  if (externalTaskId) {
    const task = await prisma.sellAnythingTask.findUnique({ where: { externalTaskId }, select: { externalTaskId: true, title: true, status: true, result: true, createdAt: true, updatedAt: true } });
    if (!task) return NextResponse.json({ error: 'Task not found.' }, { status: 404 });
    return NextResponse.json({ task });
  }
  const tasks = await prisma.sellAnythingTask.findMany({ take: 100, orderBy: { createdAt: 'desc' }, select: { externalTaskId: true, title: true, status: true, createdAt: true, updatedAt: true } });
  return NextResponse.json({ tasks, total: tasks.length });
}
