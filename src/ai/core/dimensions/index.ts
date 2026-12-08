/**
 * Four-dimension evaluation entry point. `buildDimensions` runs the four independent modules and combines them.
 * Each module can also be imported and tested on its own.
 */
import type { BodyMetrics } from '../body.ts';
import type { SpeechMetrics } from '../metrics.ts';
import type { BodyCoach } from '../prompts/body-coach.ts';
import type { RubricLlmScores } from '../prompts/rubric-llm.ts';
import type { GroundedMoment, GroundedUnclear } from '../schema.ts';
import type { FillerLists } from '../transcript-clean.ts';
import type { Lang, Transcript } from '../types.ts';
import { bodyDimension } from './body.ts';
import { DIMENSIONS_VERSION } from './config.ts';
import { contentDimension, type ContentInput } from './content.ts';
import { deliveryDimension } from './delivery.ts';
import { fluencyDimension } from './fluency.ts';
import { buildOverview, overallScore, type Overview, type OverallResult } from './overall.ts';
import type { DimensionKey, DimensionResult, LlmDimensionNote } from './types.ts';

export * from './types.ts';
export { contentDimension } from './content.ts';
export { fluencyDimension, measureFluency } from './fluency.ts';
export { deliveryDimension } from './delivery.ts';
export { bodyDimension } from './body.ts';
export { overallScore, buildOverview } from './overall.ts';
export { DIMENSION_WEIGHTS, DIMENSIONS_VERSION } from './config.ts';

export interface DimensionsInput {
  /** Language of the report text (UI language). */
  lang: Lang;
  isVideo: boolean;
  transcript: Transcript;
  metrics: SpeechMetrics;
  fillers: FillerLists;
  body: BodyMetrics | null;
  llm: {
    summary: string; strengths: string[];
    criteria: ContentInput['criteria'];
    issues: ContentInput['issues']; rewrites: ContentInput['rewrites'];
    moments: GroundedMoment[]; unclear: GroundedUnclear[];
    notes?: Partial<Record<DimensionKey, LlmDimensionNote>> | null;
  };
  rubric?: RubricLlmScores | null;
  coach?: BodyCoach | null;
}

export interface DimensionsReport {
  version: string;
  overall: OverallResult;
  dimensions: Record<DimensionKey, DimensionResult>;
  overview: Overview;
}

export function buildDimensions(i: DimensionsInput): DimensionsReport {
  const notes = i.llm.notes ?? {};
  const dimensions: Record<DimensionKey, DimensionResult> = {
    content: contentDimension({ lang: i.lang, segments: i.transcript.segments, criteria: i.llm.criteria, issues: i.llm.issues, moments: i.llm.moments, rewrites: i.llm.rewrites, note: notes.content, fallbackSummary: undefined, rubric: i.rubric }),
    fluency: fluencyDimension({ lang: i.lang, transcript: i.transcript, fillers: i.fillers, moments: i.llm.moments, unclear: i.llm.unclear, note: notes.fluency }),
    delivery: deliveryDimension({ lang: i.lang, transcript: i.transcript, metrics: i.metrics, moments: i.llm.moments, note: notes.delivery }),
    body: bodyDimension({ lang: i.lang, isVideo: i.isVideo, body: i.body, segments: i.transcript.segments, moments: i.llm.moments, coach: i.coach, note: notes.body }),
  };
  return {
    version: DIMENSIONS_VERSION,
    overall: overallScore(dimensions),
    dimensions,
    overview: buildOverview(dimensions, { summary: i.llm.summary, strengths: i.llm.strengths }),
  };
}
