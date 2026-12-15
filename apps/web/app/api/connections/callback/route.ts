import { NextResponse, type NextRequest } from 'next/server';
import { brandService, socialConnectionService, CONNECTABLE_PLATFORMS } from '@baza/api';
import type { ConnectablePlatform } from '@baza/api';
import { tryResolveRequestAccountId } from '../../../../lib/account-context';

const PLATFORM_NAME: Record<ConnectablePlatform, string> = {
  YOUTUBE: 'YouTube',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
  GOOGLE_DRIVE: 'Google Drive',
  META_ADS: 'Facebook (for ads)',
};

/** The connection service sends the browser here once the provider's sign-in finishes. */
export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const brandSlug = searchParams.get('brandSlug') ?? '';
  const platform = searchParams.get('platform') as ConnectablePlatform | null;

  if (!brandSlug || !platform || !CONNECTABLE_PLATFORMS.includes(platform)) {
    return NextResponse.redirect(`${origin}/?error=${encodeURIComponent('Missing or invalid brand/platform in callback')}`);
  }

  const name = PLATFORM_NAME[platform];
  // A Facebook-for-ads sign-in started from Advertisements goes back there.
  const toAds = platform === 'META_ADS' && searchParams.get('return') === 'ads';
  let brandPage = `${origin}/brands/${encodeURIComponent(brandSlug)}`;
  try {
    const brand = await brandService.getBySlug(brandSlug);
    if (brand.accountId !== (await tryResolveRequestAccountId())) {
      // The sign-in was finished in a browser that is not signed in to this
      // brand's business (another device, or a link that was sent on).
      // Nothing is read or changed from here: the brand page re-checks the
      // connection itself the next time its owner opens it.
      return NextResponse.redirect(`${origin}/connected?platform=${platform}`);
    }
    if (toAds) brandPage = `${origin}/advertisements/studio?brand=${encodeURIComponent(brand.id)}`;
    const connection = await socialConnectionService.confirmConnection(brand.id, platform);
    if (toAds) {
      const ok = connection.status === 'CONNECTED';
      const text = ok
        ? 'Facebook is connected for this brand. Now choose its ad account below.'
        : connection.status === 'FAILED'
          ? 'Facebook did not connect: the sign-in was cancelled or refused. Press “Sign in with Facebook” to try again.'
          : 'The Facebook sign-in is not finished yet. If you completed it, reload this page in a moment.';
      return NextResponse.redirect(`${brandPage}&${ok ? 'ok' : 'err'}=${encodeURIComponent(text)}${ok ? '#step-account' : '#step-facebook'}`);
    }
    if (connection.status === 'CONNECTED') {
      return NextResponse.redirect(`${brandPage}?notice=${encodeURIComponent(`${name} is connected.`)}#accounts`);
    }
    if (connection.status === 'CHOOSE_PAGE') {
      return NextResponse.redirect(
        `${brandPage}?notice=${encodeURIComponent(`${name} is signed in. Now choose the Page this brand posts to.`)}#accounts`,
      );
    }
    const message =
      connection.status === 'FAILED'
        ? `${name} did not connect — the sign-in was cancelled or refused. Press Retry to try again.`
        : `${name} sign-in is not finished yet. If you completed it, reload this page in a moment.`;
    return NextResponse.redirect(`${brandPage}?error=${encodeURIComponent(message)}#accounts`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (brandPage.includes('/advertisements/')) return NextResponse.redirect(`${brandPage}&err=${encodeURIComponent(message)}#step-facebook`);
    return NextResponse.redirect(`${brandPage}?error=${encodeURIComponent(message)}#accounts`);
  }
}
