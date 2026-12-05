import { NextResponse, type NextRequest } from 'next/server';
import { brandService, socialConnectionService, CONNECTABLE_PLATFORMS } from '@baza/api';
import type { ConnectablePlatform } from '@baza/api';
import { resolveRequestAccountId } from '../../../../lib/account-context';

export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const brandSlug = searchParams.get('brandSlug') ?? '';
  const platform = searchParams.get('platform') as ConnectablePlatform | null;

  if (!brandSlug || !platform || !CONNECTABLE_PLATFORMS.includes(platform)) {
    return NextResponse.redirect(`${origin}/?error=${encodeURIComponent('Missing or invalid brand/platform')}`);
  }

  try {
    const brand = await brandService.getBySlug(brandSlug);
    if (brand.accountId !== (await resolveRequestAccountId())) {
      return NextResponse.redirect(`${origin}/?error=${encodeURIComponent('Brand not found')}`);
    }
    const callbackUrl = `${origin}/api/connections/callback?brandSlug=${encodeURIComponent(brandSlug)}&platform=${platform}`;
    const redirectUrl = await socialConnectionService.startConnection(brand, platform, callbackUrl);
    return NextResponse.redirect(redirectUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.redirect(`${origin}/?error=${encodeURIComponent(message)}`);
  }
}
