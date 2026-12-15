import { Composio } from '@composio/core';
import { SocialConnectionService } from '../integration/social-connection.service.js';
import { AdRuleError } from './access.js';

/**
 * Writing to Meta, for one thing only: creating an approved campaign PAUSED.
 *
 * Requests go through the brand's own Facebook login (Composio's proxy for
 * the `metaads` connection), never through a token this app holds. Every
 * request passes `checkGraphRequest` first, a short allowlist:
 *
 *   - create a campaign, ad set or ad: only with status PAUSED;
 *   - add an image, a video or a creative to the ad account;
 *   - read what was made (to find it again, and to check it afterwards).
 *
 * There is no way through here to turn anything on, change it, raise a
 * budget or delete it: no request to an existing object's own id other than
 * reading it is allowed. Turning an ad on is done by a person in Meta Ads
 * Manager.
 */

export const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v26.0';

export interface GraphRequest {
  method: 'GET' | 'POST';
  /** Relative to the Graph version, e.g. `act_123/campaigns` or `120200000000`. */
  path: string;
  query?: Record<string, string | number>;
  body?: Record<string, unknown>;
}

export class MetaGraphError extends AdRuleError {}

const ACT = 'act_\\d{5,20}';
const ID = '\\d{5,25}';
const CREATE_WITH_STATUS = new RegExp(`^${ACT}/(campaigns|adsets|ads)$`);
const CREATE_PLAIN = new RegExp(`^${ACT}/(adimages|advideos|adcreatives)$`);
const READ = [new RegExp(`^${ACT}/(campaigns|adsets|ads)$`), new RegExp(`^${ID}$`), new RegExp(`^${ID}/thumbnails$`)];

/** The allowlist. Throws on anything else; never sends it. */
export function checkGraphRequest(req: GraphRequest): void {
  if (req.method === 'GET') {
    if (req.body) throw new MetaGraphError('A read sends no body.');
    if (!READ.some((r) => r.test(req.path))) throw new MetaGraphError('That request to Meta is not allowed from here.');
    return;
  }
  if (req.method !== 'POST') throw new MetaGraphError('That request to Meta is not allowed from here.');
  const body = req.body ?? {};
  if (CREATE_WITH_STATUS.test(req.path)) {
    if (body.status !== 'PAUSED') throw new MetaGraphError('Everything made on Meta from here is made paused.');
    for (const key of ['effective_status', 'configured_status']) {
      if (key in body) throw new MetaGraphError('Everything made on Meta from here is made paused.');
    }
    return;
  }
  if (CREATE_PLAIN.test(req.path)) {
    if ('status' in body) throw new MetaGraphError('That request to Meta is not allowed from here.');
    return;
  }
  throw new MetaGraphError('That request to Meta is not allowed from here.');
}

/** Meta's own error words, made safe to show: no links, ids of tokens or long text. */
export function safeMetaMessage(data: unknown): string {
  const err = ((data ?? {}) as { error?: Record<string, unknown> }).error ?? {};
  const pick = (k: string) => (typeof err[k] === 'string' ? (err[k] as string) : '');
  const raw = pick('error_user_msg') || pick('message') || 'Meta refused the request.';
  const title = pick('error_user_title');
  const text = `${title ? `${title}: ` : ''}${raw}`
    .replace(/access_token=[^\s&]+/gi, 'access_token=…')
    .replace(/https?:\/\/\S+/g, '(link)')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

export interface MetaGraphGateway {
  isConfigured(): boolean;
  /** True when the brand has signed in with Facebook for ads. */
  isConnected(brand: { id: string; slug: string }): Promise<boolean>;
  /** Sends one allowed request through the brand's Facebook login. Throws MetaGraphError with Meta's words on refusal. */
  request(brand: { id: string; slug: string }, req: GraphRequest): Promise<Record<string, unknown>>;
}

class ComposioMetaGraphGateway implements MetaGraphGateway {
  private readonly connections = new SocialConnectionService(process.env.COMPOSIO_API_KEY);
  private readonly composio = process.env.COMPOSIO_API_KEY ? new Composio({ apiKey: process.env.COMPOSIO_API_KEY }) : null;

  isConfigured(): boolean {
    return this.composio !== null;
  }

  async isConnected(brand: { id: string; slug: string }): Promise<boolean> {
    if (!this.composio) return false;
    return (await this.connections.getConnectedAccount(brand.id, 'META_ADS')) !== null;
  }

  async request(brand: { id: string; slug: string }, req: GraphRequest): Promise<Record<string, unknown>> {
    checkGraphRequest(req);
    if (!this.composio) throw new AdRuleError('Connections are not set up on this server.');
    const connected = await this.connections.getConnectedAccount(brand.id, 'META_ADS');
    if (!connected) throw new AdRuleError('This brand has not signed in with Facebook for ads yet.');
    const parameters = Object.entries(req.query ?? {}).map(([name, value]) => ({ in: 'query' as const, name, value }));
    let res: { status: number; data?: unknown };
    try {
      res = await this.composio.tools.proxyExecute({
        endpoint: `https://graph.facebook.com/${GRAPH_VERSION}/${req.path}`,
        method: req.method,
        connectedAccountId: connected.composioConnectedAccountId,
        userId: brand.slug,
        ...(req.body ? { body: req.body } : {}),
        ...(parameters.length ? { parameters } : {}),
      });
    } catch {
      throw new MetaGraphError('Facebook could not be reached just now. Nothing more was sent; try again in a minute.');
    }
    const data = (res.data ?? {}) as Record<string, unknown>;
    if (res.status >= 400 || data.error) throw new MetaGraphError(`Meta said: ${safeMetaMessage(data)}`);
    return data;
  }
}

/** Wraps any gateway so the allowlist is checked even for fakes. */
class Checked implements MetaGraphGateway {
  constructor(private readonly inner: MetaGraphGateway) {}
  isConfigured() {
    return this.inner.isConfigured();
  }
  isConnected(brand: { id: string; slug: string }) {
    return this.inner.isConnected(brand);
  }
  request(brand: { id: string; slug: string }, req: GraphRequest) {
    checkGraphRequest(req);
    return this.inner.request(brand, req);
  }
}

let gateway: MetaGraphGateway = new Checked(new ComposioMetaGraphGateway());

export function metaGraph(): MetaGraphGateway {
  return gateway;
}

/** Tests swap in a fake (still behind the allowlist); null puts the real one back. */
export function setMetaGraphGateway(next: MetaGraphGateway | null): void {
  gateway = new Checked(next ?? new ComposioMetaGraphGateway());
}
