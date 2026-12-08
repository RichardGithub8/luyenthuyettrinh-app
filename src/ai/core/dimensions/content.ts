/**
 * Content & Structure: logical organisation, clear opening/body/conclusion, relevance to the topic, supporting
 * arguments and evidence. Judged by the scoring LLM on the CLEAN transcript (fillers removed), optionally blended
 * with the rubric-LLM items (opening, structure, conclusion, audience connection) that run twice and are averaged.
 */
import type { RubricLlmScores } from '../prompts/rubric-llm.ts';
import type { GroundedMoment } from '../schema.ts';
import type { Lang, Segment } from '../types.ts';
import { CONTENT, combine } from './config.ts';
import { ISSUE_DIMENSION, MOMENT_DIMENSION, T, bySeverity, issueFinding, momentFinding, recommendationsFrom, type LlmIssue } from './common.ts';
import type { DimensionResult, EvidenceItem, LlmDimensionNote } from './types.ts';

export interface ContentInput {
  lang: Lang;
  segments: Segment[];
  /** Scoring-LLM criteria (0–100) with reasons. Null when the LLM reply is missing: the dimension is unavailable. */
  criteria: { content: { score: number; reason: string }; structure: { score: number; reason: string }; relevance: { score: number; reason: string } } | null;
  issues: LlmIssue[];
  moments: GroundedMoment[];
  rewrites: { original: string; improved: string }[];
  note?: LlmDimensionNote | null;
  fallbackSummary?: string;
  rubric?: RubricLlmScores | null;
}

export function contentDimension(i: ContentInput): DimensionResult {
  const L = (vi: string, en: string) => T(i.lang, vi, en);
  if (!i.criteria) {
    return { key: 'content', score: null, status: 'unavailable', reason: 'llm_unavailable', summary: L('Chưa đánh giá được nội dung cho bài này.', 'Content could not be evaluated for this talk.'), strengths: [], improvements: [], recommendations: [], evidence: [], components: [], unmeasured: [] };
  }
  const c = i.criteria, w = CONTENT.llmWeights;
  const llmScore = combine([{ score: c.content.score, weight: w.content }, { score: c.structure.score, weight: w.structure }, { score: c.relevance.score, weight: w.relevance }]);
  const rb = i.rubric;
  const rubricScore = rb ? Math.round(((rb.llm_opening_score + rb.llm_structure_score + rb.llm_conclusion_score + rb.llm_connection_score) / 40) * 100) : null;
  const components = [
    { id: 'llm_criteria', score: llmScore, weight: 1 - (rubricScore != null ? CONTENT.rubricShare : 0) },
    { id: 'rubric_items', score: rubricScore, weight: rubricScore != null ? CONTENT.rubricShare : 0 },
  ];

  const issues = i.issues.filter((x) => (ISSUE_DIMENSION[x.category] ?? 'content') === 'content').map((x, k) => issueFinding(x, k, i.segments));
  const moments = i.moments.filter((m) => MOMENT_DIMENSION[m.type] === 'content').map((m, k) => momentFinding(m, k));
  const improvements = [...issues, ...moments].sort(bySeverity);

  const evidence: EvidenceItem[] = [
    { id: 'content', label: L('Nội dung, dẫn chứng', 'Content and evidence'), value: Math.round(c.content.score), unit: '/100', quote: c.content.reason || null },
    { id: 'structure', label: L('Cấu trúc, mạch lạc', 'Structure and flow'), value: Math.round(c.structure.score), unit: '/100', quote: c.structure.reason || null },
    { id: 'relevance', label: L('Bám sát chủ đề', 'Relevance to the topic'), value: Math.round(c.relevance.score), unit: '/100', quote: c.relevance.reason || null },
  ];
  if (rb) {
    evidence.push(
      { id: 'rubric_opening', label: L('Mở bài (thang 10)', 'Opening (out of 10)'), value: Math.round(rb.llm_opening_score * 10) / 10, unit: '/10', quote: rb.evidence.f1[0] ?? null },
      { id: 'rubric_structure', label: L('Thân bài: ý chính, dẫn chứng, chuyển ý (thang 10)', 'Body: points, support, transitions (out of 10)'), value: Math.round(rb.llm_structure_score * 10) / 10, unit: '/10', quote: rb.evidence.f2[0] ?? null },
      { id: 'rubric_conclusion', label: L('Kết bài (thang 10)', 'Conclusion (out of 10)'), value: Math.round(rb.llm_conclusion_score * 10) / 10, unit: '/10', quote: rb.evidence.f3[0] ?? null },
      { id: 'rubric_connection', label: L('Kết nối với người nghe (thang 10)', 'Audience connection (out of 10)'), value: Math.round(rb.llm_connection_score * 10) / 10, unit: '/10', quote: rb.evidence.e3[0] ?? null },
    );
  }
  for (const r of i.rewrites.slice(0, 3)) evidence.push({ id: 'rewrite', label: L('Gợi ý viết lại', 'Suggested rewrite'), value: r.improved, quote: r.original });

  const recommendations = recommendationsFrom(improvements);
  if (rb && recommendations.length < 3) for (const k of ['f1', 'f2', 'f3', 'e3'] as const) { const s = rb.suggestions[k]?.trim(); if (s && !recommendations.includes(s) && recommendations.length < 3) recommendations.push(s); }

  return {
    key: 'content', score: combine(components), status: 'ok', reason: null,
    summary: i.note?.summary?.trim() || i.fallbackSummary || c.structure.reason || c.content.reason,
    strengths: (i.note?.strengths ?? []).filter(Boolean).slice(0, 3),
    improvements, recommendations, evidence, components, unmeasured: [],
  };
}
