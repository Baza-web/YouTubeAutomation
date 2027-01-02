import type { ReactNode } from 'react';

/** The ring on the Management Panel and the Ads panel: what needs somebody in the middle, one circle per brand around it. */

/** How urgent something is: it picks the colour, and the words always say it too. */
export type Tone = 'urgent' | 'waiting' | 'info' | 'clear' | 'none';
export const RANK: Record<Tone, number> = { urgent: 0, waiting: 1, info: 2, clear: 3, none: 4 };
/** The ring stays readable with this many circles; the rest share the last one. */
export const RING = 8;

export const initials = (name: string) => {
  const words = name.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  return ((words.length > 1 ? words[0]![0]! + words[1]![0]! : words[0]?.slice(0, 2)) ?? '?').toUpperCase();
};

export interface HubNode {
  key: string;
  href: string;
  mark: string;
  name: string;
  tone: Tone;
  badge: number;
  /** The whole thing in words, for screen readers and on hover. */
  say: string;
}

export function WallHub({ label, tone, nodes, coreHref, children }: { label: string; tone: Tone; nodes: HubNode[]; coreHref: string; children: ReactNode }) {
  const placed = nodes.map((n, i, all) => {
    const angle = (-90 + (360 / all.length) * i) * (Math.PI / 180);
    return { ...n, x: Math.round(500 + 390 * Math.cos(angle)) / 10, y: Math.round(500 + 390 * Math.sin(angle)) / 10 };
  });
  return (
    <nav className="wall-hub" data-tone={tone} aria-label={label}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="39" className="wall-orbit" />
        {placed.map((n) => (
          <line key={n.key} x1="50" y1="50" x2={n.x} y2={n.y} data-tone={n.tone} />
        ))}
      </svg>
      <a className="wall-core" href={coreHref}>
        {children}
      </a>
      {placed.map((n) => (
        <a key={n.key} className="wall-node" href={n.href} data-tone={n.tone} style={{ left: `${n.x}%`, top: `${n.y}%` }} aria-label={n.say} title={n.say}>
          <span aria-hidden="true">{n.mark}</span>
          {n.badge > 0 && <b aria-hidden="true">{n.badge}</b>}
          <i aria-hidden="true">{n.name}</i>
        </a>
      ))}
    </nav>
  );
}
