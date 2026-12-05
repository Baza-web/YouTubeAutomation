import { notFound } from 'next/navigation';
import { prisma, socialConnectionService, moodboardService, listDriveFolders } from '@baza/api';
import { BrandEngine } from '../../brand-engine';
import { resolveRequestAccountId } from '../../../lib/account-context';

export const dynamic = 'force-dynamic';
// The "Brainstorm ideas now" and "Render" server actions run a full
// script-write + (optional Drive-clip download) + ffmpeg render — well
// past the platform's default serverless timeout. 60s was the max allowed
// on Vercel Hobby; now that this project is on Vercel Pro (up to 300s),
// raised to give the new Drive-clip download step (drive-source.ts) real
// headroom alongside everything else already in that one render step.
export const maxDuration = 180;

export default async function BrandEnginePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const { slug } = await params;
  const { error, notice } = await searchParams;

  const brand = await prisma.brand.findUnique({
    where: { slug },
    include: {
      contentItems: {
        orderBy: { createdAt: 'desc' },
        include: { activityLog: { orderBy: { createdAt: 'asc' } } },
      },
    },
  });
  if (!brand) notFound();
  // Not just a lookup by slug: a brand belongs to exactly one Account, and
  // slugs are derived from a brand's own name — guessable, not secret — so
  // without this check any tenant could open another business's brand page
  // by URL alone. Matches it against whichever Account the current request
  // resolves to (the logged-in tenant, or the house account when there's no
  // tenant session) and 404s rather than leaking that the brand exists.
  const requestAccountId = await resolveRequestAccountId();
  if (brand.accountId !== requestAccountId) notFound();

  const [connections, moodboard] = await Promise.all([
    socialConnectionService.listForBrand(brand.id),
    moodboardService.get(brand.id),
  ]);

  // Only worth the extra Composio round-trip once Drive is actually
  // connected — otherwise the edit form just falls back to a manual field.
  const driveConnection = await socialConnectionService.getConnectedAccount(brand.id, 'GOOGLE_DRIVE');
  const driveFolders = driveConnection
    ? await listDriveFolders(brand.slug, driveConnection.composioConnectedAccountId)
    : [];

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
      {notice && <div className="notice-banner">{notice}</div>}
      {!socialConnectionService.isConfigured && (
        <div className="info-banner">
          Social connections aren&apos;t live yet — set <code>COMPOSIO_API_KEY</code> on this deployment. Until
          then, Connect buttons below will show an error.
        </div>
      )}

      <BrandEngine brand={brand} connections={connections} moodboard={moodboard} driveFolders={driveFolders} />

      <footer>
        Rendering is real and free (ffmpeg, no per-video cost). Real vs. mock per run is logged server-side (script
        writer and brainstorm need <code>ANTHROPIC_API_KEY</code>, publish needs a <code>CONNECTED</code> account) —
        see <code>docs/phase1-publishing.md</code>. Connecting an account goes through Composio&apos;s own OAuth
        login — this app never sees or stores a password.
      </footer>
    </div>
  );
}
