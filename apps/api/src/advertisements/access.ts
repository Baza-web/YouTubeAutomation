import { prisma } from '../prisma/client.js';

/**
 * Who is asking, and what they may do. Every function in this module takes
 * an AdActor and checks it here, on the server, before it reads or writes
 * anything. The web layer builds the actor from the existing sign-in
 * (lib/ad-actor.ts); nothing a browser sends can widen it.
 */

export const AD_ROLES = [
  'SUPER_ADMIN',
  'ADVERTISING_ADMIN',
  'BRAND_ADVERTISING_MANAGER',
  'CAMPAIGN_MANAGER',
  'CAMPAIGN_APPROVER',
  'CREATIVE_TEAM',
  'LEAD_MANAGER',
  'FINANCIAL_CONTROLLER',
  'ADVERTISING_ANALYST',
  'VIEWER',
] as const;
export type AdRole = (typeof AD_ROLES)[number];

export const AD_PERMISSIONS = [
  'view',
  'accounts.manage',
  'sources.manage',
  'content.browse',
  'creatives.edit',
  'campaigns.edit',
  'campaigns.approve',
  'campaigns.launch',
  'budgets.view',
  'budgets.request',
  'budgets.approve',
  'finance.record',
  'leads.view',
  'leads.edit',
  'customer.data',
  'ai.recommend',
  'settings.manage',
] as const;
export type AdPermission = (typeof AD_PERMISSIONS)[number];

const ALL = new Set<AdPermission>(AD_PERMISSIONS);
const ROLE_PERMISSIONS: Record<AdRole, ReadonlySet<AdPermission>> = {
  SUPER_ADMIN: ALL,
  ADVERTISING_ADMIN: ALL,
  BRAND_ADVERTISING_MANAGER: new Set<AdPermission>([
    'view', 'accounts.manage', 'sources.manage', 'content.browse', 'creatives.edit', 'campaigns.edit',
    'campaigns.approve', 'campaigns.launch', 'budgets.view', 'budgets.request', 'leads.view', 'leads.edit', 'customer.data',
  ]),
  CAMPAIGN_MANAGER: new Set<AdPermission>(['view', 'content.browse', 'creatives.edit', 'campaigns.edit', 'budgets.view', 'budgets.request']),
  CAMPAIGN_APPROVER: new Set<AdPermission>(['view', 'content.browse', 'campaigns.approve', 'campaigns.launch', 'budgets.view']),
  CREATIVE_TEAM: new Set<AdPermission>(['view', 'content.browse', 'creatives.edit']),
  LEAD_MANAGER: new Set<AdPermission>(['view', 'leads.view', 'leads.edit', 'customer.data']),
  FINANCIAL_CONTROLLER: new Set<AdPermission>(['view', 'budgets.view', 'budgets.request', 'budgets.approve', 'finance.record']),
  ADVERTISING_ANALYST: new Set<AdPermission>(['view', 'content.browse', 'budgets.view', 'leads.view']),
  VIEWER: new Set<AdPermission>(['view']),
};

/**
 * The AI never holds approve, launch or budget-approval rights, whatever
 * role it is given: it prepares drafts and recommendations for a person.
 */
const AI_PERMISSIONS = new Set<AdPermission>(['view', 'content.browse', 'creatives.edit', 'campaigns.edit', 'budgets.view', 'ai.recommend']);

export interface AdActor {
  /** The business (tenant) whose data this actor works in. */
  accountId: string;
  /** Stable name of the person or agent, written to the audit log and used to stop self-approval. */
  id: string;
  kind: 'USER' | 'AI' | 'SYSTEM';
  role: AdRole;
  /** The brands this actor may touch, or 'ALL' brands of its own account. */
  brandIds: readonly string[] | 'ALL';
}

export class AdAccessError extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'AdAccessError';
  }
}

export class AdRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdRuleError';
  }
}

export function can(actor: AdActor, permission: AdPermission): boolean {
  if (actor.kind === 'AI') return AI_PERMISSIONS.has(permission) && ROLE_PERMISSIONS[actor.role].has(permission);
  return ROLE_PERMISSIONS[actor.role].has(permission);
}

export function assertCan(actor: AdActor, permission: AdPermission): void {
  if (!can(actor, permission)) throw new AdAccessError(`Not allowed: ${permission}`);
}

/**
 * Loads a brand the actor may use, or throws the same "not found" a
 * missing brand gets, so a guessed id tells the caller nothing.
 */
export async function brandFor(actor: AdActor, brandId: string, permission: AdPermission = 'view') {
  assertCan(actor, permission);
  if (!brandId) throw new AdAccessError();
  if (actor.brandIds !== 'ALL' && !actor.brandIds.includes(brandId)) throw new AdAccessError();
  const brand = await prisma.brand.findUnique({ where: { id: brandId } });
  if (!brand || brand.accountId !== actor.accountId) throw new AdAccessError();
  return brand;
}

/** Every brand the actor may see, straight from the existing brand registry. */
export async function visibleBrands(actor: AdActor) {
  assertCan(actor, 'view');
  return prisma.brand.findMany({
    where: { accountId: actor.accountId, ...(actor.brandIds === 'ALL' ? {} : { id: { in: [...actor.brandIds] } }) },
    orderBy: { createdAt: 'asc' },
  });
}

/** A Prisma `where` piece limiting rows to the actor's brands. */
export async function brandScope(actor: AdActor): Promise<{ brandId: { in: string[] } }> {
  const brands = await visibleBrands(actor);
  return { brandId: { in: brands.map((b) => b.id) } };
}

export function seesAllBrands(actor: AdActor): boolean {
  return actor.brandIds === 'ALL';
}
