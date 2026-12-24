import type { ComponentProps, ReactNode } from 'react';
import type { Permission } from '@baza/api';
import { currentViewer, viewerCan } from '../lib/account-context';

/**
 * Shows something only to people whose role allows it. This is tidiness, not
 * security: every action checks the same permission again on the server.
 */
export async function Can({ do: permission, children, otherwise = null }: { do: Permission; children: ReactNode; otherwise?: ReactNode }) {
  return <>{viewerCan(await currentViewer(), permission) ? children : otherwise}</>;
}

/** A form for one action, left out for people who may not use it. */
export async function GatedForm({ need, ...form }: ComponentProps<'form'> & { need: Permission }) {
  return viewerCan(await currentViewer(), need) ? <form {...form} /> : null;
}

/** Who approved: a signed-in person's own name, or typed when the sign-in is not one person's. */
export async function DecidedBy({ id }: { id: string }) {
  const name = (await currentViewer())?.name;
  return <input type="text" id={id} name="decidedBy" placeholder="your name" defaultValue={name ?? undefined} readOnly={!!name} required />;
}
