/**
 * Tunable numbers for the four dimensions, in one place. Change a value here, run `npm test`, compare reports.
 * Scores are 0–100. `lowerBetter(v, good, bad)` maps good → 95 and bad → 40 linearly, clamped to [20, 98].
 */
import type { DimensionKey } from './types.ts';

export const DIMENSIONS_VERSION = 'dimensions-v1';

/** Overall score = weighted mean of the AVAILABLE dimensions (weights renormalised). */
export const DIMENSION_WEIGHTS: Record<DimensionKey, number> = { content: 35, fluency: 20, delivery: 20, body: 25 };
/** Overall is unavailable unless Content is available and at least this many dimensions are. */
export const MIN_DIMENSIONS_FOR_OVERALL = 2;

export const CONTENT = {
  /** Scoring-LLM criteria inside the dimension. */
  llmWeights: { content: 0.4, structure: 0.35, relevance: 0.25 },
  /** Share of the rubric-LLM items (opening, structure, conclusion, audience connection; run twice and averaged) when available. */
  rubricShare: 0.25,
};

export const FLUENCY = {
  weights: { fillers: 0.5, repetitions: 0.2, hesitations: 0.3 },
  fillersPerMin: { good: 2, bad: 8 },
  repetitionsPerMin: { good: 0.5, bad: 4 },
  /** A gap inside a sentence (not at a sentence boundary) of at least this long counts as a hesitation. */
  hesitationGapS: 1.2,
  hesitationsPerMin: { good: 0.5, bad: 4 },
  /** Any gap longer than this is reported as a long silence (with its timestamp). */
  longSilenceS: 3,
  /** Shorter talks are scored but marked partial. */
  minDurationS: 20,
};

export const DELIVERY = {
  weights: { pace: 0.7, pausing: 0.3 },
  /** A sentence this much faster/slower than the speaker's own median is reported (with timestamp). */
  segmentDeviation: 0.3,
  /** Share of pauses that fall at sentence boundaries: good ≥ 0.7, bad ≤ 0.3. */
  boundaryPauseRatio: { good: 0.7, bad: 0.3 },
  pauseMinS: 0.5,
  /** Not measured yet (needs audio-waveform features). The dimension is always "partial" until they are. */
  unmeasured: ['pitch', 'volume'],
};

export const BODY = {
  weights: { eye: 0.45, gesture: 0.25, posture: 0.3 },
  /** Below this share of time with the face in frame, the camera evidence is too thin to score. */
  minFaceVisible: 0.5,
  eyeGood: 0.6,
  lookDownBad: 0.3,
  gesturesPerMin: { low: 3, high: 20 },
  postureShiftsPerMin: 4,
  // Facial expression (smile) is deliberately NOT scored.
};

export const lowerBetter = (v: number, good: number, bad: number) => {
  const t = (v - good) / (bad - good);
  return Math.round(Math.max(20, Math.min(98, 95 - t * 55)));
};
export const higherBetter = (v: number, good: number, bad: number) => lowerBetter(-v, -good, -bad);

/** Weighted mean of the components that have a score; null when none do. */
export function combine(parts: { score: number | null; weight: number }[]): number | null {
  const ok = parts.filter((p) => p.score != null && p.weight > 0);
  const w = ok.reduce((a, p) => a + p.weight, 0);
  return w ? Math.round(ok.reduce((a, p) => a + p.score! * p.weight, 0) / w) : null;
}
