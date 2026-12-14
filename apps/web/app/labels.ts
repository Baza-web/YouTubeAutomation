import type { ConnectablePlatform } from '@baza/api';

export const CONNECTION_LABEL: Record<ConnectablePlatform, string> = {
  YOUTUBE: 'YouTube',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
  GOOGLE_DRIVE: 'Google Drive',
  META_ADS: 'Facebook ads',
};

export const STATUS_LABEL: Record<string, string> = {
  IDEA: 'Idea',
  SCRIPT_READY: 'Script ready',
  RENDERED: 'Rendered',
  PENDING_APPROVAL: 'Pending approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PUBLISHED: 'Published',
  FAILED: 'Failed',
};
