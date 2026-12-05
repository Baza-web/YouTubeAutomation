import { NextResponse, type NextRequest } from 'next/server';
import { brandService, socialConnectionService, CONNECTABLE_PLATFORMS } from '@baza/api';
import type { ConnectablePlatform } from '@baza/api';
import { resolveRequestAccountId } from '../../../../lib/account-context';

/** Composio redirects the browser here once the provider's OAuth flow finishes. */
export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const brandSlug = searchParams.get('brandSlug') ?? '';
  const platform = searchParams.get('platform') as ConnectablePlatform | null;

  if (!brandSlug || !platform || !CONNECTABLE_PLATFORMS.includes(platform)) {
    return NextResponse.redirect(`${origin}/?error=${encodeURIComponent('Missing or invalid brand/platform in callback')}`);
  }

  try {
    const brand = await brandService.getBySlug(brandSlug);
    if (brand.accountId !== (await resolveRequestAccountId())) {
      return NextResponse.redirect(`${origin}/?error=${encodeURIComponent('Brand not found')}`);
    }
    const connection = await socialConnectionService.confirmConnection(brand.id, platform);
    if (connection.status !== 'CONNECTED') {
      return NextResponse.redirect(
        `${origin}/?error=${encodeURIComponent(`${platform} connection for "${brandSlug}" did not complete — try again.`)}`,
      );
    }
    return NextResponse.redirect(`${origin}/`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.redirect(`${origin}/?error=${encodeURIComponent(message)}`);
  }
}
