import type { ManagerReviewInput, ManagerReviewResult, ManagerReviewer } from './manager-reviewer.interface.js';

/** Deterministic placeholder — no ANTHROPIC_API_KEY means no real review call. Always approves so the mock pipeline never stalls. */
export class MockManagerReviewer implements ManagerReviewer {
  async review(_input: ManagerReviewInput): Promise<ManagerReviewResult> {
    return { approved: true, feedback: 'Looks on-topic and on-brand (mock reviewer — no ANTHROPIC_API_KEY).' };
  }
}
