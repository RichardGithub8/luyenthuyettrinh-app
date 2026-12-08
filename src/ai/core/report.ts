import { bodyScores, type BodyMetrics } from './body.ts';
import { deliveryNotes, fillerScore, fluencyScore, paceScore, type SpeechMetrics, type scriptStats } from './metrics.ts';
import { SCRIPT_WEIGHTS, SPEECH_WEIGHTS, weightedOverall } from './rubric.ts';
import type { GroundedMoment, GroundedUnclear, ScriptScoring, SpeechScoring } from './schema.ts';
import type { Goal, Lang, Transcript } from './types.ts';
import type { BodyCoach } from './prompts/body-coach.ts';
import type { RubricLlmScores } from './prompts/rubric-llm.ts';
import { cleanTranscript, fillerLists, type CleanTranscript, type FillerLists } from './transcript-clean.ts';
import { buildDimensions, DIMENSION_KEYS } from './dimensions/index.ts';

const round = (n: number) => Math.round(n);

/** Report format version stored in feedback.report_version. 3 = four dimensions. Older rows have no field. */
export const REPORT_VERSION = 3;

/**
 * Gộp điểm đo bằng code + điểm LLM thành báo cáo lưu vào analysis_results.
 * v3: overall = weighted mean of the four dimensions (feedback.dimensions). The seven legacy criteria are still
 * computed and saved in criteria_scores so older screens keep working; the dimension scores are added as dim_*.
 */
export function buildSpeechReport(i: {
  goal: Goal; uiLang: Lang; transcript: Transcript; metrics: SpeechMetrics; body: BodyMetrics | null; llm: SpeechScoring;
  isVideo?: boolean; fillers?: FillerLists; clean?: CleanTranscript; rubric?: RubricLlmScores | null; coach?: BodyCoach | null;
}) {
  const b = i.body ? bodyScores(i.body) : null;
  const legacy: Record<string, number | null> = {
    content: round(i.llm.criteria.content.score), structure: round(i.llm.criteria.structure.score), relevance: round(i.llm.criteria.relevance.score),
    pace: paceScore(i.metrics), fluency: fluencyScore(i.metrics), filler: fillerScore(i.metrics), body: b ? b.overall : null,
  };
  const fillers = i.fillers ?? fillerLists(i.metrics.lang);
  const clean = i.clean ?? cleanTranscript(i.transcript, fillers);
  const llm = i.llm as SpeechScoring & { moments?: GroundedMoment[]; unclear_words?: GroundedUnclear[] };
  const dims = buildDimensions({
    lang: i.uiLang, isVideo: i.isVideo ?? i.body != null, transcript: i.transcript, metrics: i.metrics, fillers, body: i.body,
    llm: {
      summary: i.llm.summary, strengths: i.llm.strengths, criteria: i.llm.criteria, issues: i.llm.issues, rewrites: i.llm.rewrites,
      moments: llm.moments ?? [], unclear: llm.unclear_words ?? [], notes: i.llm.dimension_notes ?? null,
    },
    rubric: i.rubric ?? null, coach: i.coach ?? null,
  });
  const criteria: Record<string, number | null> = { ...legacy, ...Object.fromEntries(DIMENSION_KEYS.map((k) => [`dim_${k}`, dims.dimensions[k].score])) };
  return {
    overall: dims.overall.score,
    criteria,
    feedback: {
      report_version: REPORT_VERSION, dimensions_version: dims.version,
      overall: dims.overall, dimensions: dims.dimensions, overview: dims.overview,
      legacy_overall: weightedOverall(legacy, SPEECH_WEIGHTS[i.goal]),
      lang: i.uiLang, summary: i.llm.summary, strengths: i.llm.strengths, issues: i.llm.issues, rewrites: i.llm.rewrites,
      audience_questions: i.llm.audience_questions, priority: i.llm.priority ?? null,
      moments: llm.moments ?? [], unclear_words: llm.unclear_words ?? [],
      pace_range: i.metrics.paceRange,
      criteria_reasons: { content: i.llm.criteria.content.reason, structure: i.llm.criteria.structure.reason, relevance: i.llm.criteria.relevance.reason },
      delivery_notes: [...deliveryNotes(i.metrics), ...(b ? b.notes.filter((n) => n.code !== 'expression_flat') : [])],
    },
    speechMetrics: { ...i.metrics, fillers: i.metrics.fillers.slice(0, 300) },
    bodyMetrics: i.body && b ? { ...i.body, scores: { eye: b.eye, gesture: b.gesture, posture: b.posture, expression: b.expression } } : null,
    // Raw segments (with fillers) + the clean text of each segment, same order and timing.
    transcript: { language: i.transcript.language, segments: i.transcript.segments, clean: clean.segments.map((x) => x.text) },
  };
}

export function buildScriptReport(i: { uiLang: Lang; stats: ReturnType<typeof scriptStats>; llm: ScriptScoring }) {
  const c = i.llm.criteria;
  const criteria: Record<string, number | null> = {
    content: round(c.content.score), structure: round(c.structure.score), relevance: round(c.relevance.score),
    opening: round(c.opening.score), closing: round(c.closing.score), length: i.stats.lengthScore, wording: i.stats.wordingScore,
  };
  return {
    overall: weightedOverall(criteria, SCRIPT_WEIGHTS),
    criteria,
    feedback: {
      lang: i.uiLang, summary: i.llm.summary, strengths: i.llm.strengths, issues: i.llm.issues, rewrites: i.llm.rewrites, audience_questions: i.llm.audience_questions,
      priority: i.llm.priority ?? null,
      criteria_reasons: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.reason])),
      script_stats: i.stats,
    },
  };
}
