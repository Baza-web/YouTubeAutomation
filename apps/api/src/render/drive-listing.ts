import { Composio } from '@composio/core';

/** One file or folder as a Drive listing returns it. Only the fields asked for are present. */
export interface DriveListedFile {
  id: string;
  name: string;
  md5Checksum?: string;
  size?: string;
  parents?: string[];
  createdTime?: string;
  mimeType?: string;
}

export interface DriveListPage {
  files: DriveListedFile[];
  nextPageToken?: string;
}

/** One listing call against a connected Drive. Returns null when the call did not complete. */
export interface DriveLister {
  list(args: { q: string; fields: string; orderBy?: string; pageToken?: string; folderId?: string; pageSize?: number }): Promise<DriveListPage | null>;
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

/**
 * What a Drive file contains, as Drive itself reports it. The same video
 * uploaded twice has the same checksum whatever it is called; name + size
 * stands in for the rare file Drive gives no checksum for.
 */
export function contentFingerprint(file: DriveListedFile): string {
  if (file.md5Checksum) return `md5:${file.md5Checksum}`;
  return file.size ? `size:${file.size}:${file.name}` : '';
}

export const duplicateReason = (fileName: string) => `Another copy of a video this brand already has (${fileName}).`;

/**
 * Listing through the brand's own connected Google Drive (Composio's
 * `googledrive` toolkit). Read-only: GOOGLEDRIVE_FIND_FILE lists, it never
 * changes anything in Drive.
 */
export async function composioDriveLister(brandSlug: string, connectedAccountId: string): Promise<DriveLister | null> {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) return null;
  const composio = new Composio({ apiKey });
  // The connected account is wired in explicitly — see syncDriveQueue (drive-source.ts) for why.
  const session = await composio.create(brandSlug, {
    toolkits: ['googledrive'],
    connectedAccounts: { googledrive: connectedAccountId },
  });
  return {
    async list(args) {
      try {
        const result = await withTimeout(
          session.execute('GOOGLEDRIVE_FIND_FILE', {
            q: args.q,
            fields: args.fields,
            pageSize: args.pageSize ?? 1000,
            ...(args.orderBy ? { orderBy: args.orderBy } : {}),
            ...(args.folderId ? { folder_id: args.folderId } : {}),
            ...(args.pageToken ? { pageToken: args.pageToken } : {}),
          }),
          25_000,
          'Drive listing',
        );
        if (result.resultType !== 'completed') {
          console.error('[drive-listing] tool call did not complete', brandSlug, result);
          return null;
        }
        const data = result.data as { files?: DriveListedFile[]; nextPageToken?: string } | undefined;
        return { files: data?.files ?? [], nextPageToken: data?.nextPageToken || undefined };
      } catch (err) {
        console.error('[drive-listing] list threw', brandSlug, err);
        return null;
      }
    },
  };
}

let testLister: DriveLister | null = null;
/** Tests only: stands in for the real Drive. Pass null to remove it. */
export function setDriveListerForTests(lister: DriveLister | null): void {
  testLister = lister;
}
export function driveListerForTests(): DriveLister | null {
  return testLister;
}
