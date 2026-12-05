import type { DriveCaptionInput, DriveCaptionResult, DriveCaptionWriter } from './drive-caption-writer.interface.js';

/** Deterministic placeholder — no ANTHROPIC_API_KEY means no real caption-writing call. */
export class MockDriveCaptionWriter implements DriveCaptionWriter {
  async write(input: DriveCaptionInput): Promise<DriveCaptionResult> {
    return {
      topic: `[mock] ${input.fileName}`,
      caption: `[mock caption] A ${input.niche} moment from today. (real caption needs ANTHROPIC_API_KEY)`,
      hookOverlay: `POV: a ${input.niche} moment`,
    };
  }
}
