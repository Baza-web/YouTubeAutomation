'use client';

import { useState } from 'react';
import { SHOWS_OWN_NUMBER, type ActivityDay, type StatusPart } from './dashboard-types';

/**
 * The two interactive figures on the Brands-page dashboard (dashboard.tsx).
 * Client components only because of the hover/focus readout — everything
 * they show is also on the page without hovering (legend, labels, and the
 * "View as table" block the server component renders), so the tooltip adds
 * to the chart rather than gating it.
 *
 * Built from plain HTML boxes rather than SVG so the text stays at its real
 * size when the card shrinks to phone width.
 */

/** Rounds the axis top up to a clean number so the three ticks read 0 / half / top. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 4, 5, 10]) {
    if (value <= step * magnitude) return step * magnitude;
  }
  return 10 * magnitude;
}

export function ActivityColumns({ days }: { days: ActivityDay[] }) {
  const [active, setActive] = useState<number | null>(null);
  const top = niceMax(Math.max(1, ...days.map((d) => Math.max(d.drafted, d.published))));
  const ticks = [top, top / 2, 0];
  // Label every third day, counted back from today, so the last column
  // (today) always carries one and the labels never touch on a phone.
  const showTick = (index: number) => (days.length - 1 - index) % 3 === 0;
  const activeDay = active == null ? null : days[active];

  return (
    <div className="dash-cols">
      <div className="dash-cols-plot" onPointerLeave={() => setActive(null)}>
        {ticks.map((tick) => (
          <div key={tick} className="dash-tick" style={{ bottom: `${(tick / top) * 100}%` }}>
            {tick > 0 && <span>{tick}</span>}
          </div>
        ))}
        {days.map((day, index) => (
          <div
            key={day.label}
            className={`dash-slot${active === index ? ' is-active' : ''}`}
            tabIndex={0}
            role="img"
            aria-label={`${day.label}: ${day.drafted} drafted, ${day.published} published`}
            onPointerEnter={() => setActive(index)}
            onPointerDown={() => setActive(index)}
            onFocus={() => setActive(index)}
            onBlur={() => setActive(null)}
          >
            <div className="dash-bar drafted" style={{ height: `${(day.drafted / top) * 100}%` }} />
            <div className="dash-bar published" style={{ height: `${(day.published / top) * 100}%` }} />
          </div>
        ))}
        {activeDay && active != null && (
          <div
            className={`dash-tip${active < 2 ? ' at-start' : active > days.length - 3 ? ' at-end' : ''}`}
            style={{ left: `${((active + 0.5) / days.length) * 100}%` }}
          >
            <div className="dash-tip-title">{activeDay.label}</div>
            <div className="dash-tip-row">
              <span className="dash-key" style={{ background: 'var(--viz-drafted)' }} />
              <strong>{activeDay.drafted}</strong> drafted
            </div>
            <div className="dash-tip-row">
              <span className="dash-key" style={{ background: 'var(--viz-published)' }} />
              <strong>{activeDay.published}</strong> published
            </div>
          </div>
        )}
      </div>
      <div className="dash-cols-x" aria-hidden="true">
        {days.map((day, index) => (
          <span key={day.label}>{showTick(index) ? day.tick : ''}</span>
        ))}
      </div>
    </div>
  );
}

export function StatusBar({ parts }: { parts: StatusPart[] }) {
  const [active, setActive] = useState<number | null>(null);
  const shown = parts.filter((part) => part.value > 0);
  const total = shown.reduce((sum, part) => sum + part.value, 0);
  if (total === 0) return <div className="dash-seg-empty" role="img" aria-label="No videos yet" />;

  // Tooltip sits over the middle of the hovered block.
  let before = 0;
  const centers = shown.map((part) => {
    const center = (before + part.value / 2) / total;
    before += part.value;
    return center;
  });
  const activePart = active == null ? null : shown[active];

  return (
    <div
      className="dash-seg"
      role="img"
      aria-label={shown.map((part) => `${part.label}: ${part.value}`).join(', ')}
      onPointerLeave={() => setActive(null)}
    >
      {shown.map((part, index) => (
        <div
          key={part.key}
          className={`dash-seg-part${active === index ? ' is-active' : ''}`}
          style={{ flex: `${part.value} 1 0`, background: part.color, color: part.ink }}
          tabIndex={0}
          onPointerEnter={() => setActive(index)}
          onPointerDown={() => setActive(index)}
          onFocus={() => setActive(index)}
          onBlur={() => setActive(null)}
        >
          {part.value / total >= SHOWS_OWN_NUMBER ? part.value : ''}
        </div>
      ))}
      {activePart && active != null && (
        <div
          className={`dash-tip${centers[active]! < 0.2 ? ' at-start' : centers[active]! > 0.8 ? ' at-end' : ''}`}
          style={{ left: `${centers[active]! * 100}%` }}
        >
          <div className="dash-tip-row">
            <span className="dash-key" style={{ background: activePart.color }} />
            <strong>{activePart.value}</strong> {activePart.label.toLowerCase()} ·{' '}
            {Math.round((activePart.value / total) * 100)}%
          </div>
        </div>
      )}
    </div>
  );
}
