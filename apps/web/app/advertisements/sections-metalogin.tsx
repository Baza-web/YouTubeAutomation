import { brandMetaLogin, can, type AdActor, type BrandMetaLoginView } from '@baza/api/advertisements';
import { socialConnectionService } from '@baza/api';
import { disconnectMetaLoginAction, linkMetaAdAccountAction } from './actions';
import { Back, adHref, type BrandLite } from './ads-ui';
import { SubmitButton } from '../ui';

/**
 * "Facebook login for ads": each brand signs in to Facebook on Facebook's
 * own page and then picks its ad accounts from what that login may use.
 * Different brands can use different Facebook logins.
 */

const STATUS_TEXT: Record<string, string> = {
  CONNECTED: 'connected',
  PENDING: 'sign-in not finished',
  FAILED: 'sign-in failed',
  NOT_CONNECTED: 'not connected',
};

function ConnectButtons({ brand, status }: { brand: BrandLite; status: string }) {
  return (
    <div className="ads-actions">
      <form action="/api/connections/start" method="GET">
        <input type="hidden" name="brandSlug" value={brand.slug} />
        <input type="hidden" name="platform" value="META_ADS" />
        <input type="hidden" name="return" value="ads" />
        <button type="submit" className={status === 'CONNECTED' ? 'secondary' : undefined}>
          {status === 'CONNECTED' ? 'Use a different Facebook login' : status === 'NOT_CONNECTED' ? 'Connect Facebook' : 'Try again'}
        </button>
      </form>
      {status !== 'CONNECTED' && (
        <form action="/api/connections/start" method="GET">
          <input type="hidden" name="brandSlug" value={brand.slug} />
          <input type="hidden" name="platform" value="META_ADS" />
          <input type="hidden" name="mode" value="link" />
          <button type="submit" className="secondary" title="Get a link so the person who owns the ad account can sign in on their own device">
            Get a sign-in link to send
          </button>
        </form>
      )}
    </div>
  );
}

function statusTag(status: string) {
  const tone = status === 'CONNECTED' ? 'good' : status === 'FAILED' ? 'crit' : status === 'PENDING' ? 'warn' : 'muted';
  return <span className={`tag ads-status ads-${tone}`}>{STATUS_TEXT[status] ?? status.toLowerCase()}</span>;
}

export async function FacebookLoginCard({ actor, brands, brandId, back }: { actor: AdActor; brands: BrandLite[]; brandId: string | null; back: string }) {
  const canManage = can(actor, 'accounts.manage') && actor.kind === 'USER';

  if (!brandId) {
    const views = await Promise.all(
      brands.map(async (b) => ({ b, v: await brandMetaLogin(actor, b.id, { listAccounts: false }).catch(() => null) })),
    );
    if (views.some(({ v }) => v && !v.configured)) return null;
    return (
      <section className="card" id="facebook-login">
        <h2>Facebook login for ads</h2>
        <p className="section-hint">
          Each brand signs in to Facebook on its own, on Facebook&apos;s page, so brands can use different Facebook logins for
          their ad accounts. This site never sees the password, and the sign-in can only list ad accounts: it cannot change,
          launch or pay for anything. Pick a brand to connect it.
        </p>
        <div className="ads-table">
          <table>
            <thead>
              <tr>
                <th>Brand</th>
                <th>Facebook for ads</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {views.map(({ b, v }) => (
                <tr key={b.id}>
                  <td>{b.name}</td>
                  <td>
                    {statusTag(v?.status ?? 'NOT_CONNECTED')} {v?.status === 'CONNECTED' && v.label ? <span className="ads-muted">as {v.label}</span> : null}
                  </td>
                  <td>
                    <a className="pill" href={`${adHref('accounts', { brand: b.id })}#facebook-login`}>
                      {v?.status === 'CONNECTED' ? 'Pick ad accounts' : 'Connect'}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  const brand = brands.find((b) => b.id === brandId);
  if (!brand) return null;
  // A sign-in finished on another device is only noticed when someone looks.
  await Promise.race([socialConnectionService.refreshPending(brand.id).catch(() => undefined), new Promise((r) => setTimeout(r, 4000))]);
  let view: BrandMetaLoginView;
  try {
    view = await brandMetaLogin(actor, brand.id);
  } catch {
    return null;
  }
  if (!view.configured) {
    return (
      <section className="card" id="facebook-login">
        <h2>Facebook login for ads</h2>
        <p className="section-hint">Connections are not set up on this server yet, so Facebook cannot be connected here.</p>
      </section>
    );
  }

  return (
    <section className="card" id="facebook-login">
      <div className="ads-row-head">
        <h2>Facebook login for {brand.name}</h2>
        {statusTag(view.status)}
      </div>
      <p className="section-hint">
        {view.status === 'CONNECTED' ? (
          <>
            Signed in{view.label ? <> as <strong>{view.label}</strong></> : null}. These are the ad accounts this Facebook login can use. Pick the ones
            that belong to {brand.name}. Only reading is allowed through this sign-in: nothing is changed, launched or paid for on Facebook.
          </>
        ) : (
          <>
            Sign in with the Facebook account that has access to {brand.name}&apos;s ad accounts. It happens on Facebook&apos;s own page; this
            site never sees the password. Each brand can use a different Facebook login. If someone else owns the ad account, send them a
            sign-in link.
          </>
        )}
      </p>

      {canManage && <ConnectButtons brand={brand} status={view.status} />}

      {view.status === 'CONNECTED' && (
        <>
          {view.note && <p className="ads-muted">{view.note}</p>}
          {view.accounts.length > 0 && (
            <div className="ads-table">
              <table>
                <thead>
                  <tr>
                    <th>Ad account</th>
                    <th>Business</th>
                    <th>Currency</th>
                    <th>Meta status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {view.accounts.map((a) => (
                    <tr key={a.externalAccountId}>
                      <td>
                        {a.name}
                        <br />
                        <span className="ads-mono ads-muted">act_{a.externalAccountId}</span>
                      </td>
                      <td>{a.businessName ?? 'N/A'}</td>
                      <td>{a.currency ?? 'N/A'}</td>
                      <td>{a.accountStatus ? a.accountStatus.toLowerCase().replace(/_/g, ' ') : 'N/A'}</td>
                      <td>
                        {a.linked === 'THIS_BRAND' ? (
                          <span className="tag ads-status ads-good">this brand&apos;s</span>
                        ) : a.linked === 'OTHER_BRAND' ? (
                          <span className="tag">another brand&apos;s</span>
                        ) : canManage ? (
                          <form action={linkMetaAdAccountAction}>
                            <Back value={`${back}#facebook-login`} />
                            <input type="hidden" name="brandId" value={brand.id} />
                            <input type="hidden" name="externalAccountId" value={a.externalAccountId} />
                            <SubmitButton className="secondary" pendingLabel="Adding…">
                              Use for {brand.name}
                            </SubmitButton>
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {canManage && (
            <details className="ads-more">
              <summary>Disconnect</summary>
              <form action={disconnectMetaLoginAction}>
                <Back value={`${back}#facebook-login`} />
                <input type="hidden" name="brandId" value={brand.id} />
                <p className="ads-muted">
                  Signs {brand.name} out of Facebook for ads. The ad accounts stay listed here, and nothing changes on Facebook.
                </p>
                <SubmitButton className="secondary" pendingLabel="Disconnecting…">
                  Disconnect Facebook for {brand.name}
                </SubmitButton>
              </form>
            </details>
          )}
        </>
      )}
    </section>
  );
}
