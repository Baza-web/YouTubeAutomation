import { notFound } from 'next/navigation';
import { prisma, socialConnectionService, moodboardService } from '@baza/api';
import { BrandEngine } from '../../brand-engine';

export const dynamic = 'force-dynamic';
// The "Brainstorm ideas now" server action (brainstormIdeas) runs on this
// same function and does a full script-write + ffmpeg render per idea —
// well past the platform's default serverless timeout. 60s is the max
// allowed on every Vercel plan including Hobby.
export const maxDuration = 60;

export default async function BrandEnginePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { slug } = await params;
  const { error } = await searchParams;

  const brand = await prisma.brand.findUnique({
    where: { slug },
    include: { contentItems: { orderBy: { createdAt: 'desc' } } },
  });
  if (!brand) notFound();

  const [connections, moodboard] = await Promise.all([
    socialConnectionService.listForBrand(brand.id),
    moodboardService.get(brand.id),
  ]);

  return (
    <div className="wrap">
      <header>
        <div className="eyebrow">
          <a href="/">← All brands</a>
        </div>
        <h1>
          {brand.name}
          <span className="pill" style={{ color: 'var(--muted)', background: 'var(--surface-2)', marginLeft: '0.6rem' }}>
            {brand.audience === 'MADE_FOR_KIDS' ? 'Made for kids' : 'General audience'}
          </span>
        </h1>
        <p>This brand&apos;s own engine — its moodboard, connections, pending approvals, and schedule.</p>
      </header>

      {error && <div className="error-banner">{error}</div>}
      {!socialConnectionService.isConfigured && (
        <div className="info-banner">
          Social connections aren&apos;t live yet — set <code>COMPOSIO_API_KEY</code> on this deployment. Until
          then, Connect buttons below will show an error.
        </div>
      )}

      <BrandEngine brand={brand} connections={connections} moodboard={moodboard} />

      <footer>
        Rendering is real and free (ffmpeg, no per-video cost). Real vs. mock per run is logged server-side (script
        writer and brainstorm need <code>ANTHROPIC_API_KEY</code>, publish needs a <code>CONNECTED</code> account) —
        see <code>docs/phase1-publishing.md</code>. Connecting an account goes through Composio&apos;s own OAuth
        login — this app never sees or stores a password.
      </footer>
    </div>
  );
}
