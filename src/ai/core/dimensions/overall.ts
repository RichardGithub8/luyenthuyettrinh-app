/** Overall score and the Overview (summary, top-3 strengths, top-3 improvements) from the four dimensions. Pure. */
import { DIMENSION_WEIGHTS, MIN_DIMENSIONS_FOR_OVERALL } from './config.ts';
import { DIMENSION_KEYS, type DimensionKey, type DimensionResult, type Finding } from './types.ts';

export interface OverallResult {
  score: number | null;
  status: 'ok' | 'partial' | 'unavailable';
  /** Dimensions included in the score and their renormalised weights (sum 1). */
  weights: Partial<Record<DimensionKey, number>>;
  reason: string | null;
}

export function overallScore(dims: Record<DimensionKey, DimensionResult>, weights = DIMENSION_WEIGHTS): OverallResult {
  const avail = DIMENSION_KEYS.filter((k) => dims[k].status !== 'unavailable' && dims[k].score != null && weights[k] > 0);
  if (dims.content.status === 'unavailable' || avail.length < MIN_DIMENSIONS_FOR_OVERALL) {
    return { score: null, status: 'unavailable', weights: {}, reason: dims.content.status === 'unavailable' ? 'content_unavailable' : 'too_few_dimensions' };
  }
  const total = avail.reduce((a, k) => a + weights[k], 0);
  const w = Object.fromEntries(avail.map((k) => [k, Math.round((weights[k] / total) * 1000) / 1000])) as Partial<Record<DimensionKey, number>>;
  const score = Math.round(avail.reduce((a, k) => a + dims[k].score! * weights[k], 0) / total);
  const partial = avail.length < DIMENSION_KEYS.length || avail.some((k) => dims[k].status === 'partial');
  return { score, status: partial ? 'partial' : 'ok', weights: w, reason: avail.length < DIMENSION_KEYS.length ? `missing:${DIMENSION_KEYS.filter((k) => !avail.includes(k)).join(',')}` : null };
}

export type OverviewImprovement = Finding & { dimension: DimensionKey };
export interface Overview { summary: string; strengths: string[]; improvements: OverviewImprovement[] }

/**
 * Top improvements: the most severe finding of each dimension, weakest dimension first, then the next most severe
 * findings overall. At most one per dimension until every dimension with findings has one, so the list is not
 * three variations of the same problem.
 */
export function buildOverview(dims: Record<DimensionKey, DimensionResult>, i: { summary: string; strengths: string[] }, n = 3): Overview {
  const ranked = DIMENSION_KEYS.filter((k) => dims[k].improvements.length)
    .sort((a, b) => (dims[a].score ?? 101) - (dims[b].score ?? 101));
  const picked: OverviewImprovement[] = [];
  for (const k of ranked) if (picked.length < n) picked.push({ ...dims[k].improvements[0]!, dimension: k });
  if (picked.length < n) {
    const rest = ranked.flatMap((k) => dims[k].improvements.slice(1).map((f) => ({ ...f, dimension: k }))).sort((a, b) => b.severity - a.severity);
    picked.push(...rest.slice(0, n - picked.length));
  }
  const strengths = [...i.strengths.filter(Boolean)];
  for (const k of DIMENSION_KEYS) for (const s of dims[k].strengths) if (strengths.length < n && !strengths.includes(s)) strengths.push(s);
  return { summary: i.summary, strengths: strengths.slice(0, n), improvements: picked };
}
