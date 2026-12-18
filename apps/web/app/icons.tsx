import type { ReactNode } from 'react';

/**
 * The site's one icon set: thin-stroke line icons drawn on a 24px grid, so
 * every label on every page carries the same weight of mark. They replace
 * the emoji the pages used to lean on, which render differently on every
 * phone and never matched each other. Always decorative — the text beside
 * an icon says what it means — so they are hidden from screen readers.
 */
export type IconName =
  | 'gem'
  | 'film'
  | 'sparkles'
  | 'bolt'
  | 'cloud-down'
  | 'check'
  | 'x'
  | 'clock'
  | 'alert'
  | 'send'
  | 'pencil'
  | 'sliders'
  | 'trash'
  | 'arrow'
  | 'eye'
  | 'folder'
  | 'music'
  | 'chart'
  | 'refresh'
  | 'plus'
  | 'link'
  | 'grid'
  | 'pause'
  | 'play'
  | 'text'
  | 'users'
  | 'undo'
  | 'chevron'
  | 'calendar'
  | 'bell';

const PATHS: Record<IconName, ReactNode> = {
  bell: (
    <>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </>
  ),
  gem: (
    <>
      <path d="M6.5 3.5h11L22 9.2 12 21 2 9.2l4.5-5.7Z" />
      <path d="M2 9.2h20M9.2 3.5 7.6 9.2 12 21l4.4-11.8-1.6-5.7" />
    </>
  ),
  film: (
    <>
      <path d="M4 11v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8H4Z" />
      <path d="m4 11-.8-2.9a1 1 0 0 1 .7-1.2l13.5-3.7a1 1 0 0 1 1.2.7L19.4 7 4 11Z" />
      <path d="m7.5 6.2 3 3.1M12.4 4.9l3 3.1" />
    </>
  ),
  sparkles: (
    <>
      <path d="m11 3 1.9 5.1L18 10l-5.1 1.9L11 17l-1.9-5.1L4 10l5.1-1.9L11 3Z" />
      <path d="m18.5 15 .7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" />
    </>
  ),
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />,
  'cloud-down': (
    <>
      <path d="M12 11v9m0 0-3-3m3 3 3-3" />
      <path d="M6.5 17.2A4.5 4.5 0 0 1 7 8.4a6 6 0 0 1 11.4 1.9 3.8 3.8 0 0 1-.4 7.5" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4 2.8 19.5h18.4L12 4Z" />
      <path d="M12 10v4m0 3h.01" />
    </>
  ),
  send: (
    <>
      <path d="M21 3 10.5 13.5" />
      <path d="m21 3-7 18-3.5-7.5L3 10l18-7Z" />
    </>
  ),
  pencil: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 6h8m6 0h2M4 12h2m6 0h8M4 18h10" />
      <circle cx="15" cy="6" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="18" r="2" />
    </>
  ),
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />,
  arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  music: (
    <>
      <path d="M9 18V5l11-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="17" cy="16" r="3" />
    </>
  ),
  chart: <path d="M4 20V4m0 16h16M8.5 16v-4m4 4V8m4 8v-6" />,
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.3L4 8.5M4 4v4.500h4.500" />
      <path d="M4 13a8 8 0 0 0 14.3 4.300l1.700-1.800m0 4.500v-4.500h-4.500" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.700 0l-3 3A4 4 0 0 0 11 18.700l1-1" />
    </>
  ),
  grid: (
    <>
      <rect x="3.500" y="3.500" width="7" height="7" rx="1.500" />
      <rect x="13.500" y="3.500" width="7" height="7" rx="1.500" />
      <rect x="3.500" y="13.500" width="7" height="7" rx="1.500" />
      <rect x="13.500" y="13.500" width="7" height="7" rx="1.500" />
    </>
  ),
  pause: <path d="M8 5v14M16 5v14" />,
  play: <path d="M7 4.500v15l12-7.500-12-7.500Z" />,
  text: <path d="M5 7V5h14v2M12 5v14m-3 0h6" />,
  users: (
    <>
      <circle cx="9" cy="8" r="3.500" />
      <path d="M2.500 20a6.500 6.500 0 0 1 13 0M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.200a6.500 6.500 0 0 1 3.500 5.800" />
    </>
  ),
  undo: <path d="M9 6 4 11l5 5M4 11h10a5 5 0 0 1 0 10h-3" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
};

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** The four places a brand can post to, plus Drive as a source. Simple marks, recognisable at 16px. */
const PLATFORM_MARKS: Record<string, { label: string; mark: ReactNode }> = {
  YOUTUBE: {
    label: 'YouTube',
    mark: (
      <path
        fill="currentColor"
        d="M21.600 7.200a2.500 2.500 0 0 0-1.800-1.800C18.200 5 12 5 12 5s-6.200 0-7.800.400a2.500 2.500 0 0 0-1.800 1.800C2 8.800 2 12 2 12s0 3.200.400 4.800a2.500 2.500 0 0 0 1.800 1.800C5.800 19 12 19 12 19s6.200 0 7.800-.400a2.500 2.500 0 0 0 1.800-1.800c.400-1.600.400-4.800.400-4.800s0-3.200-.400-4.800ZM10 15V9l5.200 3L10 15Z"
      />
    ),
  },
  INSTAGRAM: {
    label: 'Instagram',
    mark: (
      <g fill="none" stroke="currentColor" strokeWidth={1.900}>
        <rect x="3.500" y="3.500" width="17" height="17" rx="5" />
        <circle cx="12" cy="12" r="3.900" />
        <circle cx="17.200" cy="6.800" r="0.600" fill="currentColor" />
      </g>
    ),
  },
  FACEBOOK: {
    label: 'Facebook',
    mark: (
      <path
        fill="currentColor"
        d="M13.600 21v-7.400h2.500l.400-3h-2.900V8.700c0-.900.300-1.500 1.600-1.500h1.500V4.500c-.300 0-1.200-.100-2.200-.100-2.300 0-3.800 1.400-3.800 3.900v2.300H8.100v3h2.600V21h2.900Z"
      />
    ),
  },
  TIKTOK: {
    label: 'TikTok',
    mark: (
      <path
        fill="currentColor"
        d="M16.300 3c.300 2.100 1.600 3.600 3.700 3.900v3c-1.400 0-2.600-.400-3.700-1.100v6c0 3.200-2.500 5.200-5.300 5.200a5.100 5.100 0 0 1-5.100-5.100c0-3.100 2.700-5.400 5.900-4.900v3.100c-1.500-.400-2.900.500-2.900 1.900 0 1.200 1 2 2.100 2 1.300 0 2.300-.900 2.300-2.400V3h3Z"
      />
    ),
  },
};

export function PlatformMarks({ platforms, size = 16 }: { platforms: string[]; size?: number }) {
  return (
    <span className="platform-marks">
      {platforms.map((platform) => {
        const entry = PLATFORM_MARKS[platform];
        if (!entry) return null;
        return (
          <span key={platform} className={`platform-mark platform-${platform}`} title={entry.label}>
            <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              {entry.mark}
            </svg>
            <span className="sr-only">{entry.label}</span>
          </span>
        );
      })}
    </span>
  );
}

/** A stable colour per brand, taken from its slug, so a brand looks the same on every page without storing anything. */
export function brandHue(slug: string): number {
  let hash = 0;
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  // Kept inside the theme's own arc (mint → blue → violet → magenta); a
  // brand never lands on warning-amber or failure-red by accident.
  return 150 + (hash % 180);
}

export function BrandAvatar({ slug, name, size = 44 }: { slug: string; name: string; size?: number }) {
  const initials = name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');
  return (
    <span
      className="brand-avatar"
      style={{ ['--hue' as string]: brandHue(slug), width: size, height: size, fontSize: size * 0.38 }}
      aria-hidden="true"
    >
      {initials || '•'}
    </span>
  );
}
