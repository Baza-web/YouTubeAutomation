import { NextResponse, type NextRequest } from 'next/server';
import { brandService, socialConnectionService, CONNECTABLE_PLATFORMS, plainConnectionError } from '@baza/api';
import type { ConnectablePlatform } from '@baza/api';
import { tryResolveRequestAccountId } from '../../../../lib/account-context';

/**
 * Starts a sign-in for one brand + platform.
 *
 * Default: sends this browser straight to the sign-in.
 * `mode=link`: goes back to the brand page and shows the sign-in link
 * there instead, so it can be opened on another device or sent to whoever
 * runs that account. (On an iPhone the Instagram and Facebook apps take
 * over their own sign-in links, so the sign-in often cannot be finished on
 * the phone it was started on.)
 */
export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const brandSlug = searchParams.get('brandSlug') ?? '';
  const platform = searchParams.get('platform') as ConnectablePlatform | null;
  const asLink = searchParams.get('mode') === 'link';
  // Only this one value is accepted, so the return address cannot be steered elsewhere.
  const toAds = platform === 'META_ADS' && searchParams.get('return') === 'ads';

  if (!brandSlug || !platform || !CONNECTABLE_PLATFORMS.includes(platform)) {
    return NextResponse.redirect(`${origin}/?error=${encodeURIComponent('Missing or invalid brand/platform')}`);
  }

  const brandPage = `${origin}/brands/${encodeURIComponent(brandSlug)}`;
  try {
    const brand = await brandService.getBySlug(brandSlug);
    if (brand.accountId !== (await tryResolveRequestAccountId())) {
      return NextResponse.redirect(`${origin}/?error=${encodeURIComponent('Brand not found')}`);
    }
    const callbackUrl = `${origin}/api/connections/callback?brandSlug=${encodeURIComponent(brandSlug)}&platform=${platform}${toAds ? '&return=ads' : ''}`;
    const redirectUrl = await socialConnectionService.startConnection(brand, platform, callbackUrl);
    if (asLink && toAds) {
      // From the Ad Studio: show the link on that brand's Facebook step.
      return NextResponse.redirect(
        `${origin}/advertisements/studio?brand=${encodeURIComponent(brand.id)}&connectLink=${encodeURIComponent(redirectUrl)}#step-facebook`,
      );
    }
    if (asLink) {
      return NextResponse.redirect(
        `${brandPage}?connectLink=${encodeURIComponent(redirectUrl)}&connectPlatform=${platform}#accounts`,
      );
    }
    return NextResponse.redirect(redirectUrl);
  } catch (err) {
    // The raw answer goes to the server log; the page gets plain words.
    console.error('[connections/start] could not start sign-in', brandSlug, platform, err);
    const message = plainConnectionError(platform, err);
    return NextResponse.redirect(`${brandPage}?error=${encodeURIComponent(message)}#accounts`);
  }
}
