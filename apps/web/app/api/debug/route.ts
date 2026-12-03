import { NextResponse } from 'next/server';
import { prisma } from '@baza/api';

export async function GET() {
  try {
    const count = await prisma.brand.count();
    return NextResponse.json({ ok: true, brandCount: count });
  } catch (err) {
    const e = err as Error & { code?: string; meta?: unknown };
    return NextResponse.json(
      { ok: false, name: e.name, message: e.message, code: e.code, meta: e.meta, stack: e.stack },
      { status: 500 },
    );
  }
}
