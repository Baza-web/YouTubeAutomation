/**
 * The Meta Marketing API adapter. Phase 0 builds one real piece: checking
 * that an ad account can be reached and reading its name, status and
 * currency (read-only GET). Campaign creation is Phase 1; the interface is
 * here so the rest of the module is written against it.
 *
 * Credentials: META_ADS_ACCESS_TOKEN, a system-user token from Meta
 * Business Settings with the ads_read permission (ads_management for
 * Phase 1). It is read from the server environment only and never logged,
 * stored in the database or sent to the browser.
 */

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v21.0';

export interface AdAccountCheck {
  ok: boolean;
  status: 'VERIFIED' | 'ACCESS_ERROR' | 'AWAITING_CREDENTIALS';
  note: string;
  name?: string;
  currency?: string;
  accountStatus?: string;
}

export interface AdPlatformAdapter {
  readonly platform: string;
  isConfigured(): boolean;
  verifyAccount(externalAccountId: string): Promise<AdAccountCheck>;
  /**
   * Phase 1. Must create the campaign PAUSED and return the platform's id;
   * must look up `requestKey` first so a retry after a timeout never
   * creates a second campaign.
   */
  createPausedCampaign?(input: { externalAccountId: string; requestKey: string; config: unknown }): Promise<{ remoteId: string }>;
}

/** Meta's numeric account_status codes. */
const META_ACCOUNT_STATUS: Record<number, string> = {
  1: 'ACTIVE',
  2: 'DISABLED',
  3: 'UNSETTLED',
  7: 'PENDING_RISK_REVIEW',
  8: 'PENDING_SETTLEMENT',
  9: 'IN_GRACE_PERIOD',
  100: 'PENDING_CLOSURE',
  101: 'CLOSED',
  201: 'ANY_ACTIVE',
  202: 'ANY_CLOSED',
};

export class MetaAdsAdapter implements AdPlatformAdapter {
  readonly platform = 'META';

  constructor(
    private readonly token: string | undefined = process.env.META_ADS_ACCESS_TOKEN,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  isConfigured(): boolean {
    return !!this.token;
  }

  async verifyAccount(externalAccountId: string): Promise<AdAccountCheck> {
    if (!/^\d{5,20}$/.test(externalAccountId)) {
      return { ok: false, status: 'ACCESS_ERROR', note: 'An ad account id is digits only (without "act_").' };
    }
    if (!this.token) {
      return {
        ok: false,
        status: 'AWAITING_CREDENTIALS',
        note: 'META_ADS_ACCESS_TOKEN is not set on the server, so this account cannot be checked from the app yet.',
      };
    }
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/act_${externalAccountId}?fields=name,account_status,currency`;
    try {
      const response = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await response.json().catch(() => ({}))) as {
        name?: string;
        currency?: string;
        account_status?: number;
        error?: { message?: string; code?: number };
      };
      if (!response.ok || body.error) {
        // Meta's message names the missing permission; it never contains the token.
        return { ok: false, status: 'ACCESS_ERROR', note: `Meta said: ${body.error?.message ?? `HTTP ${response.status}`}` };
      }
      const accountStatus = META_ACCOUNT_STATUS[body.account_status ?? -1] ?? `CODE_${body.account_status}`;
      return {
        ok: accountStatus === 'ACTIVE',
        status: accountStatus === 'ACTIVE' ? 'VERIFIED' : 'ACCESS_ERROR',
        note: accountStatus === 'ACTIVE' ? 'Reachable and active.' : `Reachable, but Meta reports the account as ${accountStatus}.`,
        name: body.name,
        currency: body.currency,
        accountStatus,
      };
    } catch (err) {
      return { ok: false, status: 'ACCESS_ERROR', note: `Could not reach Meta: ${(err as Error).name}` };
    }
  }
}

/** The adapter for a platform, or null where no code exists yet. */
export function adapterFor(platform: string): AdPlatformAdapter | null {
  if (platform === 'META') return new MetaAdsAdapter();
  return null;
}
