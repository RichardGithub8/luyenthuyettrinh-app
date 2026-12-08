/**
 * Four-dimension evaluation (report_version 3). Every dimension module is a pure function that returns the same
 * `DimensionResult` shape, so each can be unit-tested, tuned and swapped independently.
 * Only observable behaviour is evaluated (what was said, how it sounded, what the camera saw). Nothing here infers
 * personality, confidence, intelligence or competence from appearance.
 */
export const DIMENSION_KEYS = ['content', 'fluency', 'delivery', 'body'] as const;
export type DimensionKey = (typeof DIMENSION_KEYS)[number];
/** ok = enough evidence · partial = scored from some sub-skills only (see `unmeasured`) · unavailable = no score. */
export type DimensionStatus = 'ok' | 'partial' | 'unavailable';

/** Where in the recording. Times come from the transcript or video timeline, never from the LLM. */
export interface Where { start_sec: number | null; end_sec: number | null; quote: string | null }

/** One concrete improvement: what happened, where, why it matters, how to fix it. */
export interface Finding {
  what: string; where: Where; why: string; how: string; drill: string | null;
  source: 'llm' | 'metric' | 'body_coach';
  /** 0..1, used only to rank improvements across dimensions. */
  severity: number;
  /** Stable id for metric findings (e.g. "filler_rate"), for tests and tuning. */
  code?: string;
}

/** A measured fact shown as evidence. `id` is stable; `label` is in the report language. */
export interface EvidenceItem {
  id: string; label: string; value: number | string | null; unit?: string;
  start_sec?: number | null; end_sec?: number | null; quote?: string | null;
}

export interface Component { id: string; score: number | null; weight: number }

export interface DimensionResult {
  key: DimensionKey;
  score: number | null;
  status: DimensionStatus;
  /** Machine-readable reason when partial/unavailable (e.g. "no_video", "pitch_volume_not_measured"). */
  reason: string | null;
  summary: string;
  strengths: string[];
  improvements: Finding[];
  recommendations: string[];
  evidence: EvidenceItem[];
  components: Component[];
  /** Sub-skills of this dimension the pipeline does not measure yet. */
  unmeasured: string[];
}

/** Optional per-dimension notes written by the scoring LLM (prompt scoring-v3). */
export interface LlmDimensionNote { summary?: string; strengths?: string[] }
