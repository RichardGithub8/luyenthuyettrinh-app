/**
 * LLM rubric prompts (scoring/presentation_scoring_rubric.md, Section 7): E3 audience connection, F1 opening,
 * F2 structure, F3 conclusion, E1 self-deprecation count, and F2 key-point coverage when a script exists.
 * The model awards points per item; CODE clamps each item to its maximum and sums them (the model's own total is
 * ignored), so a sloppy reply cannot exceed the rubric.
 */
import { z } from 'zod';
import { PipelineError, type Lang, type Segment } from '../types.ts';

export const RUBRIC_LLM_VERSION = 'rubric-llm-v1';

/** Section 7 items and their maximum points (each rubric sums to 10). */
export const RUBRIC_ITEMS = {
  e3: { address: 2, questions: 2, story: 3, conversational: 3 },
  f1: { hook: 4, topic: 3, roadmap: 3 },
  f2: { points: 3, support: 3, transitions: 2, on_topic: 2 },
  f3: { recap: 4, takeaway: 4, ending: 2 },
} as const;
export type RubricKey = keyof typeof RUBRIC_ITEMS;

const Part = z.object({
  items: z.record(z.string(), z.number()).default({}),
  evidence: z.array(z.string().max(300)).max(4).default([]),
  suggestion: z.string().max(300).default(''),
});
export const RubricLlmSchema = z.object({
  e3: Part, f1: Part, f2: Part, f3: Part,
  self_deprecation: z.object({ count: z.number().min(0).max(100), quotes: z.array(z.string().max(300)).max(6).default([]) }),
  key_point_coverage: z.number().min(0).max(1).nullable().optional(),
});
export type RubricLlmReply = z.infer<typeof RubricLlmSchema>;

export interface RubricLlmScores {
  llm_connection_score: number; llm_opening_score: number; llm_structure_score: number; llm_conclusion_score: number;
  self_deprecation_count: number; key_point_coverage: number | null;
  items: Record<RubricKey, Record<string, number>>;
  evidence: Record<RubricKey, string[]>;
  suggestions: Record<RubricKey, string>;
  self_deprecation_quotes: string[];
}

/** Clamp each item to [0, max], sum to a 0–10 score. Missing items count as 0. */
export function scoreRubricReply(r: RubricLlmReply): RubricLlmScores {
  const items = {} as RubricLlmScores['items'], score = {} as Record<RubricKey, number>;
  for (const k of Object.keys(RUBRIC_ITEMS) as RubricKey[]) {
    const max = RUBRIC_ITEMS[k] as Record<string, number>;
    items[k] = Object.fromEntries(Object.entries(max).map(([item, m]) => [item, Math.max(0, Math.min(m, Number(r[k].items[item]) || 0))]));
    score[k] = Object.values(items[k]).reduce((a, x) => a + x, 0);
  }
  return {
    llm_connection_score: score.e3, llm_opening_score: score.f1, llm_structure_score: score.f2, llm_conclusion_score: score.f3,
    self_deprecation_count: Math.round(r.self_deprecation.count), key_point_coverage: r.key_point_coverage ?? null, items,
    evidence: { e3: r.e3.evidence, f1: r.f1.evidence, f2: r.f2.evidence, f3: r.f3.evidence },
    suggestions: { e3: r.e3.suggestion, f1: r.f1.suggestion, f2: r.f2.suggestion, f3: r.f3.suggestion },
    self_deprecation_quotes: r.self_deprecation.quotes,
  };
}

/** Average several scored runs ("run twice and average"). Evidence and suggestions come from the first run. */
export function averageRubricScores(runs: RubricLlmScores[]): RubricLlmScores {
  if (!runs.length) throw new Error('no runs to average');
  const avg = (f: (x: RubricLlmScores) => number) => runs.reduce((a, x) => a + f(x), 0) / runs.length;
  const kp = runs.map((x) => x.key_point_coverage).filter((x): x is number => x != null);
  const items = Object.fromEntries((Object.keys(RUBRIC_ITEMS) as RubricKey[]).map((k) => [k, Object.fromEntries(Object.keys(RUBRIC_ITEMS[k]).map((i) => [i, avg((x) => x.items[k][i] ?? 0)]))])) as RubricLlmScores['items'];
  return {
    ...runs[0]!, items,
    llm_connection_score: avg((x) => x.llm_connection_score), llm_opening_score: avg((x) => x.llm_opening_score),
    llm_structure_score: avg((x) => x.llm_structure_score), llm_conclusion_score: avg((x) => x.llm_conclusion_score),
    self_deprecation_count: avg((x) => x.self_deprecation_count),
    key_point_coverage: kp.length ? kp.reduce((a, x) => a + x, 0) / kp.length : null,
  };
}

const SYSTEM = `You are a strict, consistent presentation examiner. Score a talk transcript with the fixed rubric below. Award points per item; use whole or half points; never exceed an item's maximum. Judge only what is in the transcript.
E3 audience connection (whole talk): address 0-2 (speaks directly to listeners: you/we/us, bạn/chúng ta/các bạn) · questions 0-2 (rhetorical or engaging questions) · story 0-3 (at least one concrete story or example) · conversational 0-3 (spoken, conversational style rather than read-aloud written text).
F1 opening (OPENING section only): hook 0-4 (question, striking fact, story, bold claim) · topic 0-3 (topic clearly stated) · roadmap 0-3 (structure previewed).
F2 structure (whole talk): points 0-3 (main points identifiable and distinct) · support 0-3 (each point has evidence, example or data) · transitions 0-2 (signposting between points) · on_topic 0-2 (stays on topic, no repetition).
F3 conclusion (CONCLUSION section only): recap 0-4 (recap of main points) · takeaway 0-4 (clear takeaway or call to action) · ending 0-2 (decisive ending: not "that's all"/"vậy thôi ạ", no new points).
self_deprecation: count sentences that apologise for the talk or oneself, undermine one's own content, or stack hedges ("I think maybe it could possibly..."). Quote them verbatim.
key_point_coverage: only if a SCRIPT is given: share (0-1) of the script's key points that were actually said; otherwise null.
Evidence: up to 3 short verbatim quotes from the transcript per rubric. Suggestion: one short sentence in the same language as the transcript.
Reply with one JSON object only:
{"e3":{"items":{"address":0,"questions":0,"story":0,"conversational":0},"evidence":[],"suggestion":""},"f1":{"items":{"hook":0,"topic":0,"roadmap":0},"evidence":[],"suggestion":""},"f2":{"items":{"points":0,"support":0,"transitions":0,"on_topic":0},"evidence":[],"suggestion":""},"f3":{"items":{"recap":0,"takeaway":0,"ending":0},"evidence":[],"suggestion":""},"self_deprecation":{"count":0,"quotes":[]},"key_point_coverage":null}`;

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function buildRubricLlmMessages(i: { lang: Lang; mode: string; segments: Segment[]; openingS: number; conclusionS: number; script?: string | null }) {
  const end = i.segments.at(-1)?.end ?? 0;
  const line = (s: Segment) => `[${mmss(s.start)}] ${s.text.trim()}`;
  const opening = i.segments.filter((s) => s.start < i.openingS).map(line).join('\n');
  const conclusion = i.segments.filter((s) => s.start >= Math.max(0, end - i.conclusionS)).map(line).join('\n');
  const user = `Language: ${i.lang === 'vi' ? 'Vietnamese' : 'English'} · Talk type: ${i.mode} · Duration: ${mmss(end)}
OPENING (first ${i.openingS} s):\n${opening || '(empty)'}\n\nCONCLUSION (last ${i.conclusionS} s):\n${conclusion || '(empty)'}\n\nFULL TRANSCRIPT:\n${i.segments.map(line).join('\n')}${i.script ? `\n\nSCRIPT prepared by the speaker:\n${i.script.slice(0, 6000)}` : ''}`;
  return [{ role: 'system' as const, content: SYSTEM }, { role: 'user' as const, content: user }];
}

export function parseRubricLlm(raw: string): RubricLlmReply {
  const s = raw.replace(/```(?:json)?/gi, ''), a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new PipelineError('RUBRIC_INVALID', true, 'no JSON object in reply');
  let obj: unknown;
  try { obj = JSON.parse(s.slice(a, b + 1)); } catch (e) { throw new PipelineError('RUBRIC_INVALID', true, `JSON parse: ${String(e)}`); }
  const r = RubricLlmSchema.safeParse(obj);
  if (!r.success) throw new PipelineError('RUBRIC_INVALID', true, r.error.issues.slice(0, 4).map((x) => `${x.path.join('.')}: ${x.message}`).join('; '));
  return r.data;
}
