import 'server-only';
import type { LlmProvider } from '@/ai/providers/llm';
import type { BodyMetrics } from '@/ai/core/body';
import type { Goal, Lang, Transcript } from '@/ai/core/types';
import { buildRubricLlmMessages, parseRubricLlm, scoreRubricReply, averageRubricScores, RUBRIC_LLM_VERSION, type RubricLlmScores } from '@/ai/core/prompts/rubric-llm';
import { buildRubricInput, GOAL_TO_MODE, type RubricMeta } from '@/ai/core/rubric-input';
import { defaultScoringConfig } from '@/scoring/default-config';
import { scoreSession } from '@/scoring/engine';
import type { Report } from '@/scoring/types';

export type RubricResult = Report & { meta: RubricMeta & { rubric_llm_version: string } };
type Usage = { input: number; cachedInput: number; output: number };

/**
 * Section 7 LLM rubric: run twice at temperature 0 in parallel and average. Runs that fail to parse are dropped;
 * if both fail, the LLM-based criteria are simply unavailable (no retry, the rest of the report still stands).
 */
export async function rubricLlm(llm: LlmProvider, i: { lang: Lang; goal: Goal; transcript: Transcript }): Promise<{ scores: RubricLlmScores | null; usage: Usage; errors: string[] }> {
  const cfg = defaultScoringConfig();
  const param = (metric: string, name: string, d: number) => {
    const c = cfg.criterionOrder.map((id) => cfg.criteria[id]!).find((x) => x.metrics.some((m) => m.id === metric));
    const v = c?.params?.[name];
    return typeof v === 'number' ? v : d;
  };
  const messages = buildRubricLlmMessages({
    lang: i.lang, mode: GOAL_TO_MODE[i.goal], segments: i.transcript.segments,
    openingS: param('llm_opening_score', 'analyze_first_s', 60), conclusionS: param('llm_conclusion_score', 'analyze_last_s', 60),
  });
  const usage: Usage = { input: 0, cachedInput: 0, output: 0 }, errors: string[] = [];
  const runs = await Promise.allSettled([0, 1].map(async () => {
    const r = await llm.complete(messages, { temperature: 0 });
    usage.input += r.inputTokens; usage.cachedInput += r.cachedInputTokens; usage.output += r.outputTokens;
    return scoreRubricReply(parseRubricLlm(r.content));
  }));
  const ok = runs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : (errors.push(String(r.reason).slice(0, 200)), [])));
  return { scores: ok.length ? averageRubricScores(ok) : null, usage, errors };
}

/** Score a session with the rubric engine (scoring/scoring_config.yaml). Pure apart from the bundled config. */
export function scoreRubric(i: { sessionId: string; goal: Goal; lang: Lang; transcript: Transcript; body: BodyMetrics | null; llm: RubricLlmScores | null; targetRangeS: [number, number] }): RubricResult {
  const cfg = defaultScoringConfig();
  const { input, meta } = buildRubricInput({ ...i, cfg, hasScript: false });
  return { ...scoreSession(input, cfg), meta: { ...meta, rubric_llm_version: RUBRIC_LLM_VERSION } };
}
