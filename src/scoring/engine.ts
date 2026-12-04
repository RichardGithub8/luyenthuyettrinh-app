/**
 * Presentation scoring engine (Sections 4 and 9). Pure: config + input → report JSON (Section 8).
 *
 * Order of operations:
 *   1. Derive `% time in state` metrics from state timelines (explicit metric values win).
 *   2. Gates (Section 6): person detection → groups not scored; context → criteria dropped; low SNR → criteria
 *      skipped without penalty; no script → script-only metrics dropped.
 *   3. A criterion whose required param is TBD for the language is skipped. Metric scores (4.1): a metric is
 *      unavailable when a threshold or required param is TBD for the language,
 *      or the value is missing. Criterion score = renormalised weighted mean of the available metrics (4.2).
 *   4. Mode weights (4.3), then redistribution of unavailable criteria (4.4): camera-context drops go to the
 *      configured receiver, others proportionally to the scored criteria of the same group.
 *   5. Total = 100 × earned / Σ weights of scored criteria (equals Σ points when every group is scored), level,
 *      top improvements by points lost (4.5).
 */
import { resolveParam, resolveThreshold, THRESHOLD_KEYS } from './config.ts';
import { combineMetricScores, levelFor, modeCriterionWeight, scoreMetric, type Thresholds } from './metric.ts';
import { deriveStateMetrics } from './states.ts';
import type { CriterionReason, CriterionResult, GroupResult, MetricResult, Report, ScoringConfig, ScoringInput, Threshold } from './types.ts';

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

export class ScoringInputError extends Error { constructor(msg: string) { super(msg); this.name = 'ScoringInputError'; } }

export function scoreSession(input: ScoringInput, cfg: ScoringConfig): Report {
  for (const [k, list] of [['language', cfg.languages], ['mode', cfg.modes], ['context', cfg.contexts]] as const)
    if (!list.includes(input[k])) throw new ScoringInputError(`unknown ${k} "${input[k]}" (expected one of ${list.join(', ')})`);
  if (!(input.duration_s >= 0)) throw new ScoringInputError('duration_s must be a number >= 0');

  const lang = input.language, gates = input.gates ?? {}, g = cfg.gates;
  const derived = deriveStateMetrics(input, cfg);
  const values: Record<string, number | null | undefined> = { ...derived.metrics, ...(input.metrics ?? {}) };
  const warnings = new Set<string>([...(input.warnings ?? []), ...derived.warnings]);

  // ---- gates
  const gatedGroups = new Set<string>();
  if (g.min_person_detected_ratio != null && gates.person_detected_ratio != null && gates.person_detected_ratio < g.min_person_detected_ratio) {
    for (const grp of g.person_gate_groups ?? []) gatedGroups.add(grp);
    warnings.add('low_person_detection');
  }
  const lowSnr = g.high_noise_snr_db != null && gates.snr_db != null && gates.snr_db < g.high_noise_snr_db;
  if (lowSnr) warnings.add('low_snr');
  if (gates.upper_body_only) warnings.add('upper_body_only');
  if (gates.seated) warnings.add('seated');
  const droppedMetrics = new Set(gates.has_script === false ? g.no_user_script_drops_metrics ?? [] : []);

  // ---- criterion scores
  const criteria: Record<string, CriterionResult> = {};
  for (const id of cfg.criterionOrder) {
    const c = cfg.criteria[id]!;
    let reason: CriterionReason | undefined;
    if (gatedGroups.has(c.group)) reason = 'group_gate';
    else if (c.contexts && !c.contexts.includes(input.context)) reason = 'context';
    else if (input.context === 'camera' && (g.camera_context_drops ?? []).includes(id)) reason = 'context';
    else if (lowSnr && (g.low_snr_unavailable ?? []).includes(id)) reason = 'low_snr';
    else if ((c.requires ?? []).some((p) => resolveParam(c, p, lang, cfg.languages) == null)) reason = 'tbd';

    const metrics: Record<string, MetricResult> = {};
    for (const m of c.metrics) {
      const raw = values[m.id];
      const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
      const t: Thresholds = {};
      let tbd = false;
      for (const k of THRESHOLD_KEYS[m.type]) {
        const v = resolveThreshold(m[k] as Threshold, lang);
        if (v == null) tbd = true; else t[k as keyof Thresholds] = v;
      }
      if ((m.requires ?? []).some((p) => resolveParam(c, p, lang, cfg.languages) == null)) tbd = true;
      const res: MetricResult = { value, score: null, status: 'unavailable', weight: m.weight };
      if (reason) res.reason = 'criterion_unavailable';
      else if (tbd) res.reason = 'tbd';
      else if (droppedMetrics.has(m.id)) res.reason = 'no_user_script';
      else if (value == null) res.reason = 'missing';
      else { res.score = scoreMetric(m.type, value, t); res.status = 'scored'; }
      metrics[m.id] = res;
    }
    // Effective metric weights after renormalisation (shown in the report so the math is auditable).
    const score = reason ? null : combineMetricScores(Object.values(metrics));
    const wAvail = Object.values(metrics).reduce((a, m) => a + (m.status === 'scored' ? m.weight : 0), 0);
    for (const m of Object.values(metrics)) m.weight = m.status === 'scored' && wAvail > 0 ? r4(m.weight / wAvail) : 0;
    if (!reason && score == null) reason = 'all_metrics_unavailable';

    const modeW = modeCriterionWeight(c.weight, cfg.mode_group_weights[input.mode]![c.group]!, cfg.groups[c.group]!.base_weight);
    criteria[id] = {
      name: c.name, group: c.group, score, weight: 0, mode_weight: modeW, points: null, points_lost: null,
      status: reason ? 'unavailable' : 'scored', ...(reason ? { reason } : {}), metrics,
      evidence: [...(derived.evidence[id] ?? []), ...(input.evidence?.[id] ?? [])].sort((a, b) => a.t_start - b.t_start),
    };
  }

  // ---- weight redistribution (4.4)
  const eff: Record<string, number> = {};
  for (const id of cfg.criterionOrder) eff[id] = criteria[id]!.status === 'scored' ? criteria[id]!.mode_weight : 0;
  const receiver = g.camera_context_weight_to;
  for (const id of cfg.criterionOrder) {
    const cr = criteria[id]!;
    if (cr.status === 'scored' || cr.reason === 'group_gate') continue;
    const moveToReceiver = input.context === 'camera' && cr.reason === 'context' && receiver && criteria[receiver]?.status === 'scored' && criteria[receiver]!.group === cr.group;
    if (moveToReceiver) { eff[receiver!] = eff[receiver!]! + cr.mode_weight; continue; }
    const peers = cfg.criterionOrder.filter((p) => criteria[p]!.group === cr.group && criteria[p]!.status === 'scored');
    const base = peers.reduce((a, p) => a + criteria[p]!.mode_weight, 0);
    for (const p of peers) eff[p] = eff[p]! + (base > 0 ? cr.mode_weight * criteria[p]!.mode_weight / base : 0);
  }

  // ---- points, groups, total
  const groups: Record<string, GroupResult> = {};
  let earned = 0, scoredWeight = 0;
  for (const gid of cfg.groupOrder) {
    const ids = cfg.criterionOrder.filter((id) => criteria[id]!.group === gid);
    const scored = ids.filter((id) => criteria[id]!.status === 'scored');
    let pts = 0;
    for (const id of scored) {
      const cr = criteria[id]!;
      cr.weight = eff[id]!;
      const p = (cr.weight * cr.score!) / 10;
      cr.points = p; cr.points_lost = cr.weight - p;
      pts += p; earned += p; scoredWeight += cr.weight;
    }
    const max = cfg.mode_group_weights[input.mode]![gid]!;
    groups[gid] = { name: cfg.groups[gid]!.name, points: scored.length ? r2(pts) : null, max: r2(max), status: scored.length ? 'scored' : 'not_scored' };
  }
  // A group with mode weight 0 contributes nothing; it is not a reason to flag the report as partial.
  const partial = cfg.groupOrder.some((gid) => groups[gid]!.status === 'not_scored' && groups[gid]!.max > 0);
  const total = scoredWeight > 0 ? (100 * earned) / scoredWeight : null;

  const top_improvements = cfg.criterionOrder
    .filter((id) => criteria[id]!.status === 'scored' && criteria[id]!.points_lost! > 1e-9)
    .sort((a, b) => criteria[b]!.points_lost! - criteria[a]!.points_lost!)
    .slice(0, cfg.report.top_improvements)
    .map((id) => ({ criterion: id, points_lost: r2(criteria[id]!.points_lost!) }));

  for (const cr of Object.values(criteria)) {
    cr.weight = r4(cr.weight); cr.mode_weight = r4(cr.mode_weight);
    if (cr.score != null) cr.score = r2(cr.score);
    if (cr.points != null) cr.points = r2(cr.points);
    if (cr.points_lost != null) cr.points_lost = r2(cr.points_lost);
    for (const m of Object.values(cr.metrics)) if (m.score != null) m.score = r2(m.score);
  }

  return {
    session_id: input.session_id, rubric_version: cfg.version, language: lang, mode: input.mode, context: input.context,
    duration_s: input.duration_s, partial, warnings: [...warnings],
    total: total == null ? null : r2(total), level: total == null ? null : levelFor(r2(total), cfg.report.levels),
    groups, criteria, top_improvements,
  };
}
