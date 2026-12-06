/**
 * Shared by dashboard.tsx (server) and dashboard-charts.tsx (client). Kept
 * out of the client file because a server component can't read a plain
 * value exported from a 'use client' module.
 */

export interface ActivityDay {
  /** Long form for the tooltip and table, e.g. "Sat 5 Dec". */
  label: string;
  /** Short form for the axis, e.g. "5 Dec". */
  tick: string;
  drafted: number;
  published: number;
}

export interface StatusPart {
  key: string;
  label: string;
  value: number;
  /** A CSS colour (one of the --viz-* tokens). */
  color: string;
  /** Text colour for a number printed inside the block. */
  ink: string;
}

/** A part gets its number printed inside the block only when the block is wide enough to hold it with room to spare. */
export const SHOWS_OWN_NUMBER = 0.1;
