/**
 * Unified error-state model: every time-based fault (slouching, tilted, swaying, closed posture, gaze zones)
 * is a named STATE plus the INTERVALS spent in it. Metrics are `% time in state` over speaking time.
 * Rules applied in one place (Section 3):
 *   - a fault episode counts only if it lasts >= globals.min_state_duration_s (brief glances are not penalised);
 *   - ratios use speaking time (VAD) when globals.speaking_time_only and speaking intervals are given.
 * Thresholds that turn raw frames into states are read from the criterion's `state` / `params` in the YAML.
 */
import { resolveParam, resolveThreshold } from './config.ts';
import type { Evidence, Interval, ScoringConfig, ScoringInput, Threshold, YawZone } from './types.ts';

export const totalDuration = (iv: Interval[]) => iv.reduce((a, i) => a + Math.max(0, i.end - i.start), 0);

export function mergeIntervals(iv: Interval[]): Interval[] {
  const s = iv.filter((i) => i.end > i.start).map((i) => ({ ...i })).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of s) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ start: i.start, end: i.end });
  }
  return out;
}

export function intersectIntervals(a: Interval[], b: Interval[]): Interval[] {
  const A = mergeIntervals(a), B = mergeIntervals(b), out: Interval[] = [];
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    const s = Math.max(A[i]!.start, B[j]!.start), e = Math.min(A[i]!.end, B[j]!.end);
    if (e > s) out.push({ start: s, end: e });
    if (A[i]!.end < B[j]!.end) i++; else j++;
  }
  return out;
}

/** Keep only episodes lasting at least `min` seconds (applied to merged episodes on the raw timeline). */
export const filterMinDuration = (iv: Interval[], min: number) => mergeIntervals(iv).filter((i) => i.end - i.start >= min - 1e-9);

/**
 * Per-frame booleans → intervals. Frame k covers [t_k, t_{k+1}); the last frame covers one median frame step.
 */
export function framesToIntervals(frames: Array<{ t: number; on: boolean }>): Interval[] {
  const f = [...frames].sort((a, b) => a.t - b.t);
  if (!f.length) return [];
  const steps = f.slice(1).map((x, k) => x.t - f[k]!.t).filter((d) => d > 0).sort((a, b) => a - b);
  const step = steps.length ? steps[Math.floor(steps.length / 2)]! : 0;
  const out: Interval[] = [];
  f.forEach((x, k) => { if (x.on) out.push({ start: x.t, end: k + 1 < f.length ? f[k + 1]!.t : x.t + step }); });
  return mergeIntervals(out);
}

/**
 * "any" rule: a frame is in the state if ANY measure is at or beyond its threshold (absolute value, so angles
 * work in both directions). Measures that are absent (e.g. torso_lean_deg without visible hips) or whose
 * threshold is TBD are ignored.
 */
export function classifyAny(values: Record<string, number | undefined>, thresholds: Record<string, number | null>): boolean {
  return Object.entries(thresholds).some(([k, th]) => {
    const v = values[k];
    return th != null && typeof v === 'number' && Number.isFinite(v) && Math.abs(v) >= th;
  });
}

export interface StateSummary { state: string; episodes: Interval[]; time_s: number; ratio: number }

export interface StateContext { speaking: Interval[] | null; denominator: number; minDuration: number }

export function stateContext(input: Pick<ScoringInput, 'speaking' | 'duration_s'>, cfg: ScoringConfig): StateContext {
  const useVad = cfg.globals.speaking_time_only && !!input.speaking?.length;
  const speaking = useVad ? mergeIntervals(input.speaking!) : null;
  return { speaking, denominator: speaking ? totalDuration(speaking) : input.duration_s, minDuration: cfg.globals.min_state_duration_s };
}

/** Summarise one fault state: min-duration filter on the raw timeline, then intersect with speaking time. */
export function summarizeState(state: string, raw: Interval[], ctx: StateContext, applyMinDuration = true): StateSummary {
  const episodes = applyMinDuration ? filterMinDuration(raw, ctx.minDuration) : mergeIntervals(raw);
  const counted = ctx.speaking ? intersectIntervals(episodes, ctx.speaking) : episodes;
  const time_s = totalDuration(counted);
  return { state, episodes, time_s, ratio: ctx.denominator > 0 ? Math.min(1, time_s / ctx.denominator) : 0 };
}

/** Metric id → state name for the posture / body time-ratio metrics. */
export const STATE_METRICS: Record<string, string> = {
  slouch_time_ratio: 'slouching',
  tilt_time_ratio: 'tilted',
  sway_time_ratio: 'swaying',
  closed_posture_ratio: 'closed',
};

const criterionOfMetric = (cfg: ScoringConfig, metric: string) => cfg.criterionOrder.find((id) => cfg.criteria[id]!.metrics.some((m) => m.id === metric));
const ev = (iv: Interval[], note: string): Evidence[] => iv.map((i) => ({ t_start: i.start, t_end: i.end, note }));

export interface DerivedStates {
  metrics: Record<string, number>;
  evidence: Record<string, Evidence[]>;
  states: Record<string, StateSummary>;
  warnings: string[];
}

/**
 * Build fault-state timelines from the input (pre-computed states, raw posture frames, sway windows, gaze zones),
 * then derive the `% time in state` metrics for A1, A2, A3, B3, C1 and the zone shares for C2.
 */
export function deriveStateMetrics(input: ScoringInput, cfg: ScoringConfig): DerivedStates {
  const ctx = stateContext(input, cfg);
  const out: DerivedStates = { metrics: {}, evidence: {}, states: {}, warnings: [] };
  const hasTimeline = !!(input.states || input.posture_frames?.length || input.sway_windows?.length || input.gaze?.length);
  if (!hasTimeline) return out;
  if (!ctx.speaking && cfg.globals.speaking_time_only) out.warnings.push('no_vad');
  const raw: Record<string, Interval[]> = {};
  const addEvidence = (crit: string | undefined, items: Evidence[]) => { if (crit && items.length) (out.evidence[crit] ??= []).push(...items); };

  // 1) `<state>_if_any` definitions in the YAML.
  for (const id of cfg.criterionOrder) {
    const c = cfg.criteria[id]!;
    for (const [key, def] of Object.entries(c.state ?? {})) {
      const name = key.replace(/_if_any$/, '');
      if (input.states?.[name]) { raw[name] = input.states[name]!; continue; }
      if (Array.isArray(def)) {
        // Union of named sub-states (e.g. closed = arms_crossed ∪ hands_clasped_low_front ∪ ...). Overlaps count once.
        const parts = def.flatMap((s) => input.states?.[s] ?? []);
        if (def.some((s) => input.states?.[s])) raw[name] = mergeIntervals(parts);
        for (const s of def) if (input.states?.[s]) out.states[s] = summarizeState(s, input.states[s]!, ctx);
      } else if (input.posture_frames?.length) {
        const th = Object.fromEntries(Object.entries(def).map(([k, v]) => [k, resolveThreshold(v as Threshold, input.language)]));
        if (input.posture_frames.some((f) => Object.keys(th).some((k) => typeof f[k] === 'number')))
          raw[name] = framesToIntervals(input.posture_frames.map((f) => ({ t: f.t, on: classifyAny(f, th) })));
      }
    }
  }

  // Pre-computed states always win (also covers states not declared under `state:`, e.g. A3 swaying).
  for (const state of Object.values(STATE_METRICS)) if (input.states?.[state]) raw[state] = input.states[state]!;

  // 2) Sway windows (A3): a window is swaying when its periodic amplitude reaches params.sway_state_amplitude.
  if (!raw.swaying && input.sway_windows?.length) {
    const a3 = cfg.criteria[criterionOfMetric(cfg, 'sway_time_ratio') ?? ''];
    const amp = a3 ? resolveParam(a3, 'sway_state_amplitude', input.language, cfg.languages) : null;
    if (typeof amp === 'number') raw.swaying = input.sway_windows.filter((w) => w.amplitude >= amp).map(({ start, end }) => ({ start, end }));
  }

  for (const [metric, state] of Object.entries(STATE_METRICS)) {
    if (!raw[state]) continue;
    const s = summarizeState(state, raw[state]!, ctx);
    out.states[state] = s;
    out.metrics[metric] = s.ratio;
    const crit = criterionOfMetric(cfg, metric);
    if (state === 'closed') {
      const subs = (cfg.criteria[crit ?? '']?.state?.closed_if_any as string[] | undefined) ?? [];
      for (const sub of subs) if (out.states[sub]) addEvidence(crit, ev(out.states[sub]!.episodes, sub));
      if (input.states?.closed) addEvidence(crit, ev(s.episodes, 'closed'));
    } else addEvidence(crit, ev(s.episodes, state));
  }

  // 3) Gaze zones (C1, C2). Non-audience zones are fault states: episodes shorter than the minimum are glances
  //    and count as audience time. C2 shares are computed inside audience time only, from yaw zones.
  if (input.gaze?.length) {
    const c1 = criterionOfMetric(cfg, 'audience_gaze_ratio'), c2 = criterionOfMetric(cfg, 'min_zone_share');
    const zones: Record<string, Interval[]> = {};
    for (const g of input.gaze) (zones[g.zone] ??= []).push({ start: g.start, end: g.end });
    const faultSummaries: Record<string, StateSummary> = {};
    let brief: Interval[] = [];
    for (const z of ['down', 'up', 'off_frame']) {
      if (!zones[z]) continue;
      faultSummaries[z] = summarizeState(`gaze_${z}`, zones[z]!, ctx);
      const kept = faultSummaries[z]!.episodes;
      brief = brief.concat(mergeIntervals(zones[z]!).filter((i) => !kept.some((k) => k.start <= i.start && k.end >= i.end)));
      out.states[`gaze_${z}`] = faultSummaries[z]!;
    }
    const audience = summarizeState('gaze_audience_or_camera', [...(zones.audience_or_camera ?? []), ...brief], ctx, false);
    out.states.gaze_audience_or_camera = audience;
    out.metrics.audience_gaze_ratio = audience.ratio;
    out.metrics.down_gaze_ratio = faultSummaries.down?.ratio ?? 0;
    const longDown = c1 ? resolveParam(cfg.criteria[c1]!, 'long_down_glance_s', input.language, cfg.languages) : null;
    const minLong = typeof longDown === 'number' ? longDown : ctx.minDuration;
    addEvidence(c1, ev((faultSummaries.down?.episodes ?? []).filter((i) => i.end - i.start > minLong), 'looking_down'));
    addEvidence(c1, ev(faultSummaries.off_frame?.episodes ?? [], 'off_frame'));

    const yaw: Record<YawZone, Interval[]> = { left: [], center: [], right: [] };
    for (const g of input.gaze) if (g.zone === 'audience_or_camera' && g.yaw_zone) yaw[g.yaw_zone].push({ start: g.start, end: g.end });
    const yawTime = Object.fromEntries((Object.keys(yaw) as YawZone[]).map((z) => [z, totalDuration(ctx.speaking ? intersectIntervals(yaw[z], ctx.speaking) : mergeIntervals(yaw[z]))])) as Record<YawZone, number>;
    const sum = yawTime.left + yawTime.center + yawTime.right;
    if (sum > 0 && c2) {
      const shares = Object.values(yawTime).map((t) => t / sum);
      out.metrics.min_zone_share = Math.min(...shares);
      out.metrics.max_zone_share = Math.max(...shares);
    }
  }
  return out;
}
