/**
 * Presentation scoring engine. Spec: scoring/presentation_scoring_rubric.md · numbers: scoring/scoring_config.yaml.
 * Pure modules (no file access) so they run in the browser, server and tests. Use `loadConfigFile` (load.ts) on Node.
 */
export { parseConfig, validateConfig, resolveThreshold, resolveParam, ConfigError } from './config.ts';
export { scoreMetric, combineMetricScores, modeCriterionWeight, levelFor } from './metric.ts';
export { deriveStateMetrics, summarizeState, framesToIntervals, classifyAny, filterMinDuration, mergeIntervals, intersectIntervals, STATE_METRICS } from './states.ts';
export { scoreSession, ScoringInputError } from './engine.ts';
export { runBatch, toCsv, batchColumns } from './csv.ts';
export type * from './types.ts';
