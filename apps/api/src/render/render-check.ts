import { FfmpegVideoRenderer, type RenderInfo } from './ffmpeg-video-renderer.js';

/**
 * Sample scripts for the owner-only render check
 * (apps/web/app/api/render-check/route.ts). They are fixed text, belong
 * to no brand, and the finished file is returned to the caller without
 * being stored — so the check proves the live server can search, download
 * and cut real stock clips without touching anyone's content.
 */
const SAMPLES = {
  // Has a FOOTAGE line, like scripts written from now on.
  gems: {
    topic: 'Sapphires are not always blue',
    style: 'elegant-jewel',
    script: [
      'HOOK (0-3s): Sapphires are not always blue.',
      'SETUP: On the bench, a cutter turns a rough stone under the lamp and it flashes pink.',
      'TURN: The same mineral makes every colour except red. Red ones are called rubies.',
      'ENDING: So that blue ring is only one face of the stone.',
      'SOUND: soft room tone, a tap of metal, music drops before the turn.',
      'CTA: Follow for more gem secrets.',
      'FOOTAGE: sapphire ring, jeweler workbench, raw gemstone, colorful gemstones, diamond ring hand',
    ].join('\n'),
  },
  kids: {
    topic: 'Five little ducks by the pond',
    style: 'kids-bright',
    script: [
      'HOOK (0-3s): Five little ducks went out one day!',
      'SETUP: Over the hill and down to the pond, the ducklings splash and play.',
      'TURN: Mother duck says quack quack quack, and every little duck comes back.',
      'ENDING: Five little ducks, all home again.',
      'SOUND: gentle water, a happy quack, soft music.',
      'CTA: Sing along next time!',
      'FOOTAGE: ducklings pond, green hill, ducks swimming, mother duck, sunny meadow',
    ].join('\n'),
  },
  // No FOOTAGE line, like the scripts already waiting in the backlog:
  // search phrases are picked out of the spoken words.
  plain: {
    topic: 'Ocean waves at sunrise',
    style: 'lifestyle-warm',
    script: [
      'HOOK (0-3s): The ocean wakes up before the city does.',
      'SETUP: Waves roll over warm sand while seagulls circle the harbour.',
      'TURN: Then sunlight spills across the water and the whole beach turns gold.',
      'ENDING: The ocean was awake all along.',
      'CTA: Follow for calm mornings.',
    ].join('\n'),
  },
} as const;

export type RenderCheckSample = keyof typeof SAMPLES;

export function isRenderCheckSample(value: string | null): value is RenderCheckSample {
  return !!value && value in SAMPLES;
}

export async function renderStudioSample(sample: RenderCheckSample): Promise<{ bytes: Buffer; info: RenderInfo; renderMs: number; stockKeyPresent: boolean }> {
  const { topic, style, script } = SAMPLES[sample];
  const started = Date.now();
  const { bytes, info } = await new FfmpegVideoRenderer().renderToBytes(script, 'render-check', style, topic);
  return { bytes, info, renderMs: Date.now() - started, stockKeyPresent: !!process.env.PIXABAY_API_KEY };
}
