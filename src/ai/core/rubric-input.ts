/**
 * Adapter: analysis-pipeline data → scoring-engine input (src/scoring). Pure, no I/O.
 *
 * Only metrics we actually measure are filled in; everything else is left missing so the engine marks it
 * unavailable and redistributes its weight (never a fake value). Today:
 *   transcript  D1 windows_in_range_ratio, rate_drift · D2 fillers_per_min · D4 pauses · F4 duration_deviation
 *   MediaPipe   C1 audience_gaze_ratio (eye contact), down_gaze_ratio · B2 smile_ratio · B1 active_gesture_ratio (proxy)
 *   LLM         E3, F1, F2, F3 rubric scores · E1 self_deprecation_count · F2 key_point_coverage (script only)
 * Not measured yet: A1–A3 posture states, B3, B4, C2, C3, E2, and anything needing the audio waveform
 * (pitch, loudness, SNR, ASR confidence).
 */
import { resolveParam } from '../../scoring/config.ts';
import { speakingRateMetrics, fillerMetrics, pauseMetrics, durationDeviation } from '../../scoring/transcript.ts';
import type { Evidence, ScoringConfig, ScoringInput } from '../../scoring/types.ts';
import type { BodyMetrics } from './body.ts';
import { wordsFrom } from './metrics.ts';
import type { RubricLlmScores, RubricKey } from './prompts/rubric-llm.ts';
import type { Goal, Lang, Segment, Transcript } from './types.ts';

/** App goal → rubric mode. The rubric has no interview mode yet; interviews use presentation weights (flagged). */
export const GOAL_TO_MODE: Record<Goal, string> = { presentation: 'presentation', reporting: 'reporting', pitching: 'pitching', debating: 'debating', interview: 'presentation' };

export interface RubricMeta {
  mode_from_goal: { goal: Goal; mode: string; mapped: boolean };
  proxies: string[];
  window_rates: number[];
  rubric_llm: { used: boolean; suggestions?: Record<RubricKey, string>; items?: RubricLlmScores['items'] };
}

const criterionFor = (cfg: ScoringConfig, metric: string) => {
  const id = cfg.criterionOrder.find((c) => cfg.criteria[c]!.metrics.some((m) => m.id === metric));
  return id ? cfg.criteria[id]! : null;
};
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const pair = (v: unknown): [number, number] | null => (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number' ? [v[0], v[1]] : null);
const squash = (t: string) => t.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Locate a verbatim quote in the transcript; returns the segment's time span or null. */
export function groundQuote(quote: string, segments: Segment[]): { start: number; end: number } | null {
  const q = squash(quote).slice(0, 60);
  if (q.length < 6) return null;
  const s = segments.find((x) => squash(x.text).includes(q)) ?? segments.find((x) => q.includes(squash(x.text).slice(0, 30)) && squash(x.text).length >= 10);
  return s ? { start: s.start, end: s.end } : null;
}

export function buildRubricInput(i: {
  sessionId: string; goal: Goal; lang: Lang; transcript: Transcript; body: BodyMetrics | null; llm: RubricLlmScores | null;
  cfg: ScoringConfig; targetRangeS: [number, number]; hasScript: boolean;
}): { input: ScoringInput; meta: RubricMeta } {
  const { cfg, lang, transcript } = i;
  const words = wordsFrom(transcript), dur = Math.max(transcript.durationSec, words.at(-1)?.end ?? 0);
  const metrics: Record<string, number | null> = {}, evidence: Record<string, Evidence[]> = {}, proxies: string[] = [];
  const addEv = (metric: string, e: Evidence[]) => { const c = criterionFor(cfg, metric); if (c && e.length) (evidence[c.id] ??= []).push(...e); };

  // ---- D1 speaking rate
  const d1 = criterionFor(cfg, 'windows_in_range_ratio');
  let windowRates: number[] = [];
  if (d1) {
    const rate = speakingRateMetrics(words, {
      windowS: num(d1.params?.window_s, 30), excludePauseS: num(d1.params?.exclude_pauses_longer_than_s, 2),
      range: pair(resolveParam(d1, 'acceptable_rate', lang, cfg.languages)),
    });
    metrics.windows_in_range_ratio = rate.windows_in_range_ratio;
    metrics.rate_drift = rate.rate_drift;
    windowRates = rate.windowRates;
  }

  // ---- D2 fillers (YAML lists for the session language)
  const d2 = criterionFor(cfg, 'fillers_per_min');
  if (d2) {
    const lists = (d2.params?.fillers ?? {}) as Record<string, string[] | undefined>;
    const f = fillerMetrics(words, dur, { fillers: lists[lang] ?? [], contextDependent: lists[`${lang}_context_dependent`] ?? [], countRepetitions: d2.params?.count_word_repetitions !== false });
    metrics.fillers_per_min = f.fillers_per_min;
    addEv('fillers_per_min', f.fillers.slice(0, 20).map((x) => ({ t_start: x.start, t_end: x.start + 1, note: `filler: ${x.text}` })));
  }

  // ---- D4 pausing
  const d4 = criterionFor(cfg, 'boundary_pause_ratio');
  if (d4) {
    const p = pauseMetrics(words, transcript.segments, dur, { intentional: pair(d4.params?.intentional_pause_s) ?? [0.5, 2], longSilenceS: num(d4.params?.long_silence_s, 4) });
    metrics.boundary_pause_ratio = p.boundary_pause_ratio;
    metrics.intentional_pauses_per_min = p.intentional_pauses_per_min;
    metrics.long_silence_count = p.long_silence_count;
    addEv('long_silence_count', p.longSilences.map((x) => ({ t_start: x.start, t_end: x.end, note: 'long_silence' })));
  }

  // ---- F4 time management (target = the goal's recommended range; users do not set a target yet)
  metrics.duration_deviation = durationDeviation(dur, i.targetRangeS);

  // ---- vision (browser MediaPipe)
  const gates: ScoringInput['gates'] = { has_script: i.hasScript };
  if (i.body) {
    const b = i.body;
    metrics.audience_gaze_ratio = b.eyeContactRatio;
    if (b.lookDownRatio != null) metrics.down_gaze_ratio = b.lookDownRatio;
    metrics.smile_ratio = b.smileRatio;
    if (b.faceVisibleRatio != null) { gates.person_detected_ratio = b.faceVisibleRatio; proxies.push('person_detected_ratio=face_visible_ratio'); }
    // Per-second gesture flags (wrist moving fast) ≈ active gesture ratio. Only when the timeline is not downsampled.
    if (b.timeline?.length && b.timeline.length >= 0.8 * Math.min(b.durationSec, 600) && b.durationSec <= 600) {
      metrics.active_gesture_ratio = b.timeline.filter((x) => x.gesture === 1).length / b.timeline.length;
      proxies.push('active_gesture_ratio=gesture_seconds_share');
    }
    const c1 = criterionFor(cfg, 'audience_gaze_ratio');
    const longDown = num(c1 ? resolveParam(c1, 'long_down_glance_s', lang, cfg.languages) : null, 3);
    addEv('audience_gaze_ratio', (b.awayIntervals ?? []).filter((a) => a.kind !== 'down' || a.to - a.from > longDown)
      .map((a) => ({ t_start: a.from, t_end: a.to, note: a.kind === 'down' ? 'looking_down' : a.kind === 'off' ? 'off_frame' : 'looking_away' })));
  }

  // ---- LLM rubric
  if (i.llm) {
    const L = i.llm;
    Object.assign(metrics, {
      llm_connection_score: L.llm_connection_score, llm_opening_score: L.llm_opening_score, llm_structure_score: L.llm_structure_score,
      llm_conclusion_score: L.llm_conclusion_score, self_deprecation_count: L.self_deprecation_count,
    });
    if (i.hasScript && L.key_point_coverage != null) metrics.key_point_coverage = L.key_point_coverage;
    const quoteEv = (quotes: string[], note: string) => quotes.flatMap((q) => { const t = groundQuote(q, transcript.segments); return t ? [{ t_start: t.start, t_end: t.end, note: `${note}: ${q.slice(0, 120)}` }] : []; });
    addEv('llm_connection_score', quoteEv(L.evidence.e3, 'connection'));
    addEv('llm_opening_score', quoteEv(L.evidence.f1, 'opening'));
    addEv('llm_structure_score', quoteEv(L.evidence.f2, 'structure'));
    addEv('llm_conclusion_score', quoteEv(L.evidence.f3, 'conclusion'));
    addEv('self_deprecation_count', quoteEv(L.self_deprecation_quotes, 'self_deprecation'));
  }

  const mode = GOAL_TO_MODE[i.goal];
  const warnings: string[] = [];
  if (!i.body) warnings.push('no_video');
  if (i.goal !== mode) warnings.push(`mode_mapped:${i.goal}->${mode}`);
  return {
    input: { session_id: i.sessionId, language: lang, mode, context: 'camera', duration_s: Math.round(dur * 10) / 10, metrics, gates, evidence, warnings },
    meta: {
      mode_from_goal: { goal: i.goal, mode, mapped: i.goal !== mode }, proxies, window_rates: windowRates,
      rubric_llm: i.llm ? { used: true, suggestions: i.llm.suggestions, items: i.llm.items } : { used: false },
    },
  };
}
