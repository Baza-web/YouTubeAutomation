/**
 * Builds a HyperFrames composition (one HTML page, see
 * https://github.com/heygen-com/hyperframes, Apache-2.0) for a "motion"
 * version of an AI Studio video: kinetic captions in the brand's colours,
 * each word popping in roughly as the voice says it.
 *
 * Our own template, not copied from HyperFrames. It follows HyperFrames'
 * composition contract: a root with data-composition-id / data-duration /
 * data-width / data-height, timed children marked `class="clip"` with
 * data-start / data-duration, and only CSS animations, which HyperFrames'
 * CSS adapter seeks frame by frame. No GSAP, no scripts, no network: the
 * page must look the same every time it is rendered.
 *
 * Everything the script writer produced is escaped before it goes into the
 * page, so a script can never inject markup.
 */

export type MotionCardKind = 'hook' | 'caption' | 'cta';

export interface MotionCard {
  text: string;
  kind: MotionCardKind;
}

export interface MotionTiming {
  start: number;
  end: number;
}

export type MotionTheme = 'bold' | 'elegant';

export interface MotionCompositionInput {
  cards: MotionCard[];
  /** When each card is spoken (seconds from the start), one per card. */
  timings: MotionTiming[];
  totalSeconds: number;
  /** Shown as a small "@handle" at the top. */
  handle: string;
  /** "#rrggbb". */
  primary: string;
  /** "#rrggbb". */
  secondary: string;
  theme: MotionTheme;
  width?: number;
  height?: number;
  /** Font file names inside the composition's assets/ folder. */
  fonts?: { display: string; body: string; serif: string };
}

export const MOTION_WIDTH = 720;
export const MOTION_HEIGHT = 1280;

const HEX = /^#[0-9a-f]{6}$/i;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeColor(value: string, fallback: string): string {
  return HEX.test(value) ? value : fallback;
}

/** Seconds, rounded so the page source stays short and stable. */
function s(value: number): string {
  return `${Math.max(0, Math.round(value * 1000) / 1000)}s`;
}

/** The word in a hook that gets the highlight box: its longest real word. */
export function emphasisIndex(words: string[]): number {
  let best = -1;
  let bestLen = 4;
  words.forEach((word, i) => {
    const len = word.replace(/[^\p{L}\p{N}]/gu, '').length;
    if (len > bestLen) {
      best = i;
      bestLen = len;
    }
  });
  return best;
}

function fontSizeFor(kind: MotionCardKind, text: string, theme: MotionTheme): number {
  const n = text.length;
  if (kind === 'hook') return n <= 32 ? 74 : n <= 60 ? 62 : 52;
  if (kind === 'cta') return n <= 30 ? 50 : n <= 60 ? 42 : 36;
  const base = n <= 50 ? 56 : n <= 90 ? 48 : n <= 140 ? 42 : 36;
  return theme === 'elegant' ? base - 2 : base;
}

/**
 * When each word should appear, relative to its card's start: spread over
 * the time the card is spoken in proportion to how long each word is (a
 * close enough stand-in for real word timings, which the voice track does
 * not give us).
 */
export function wordDelays(words: string[], spokenSeconds: number): number[] {
  const lengths = words.map((w) => Math.max(2, w.length));
  const total = lengths.reduce((a, b) => a + b, 0);
  const span = Math.max(0.3, spokenSeconds * 0.9);
  let acc = 0;
  return lengths.map((len) => {
    const at = (acc / total) * span;
    acc += len;
    return at;
  });
}

export function buildMotionComposition(input: MotionCompositionInput): string {
  const width = input.width ?? MOTION_WIDTH;
  const height = input.height ?? MOTION_HEIGHT;
  const total = Math.max(1, input.totalSeconds);
  const elegant = input.theme === 'elegant';
  const primary = safeColor(input.primary, '#6B46C1');
  const secondary = safeColor(input.secondary, '#251842');
  const fonts = input.fonts ?? {
    display: 'poppins-latin-800-normal.woff2',
    body: 'poppins-latin-600-normal.woff2',
    serif: 'playfair-display-latin-700-normal.woff2',
  };

  const ground = elegant ? '#f6efe4' : primary;
  const ink = elegant ? '#1d1a16' : '#ffffff';
  const accent = elegant ? '#b8873b' : '#ffd54a';
  const accentInk = elegant ? '#ffffff' : '#1d1a16';
  const background = elegant
    ? 'radial-gradient(circle at 50% 42%, #fffaf2 0%, #f6efe4 55%, #e7d8bf 100%)'
    : `linear-gradient(160deg, ${primary} 0%, ${secondary} 100%)`;
  const hookFont = elegant ? "'MotionSerif', Georgia, serif" : "'MotionDisplay', 'DejaVu Sans', sans-serif";

  const cards = input.cards.slice(0, input.timings.length);
  const sections = cards
    .map((card, i) => {
      const timing = input.timings[i];
      const start = i === 0 ? 0 : timing.start;
      const end = i + 1 < cards.length ? input.timings[i + 1].start : total;
      const duration = Math.max(0.2, end - start);
      const words = card.text.split(/\s+/).filter(Boolean);
      const delays = wordDelays(words, timing.end - timing.start);
      // The first card starts at 0 but its words follow the voice.
      const lead = timing.start - start;
      const hl = card.kind === 'hook' ? emphasisIndex(words) : -1;
      const spans = words
        .map((word, w) => {
          const cls = w === hl ? 'w hl' : 'w';
          return `<span class="${cls}" style="animation-delay:${s(lead + delays[w])}">${escapeHtml(word)}</span>`;
        })
        .join(' ');
      const size = fontSizeFor(card.kind, card.text, input.theme);
      const pulses = Math.max(1, Math.floor((duration - 0.8) / 1.2));
      const inner =
        card.kind === 'cta'
          ? `<div class="cta-pill" style="animation-iteration-count:${pulses}"><p class="line" style="font-size:${size}px">${spans}</p></div>`
          : `<p class="line" style="font-size:${size}px">${spans}</p>`;
      return `      <section class="clip card card-${card.kind}" data-start="${start.toFixed(3)}" data-duration="${duration.toFixed(3)}" data-track-index="${10 + i}">${inner}</section>`;
    })
    .join('\n');

  const sparkles = elegant
    ? [
        [110, 300, 0.4],
        [560, 420, 1.3],
        [150, 980, 2.1],
        [590, 1080, 0.9],
      ]
        .map(
          ([x, y, d], i) =>
            `      <div class="clip spark" data-start="0" data-duration="${total.toFixed(3)}" data-track-index="${4 + i}" style="left:${x}px;top:${y}px;animation-delay:${s(d)};animation-iteration-count:${Math.max(1, Math.floor((total - d) / 2.6))}"></div>`,
        )
        .join('\n')
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${width}, height=${height}" />
    <style>
      @font-face { font-family: 'MotionDisplay'; src: url('assets/${fonts.display}') format('woff2'); font-weight: 800; }
      @font-face { font-family: 'MotionBody'; src: url('assets/${fonts.body}') format('woff2'); font-weight: 600; }
      @font-face { font-family: 'MotionSerif'; src: url('assets/${fonts.serif}') format('woff2'); font-weight: 700; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${width}px; height: ${height}px; overflow: hidden; background: ${ground}; }
      #root { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; color: ${ink}; font-family: 'MotionBody', 'DejaVu Sans', sans-serif; }
      #bg { position: absolute; inset: 0; background: ${background}; }
      .orb { position: absolute; border-radius: 50%; opacity: ${elegant ? 0.7 : 0.4}; animation: drift ${s(total)} ease-in-out both; }
      .orb.a { width: 640px; height: 640px; left: -220px; top: 60px; background: radial-gradient(circle, ${elegant ? '#f1d9a8' : '#ffffff'} 0%, transparent 68%); }
      .orb.b { width: 600px; height: 600px; right: -200px; bottom: 80px; background: radial-gradient(circle, ${elegant ? '#e6c993' : accent} 0%, transparent 68%); animation-name: drift2; }
      @keyframes drift { from { transform: translate(0, 0) scale(1); } to { transform: translate(120px, 260px) scale(1.25); } }
      @keyframes drift2 { from { transform: translate(0, 0) scale(1.1); } to { transform: translate(-140px, -220px) scale(0.9); } }
      #bar { position: absolute; left: 36px; right: 36px; top: 40px; height: 6px; border-radius: 6px; background: ${elegant ? 'rgba(29,26,22,.12)' : 'rgba(255,255,255,.25)'}; overflow: hidden; }
      #bar i { display: block; height: 100%; width: 100%; background: ${accent}; transform-origin: left center; animation: fill ${s(total)} linear both; }
      @keyframes fill { from { transform: scaleX(0); } to { transform: scaleX(1); } }
      #handle { position: absolute; left: 0; right: 0; top: 70px; text-align: center; font-size: 26px; letter-spacing: .06em; opacity: .85; }
      .card { position: absolute; left: 56px; right: 56px; top: 0; bottom: 0; display: flex; align-items: center; justify-content: center; text-align: center; animation: cardIn .35s ease-out both; }
      .card-hook { align-items: flex-start; padding-top: 300px; }
      .card-cta { align-items: flex-end; padding-bottom: 230px; }
      @keyframes cardIn { from { opacity: 0; transform: translateY(24px); } to { opacity: 1; transform: none; } }
      .line { line-height: 1.18; ${elegant ? '' : 'text-shadow: 0 4px 18px rgba(0,0,0,.28);'} }
      .card-hook .line { font-family: ${hookFont}; font-weight: ${elegant ? 700 : 800}; letter-spacing: -0.01em; }
      .w { display: inline-block; animation: wordIn .34s cubic-bezier(.2,.9,.25,1.25) both; }
      @keyframes wordIn { from { opacity: 0; transform: translateY(28px) scale(.86); } to { opacity: 1; transform: none; } }
      .hl { background: ${accent}; color: ${accentInk}; padding: 0 .18em; border-radius: .16em; text-shadow: none; }
      .cta-pill { background: ${elegant ? '#1d1a16' : accent}; color: ${elegant ? '#ffffff' : accentInk}; border-radius: 999px; padding: 26px 46px; box-shadow: 0 18px 44px rgba(0,0,0,.22); animation: pulse 1.2s ease-in-out .8s both; }
      .cta-pill .line { text-shadow: none; font-family: 'MotionDisplay', 'DejaVu Sans', sans-serif; font-weight: 800; }
      @keyframes pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.05); } }
      .spark { position: absolute; width: 46px; height: 46px; opacity: 0; animation: twinkle 2.6s ease-in-out both; }
      .spark::before, .spark::after { content: ''; position: absolute; left: 50%; top: 50%; background: ${elegant ? '#c9a14a' : '#ffffff'}; border-radius: 3px; box-shadow: 0 0 14px 3px ${elegant ? 'rgba(201,161,74,.75)' : 'rgba(255,226,160,.95)'}; transform: translate(-50%, -50%); }
      .spark::before { width: 5px; height: 46px; }
      .spark::after { width: 46px; height: 5px; }
      @keyframes twinkle { 0%, 60%, 100% { opacity: 0; transform: scale(.2) rotate(0deg); } 30% { opacity: 1; transform: scale(1) rotate(45deg); } }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${total.toFixed(3)}" data-width="${width}" data-height="${height}">
      <div id="bg" class="clip" data-start="0" data-duration="${total.toFixed(3)}" data-track-index="0"><div class="orb a"></div><div class="orb b"></div></div>
      <div id="bar" class="clip" data-start="0" data-duration="${total.toFixed(3)}" data-track-index="1"><i></i></div>
      <div id="handle" class="clip" data-start="0" data-duration="${total.toFixed(3)}" data-track-index="2">@${escapeHtml(input.handle)}</div>
${sparkles}
${sections}
    </div>
  </body>
</html>
`;
}
