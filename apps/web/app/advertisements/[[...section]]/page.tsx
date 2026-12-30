import { notFound } from 'next/navigation';
import { can, listApprovals, visibleBrands } from '@baza/api/advertisements';
import { requireAdActor } from '../../../lib/ad-actor';
import { AD_KEYS, AdsShell, PickBrand, SECTION_NEEDS, type AdSectionKey } from '../ads-ui';
import { AccountsSection, BrandsSection, LaterSection, OverviewSection, SettingsSection, type SectionProps } from '../sections-core';
import { ContentSection, CreativesSection } from '../sections-content';
import { ApprovalsSection, CampaignsSection } from '../sections-campaigns';
import { BillingSection, BudgetsSection, LeadsSection, RecommendationsSection } from '../sections-money';
import { AgentsSection } from '../sections-agents';
import { RunningSection } from '../sections-running';
import { PanelSection } from '../sections-panel';
import { StudioBrand, StudioHome } from '../sections-studio';

export const dynamic = 'force-dynamic';
// "Run now" on a web-searching agent can take about two minutes.
export const maxDuration = 300;
export const metadata = { title: 'Advertisements · Baza' };

/**
 * The Advertisements module. Switched off unless ADVERTISEMENTS_ENABLED is
 * set on the server (404 otherwise). Every section loads through the
 * advertisements services with the actor from the sign-in cookie; a brand
 * id in the address is only a filter, checked by the service like any
 * other input.
 */
export default async function AdvertisementsPage({
  params,
  searchParams,
}: {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requireAdActor();
  const { section: parts } = await params;
  const raw = await searchParams;
  const sp: Record<string, string | undefined> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));

  const asked = (parts?.[0] ?? 'home') as AdSectionKey;
  if ((parts?.length ?? 0) > 1 || !AD_KEYS.includes(asked)) notFound();

  const brands = (await visibleBrands(actor)).map((b) => ({ id: b.id, name: b.name, slug: b.slug }));
  // An unknown or someone else's brand id is simply ignored as a filter.
  const brandId = sp.brand && brands.some((b) => b.id === sp.brand) ? sp.brand : null;
  // The home with a brand is that brand's Ad Studio; the Ad Studio without one is the home.
  const key: AdSectionKey = asked === 'home' && brandId ? 'studio' : asked === 'studio' && !brandId ? 'home' : asked;
  const pending = (await listApprovals(actor, { status: 'PENDING' })).length;

  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (v && k !== 'ok' && k !== 'err') query.set(k, v);
  const back = `/advertisements${key === 'home' ? '' : `/${key}`}${query.size ? `?${query}` : ''}`;
  const props: SectionProps = { actor, brands, brandId, back, sp };

  const allowed = (section: AdSectionKey) => {
    const need = SECTION_NEEDS[section];
    return !need || can(actor, need);
  };

  let body: React.ReactNode;
  if (!allowed(key)) {
    body = <p className="section-hint">Your sign-in does not include this page. The owner of your business can change that under Staff.</p>;
  } else
    switch (key) {
    case 'home':
      body = <StudioHome {...props} />;
      break;
    case 'studio':
      body = <StudioBrand {...props} brandId={brandId!} />;
      break;
    case 'overview':
      body = <OverviewSection {...props} />;
      break;
    case 'panel':
      body = <PanelSection {...props} />;
      break;
    case 'running':
      body = <RunningSection {...props} />;
      break;
    case 'agents':
      body = <AgentsSection {...props} />;
      break;
    case 'brands':
      body = <BrandsSection {...props} />;
      break;
    case 'accounts':
      body = <AccountsSection {...props} />;
      break;
    case 'content':
      body = brandId ? <ContentSection {...props} brandId={brandId} /> : <PickBrand section="content" brands={brands} what="Advertising content" />;
      break;
    case 'creatives':
      body = brandId ? <CreativesSection {...props} brandId={brandId} /> : <PickBrand section="creatives" brands={brands} what="Every creative" />;
      break;
    case 'campaigns':
      body = <CampaignsSection {...props} />;
      break;
    case 'approvals':
      body = <ApprovalsSection {...props} />;
      break;
    case 'budgets':
      body = <BudgetsSection {...props} />;
      break;
    case 'billing':
      body = <BillingSection {...props} />;
      break;
    case 'leads':
      body = <LeadsSection {...props} />;
      break;
    case 'recommendations':
      body = <RecommendationsSection {...props} />;
      break;
    case 'settings':
      body = <SettingsSection {...props} />;
      break;
    default:
      body = <LaterSection section={key} />;
  }

  return (
    <AdsShell
      section={key}
      brands={brands}
      brandId={brandId}
      ok={sp.ok}
      err={sp.err}
      pendingApprovals={pending}
      allowed={allowed}
    >
      {body}
    </AdsShell>
  );
}
