/**
 * Metric and criterion scoring (Sections 4.1 and 4.2). Pure functions, no config access.
 */
import type { MetricType } from './types.ts';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** a/b with a zero denominator treated as a step (the bad and good edges coincide). */
const ratio = (a: number, b: number) => (b === 0 ? (a >= 0 ? 1 : 0) : a / b);

export interface Thresholds { good?: number; bad?: number; good_min?: number; good_max?: number; bad_min?: number; bad_max?: number }

/** Score one raw value on 0-10 (Section 4.1). */
export function scoreMetric(type: MetricType, x: number, t: Thresholds): number {
  if (!Number.isFinite(x)) throw new RangeError(`metric value must be finite, got ${x}`);
  switch (type) {
    case 'lower_better': return 10 * clamp01((t.bad! - x) / (t.bad! - t.good!));
    case 'higher_better': return 10 * clamp01((x - t.bad!) / (t.good! - t.bad!));
    case 'range': {
      if (x >= t.good_min! && x <= t.good_max!) return 10;
      if (x < t.good_min!) return 10 * clamp01(ratio(x - t.bad_min!, t.good_min! - t.bad_min!));
      return 10 * clamp01(ratio(t.bad_max! - x, t.bad_max! - t.good_max!));
    }
  }
}

/**
 * Weighted mean of the available metric scores, renormalising their weights to sum to 1 (Section 4.2).
 * Returns null when no metric is available.
 */
export function combineMetricScores(parts: Array<{ score: number | null; weight: number }>): number | null {
  const ok = parts.filter((p): p is { score: number; weight: number } => p.score != null && p.weight > 0);
  const w = ok.reduce((a, p) => a + p.weight, 0);
  return w > 0 ? ok.reduce((a, p) => a + p.score * p.weight, 0) / w : null;
}

/** Mode-scaled criterion weight (Section 4.3). */
export const modeCriterionWeight = (criterionWeight: number, modeGroupWeight: number, groupBaseWeight: number) =>
  (criterionWeight * modeGroupWeight) / groupBaseWeight;

/** Level label from a total, using the config's `report.levels` (highest threshold first; below all = needs_work). */
export function levelFor(total: number, levels: Record<string, number>): string {
  for (const [name, min] of Object.entries(levels).sort((a, b) => b[1] - a[1])) if (total >= min) return name;
  return 'needs_work';
}
