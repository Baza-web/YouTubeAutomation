/**
 * What each person in a business may do. One table, read by every page and
 * every server action; a new action has to name the permission it needs.
 */
export const STAFF_ROLES = ['OWNER', 'MANAGER', 'EDITOR', 'VIEWER'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export type Permission =
  /** Look at brands, videos and numbers. */
  | 'view'
  /** Prepare videos: ideas, captions, cutting, uploads. Nothing goes out. */
  | 'edit'
  /** Decide what goes out: approve, reject, schedule, post, reply. */
  | 'approve'
  /** Brands, connected accounts, Drive folders, posting plan. */
  | 'setup'
  /** Only the business owner: people, plan, deleting, letting agents act alone. */
  | 'own';

const ALLOWED: Record<StaffRole, ReadonlySet<Permission>> = {
  OWNER: new Set<Permission>(['view', 'edit', 'approve', 'setup', 'own']),
  MANAGER: new Set<Permission>(['view', 'edit', 'approve', 'setup']),
  EDITOR: new Set<Permission>(['view', 'edit']),
  VIEWER: new Set<Permission>(['view']),
};

export const ROLE_LABEL: Record<StaffRole, { name: string; can: string }> = {
  OWNER: { name: 'Owner', can: 'Everything in this business, including staff and the plan' },
  MANAGER: { name: 'Manager', can: 'Prepares, approves and posts videos, and connects accounts' },
  EDITOR: { name: 'Editor', can: 'Prepares videos and captions. Cannot approve or post' },
  VIEWER: { name: 'Viewer', can: 'Looks only' },
};

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && (STAFF_ROLES as readonly string[]).includes(value);
}

/** An unknown role may do nothing. */
export function roleCan(role: string, permission: Permission): boolean {
  return isStaffRole(role) && ALLOWED[role].has(permission);
}
