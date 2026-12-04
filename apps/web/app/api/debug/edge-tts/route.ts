import { NextResponse, type NextRequest } from 'next/server';
import { synthesizeEdgeTtsWavs } from '@baza/api';

export const maxDuration = 30;

/**
 * Temporary, one-off verification route — not part of the product. Confirms
 * Edge TTS actually works from Vercel's real network (this sandbox's egress
 * proxy can't open WebSockets at all, so the happy path can't be tested
 * locally; see commit history). Remove once verified.
 */
export async function GET(request: NextRequest) {
  const debugSecret = process.env.DEBUG_EDGE_TTS_SECRET;
  if (!debugSecret || request.headers.get('authorization') !== `Bearer ${debugSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const wavs = await synthesizeEdgeTtsWavs(['Hello, this is a test of the Edge neural voice.']);
    return NextResponse.json({ ok: true, wavByteLengths: wavs.map((w) => w.byteLength) });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
