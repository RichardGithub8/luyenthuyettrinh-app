import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse, stringify } from 'yaml';
import { parseConfig, validateConfig, resolveThreshold, ConfigError } from '../src/scoring/config.ts';
import { scoreMetric, combineMetricScores, modeCriterionWeight, levelFor } from '../src/scoring/metric.ts';
import { classifyAny, filterMinDuration, framesToIntervals, intersectIntervals, mergeIntervals, summarizeState, deriveStateMetrics } from '../src/scoring/states.ts';
import { scoreSession, ScoringInputError } from '../src/scoring/engine.ts';
import { runBatch, toCsv, batchColumns, csvCell } from '../src/scoring/csv.ts';
import type { ScoringConfig, ScoringInput } from '../src/scoring/types.ts';

const CONFIG_PATH = 'scoring/scoring_config.yaml';
const YAML_TEXT = fs.readFileSync(CONFIG_PATH, 'utf8');
const cfg = parseConfig(YAML_TEXT);
const near = (a: number | null, b: number, eps = 0.011) => assert.ok(a != null && Math.abs(a - b) <= eps, `expected ≈${b}, got ${a}`);

/** Config variant: edit the raw YAML object, re-serialise, parse (goes through validation like a real YAML edit). */
const variant = (edit: (raw: any) => void): ScoringConfig => { const raw = parse(YAML_TEXT); edit(raw); return parseConfig(stringify(raw)); };
const issuesOf = (edit: (raw: any) => void): string[] => { try { variant(edit); return []; } catch (e) { assert.ok(e instanceof ConfigError); return e.issues; } };

/** A value that scores 10 for every metric (TBD thresholds get an arbitrary value; they must be skipped anyway). */
function perfectMetrics(c: ScoringConfig, lang: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of c.criterionOrder) for (const m of c.criteria[id]!.metrics) {
    const r = (k: 'good' | 'good_min' | 'good_max') => resolveThreshold(m[k], lang);
    out[m.id] = m.type === 'range' ? ((r('good_min') ?? 0) + (r('good_max') ?? 1)) / 2 : r('good') ?? 0.5;
  }
  return out;
}
const input = (o: Partial<ScoringInput> = {}): ScoringInput => ({
  session_id: 's1', language: 'en', mode: 'presentation', context: 'audience', duration_s: 120,
  gates: { person_detected_ratio: 0.95, snr_db: 30, has_script: true }, metrics: perfectMetrics(cfg, o.language ?? 'en'), ...o,
});

// ------------------------------------------------------------------ config
describe('config', () => {
  test('real YAML is valid: 22 criteria, sums to 100, metric weights sum to 1', () => {
    assert.deepEqual(validateConfig(cfg), []);
    assert.equal(cfg.criterionOrder.length, 22);
    assert.equal(Object.values(cfg.criteria).reduce((a, c) => a + c.weight, 0), 100);
    for (const g of cfg.groupOrder) assert.equal(cfg.criterionOrder.filter((id) => cfg.criteria[id]!.group === g).reduce((a, id) => a + cfg.criteria[id]!.weight, 0), cfg.groups[g]!.base_weight);
    for (const c of Object.values(cfg.criteria)) near(c.metrics.reduce((a, m) => a + m.weight, 0), 1, 1e-9);
  });

  test('every mode normalises to 100 at criterion level', () => {
    for (const mode of cfg.modes) {
      const sum = cfg.criterionOrder.reduce((a, id) => { const c = cfg.criteria[id]!; return a + modeCriterionWeight(c.weight, cfg.mode_group_weights[mode]![c.group]!, cfg.groups[c.group]!.base_weight); }, 0);
      near(sum, 100, 1e-9);
    }
  });

  test('TBD thresholds parse as unavailable; per-language maps resolve per language', () => {
    const d3 = cfg.criteria.D3!.metrics[0]!;
    assert.equal(resolveThreshold(d3.good, 'en'), 3.0);
    assert.equal(resolveThreshold(d3.good, 'vi'), null);
    assert.equal(resolveThreshold(cfg.criteria.B2!.metrics[1]!.good, 'en'), null);
    assert.equal(resolveThreshold('TBD', 'en'), null);
    assert.equal(resolveThreshold(undefined, 'en'), null);
  });

  test('validation catches broken edits', () => {
    assert.match(issuesOf((r) => { r.criteria.A2.metrics[0].weight = 0.8; }).join('\n'), /A2: metric weights sum to 1\.1/);
    assert.match(issuesOf((r) => { r.mode_group_weights.pitching.E_presence = 25; }).join('\n'), /pitching sums to 105/);
    assert.match(issuesOf((r) => { r.criteria.A1.weight = 6; }).join('\n'), /A_posture: criterion weights sum to 16/);
    assert.match(issuesOf((r) => { r.criteria.D2.metrics[0].good = 9; }).join('\n'), /lower_better needs good < bad/);
    assert.match(issuesOf((r) => { r.criteria.B1.metrics[0].good_min = 0.8; }).join('\n'), /range needs bad_min <= good_min < good_max <= bad_max/);
    assert.match(issuesOf((r) => { r.criteria.A1.group = 'Z'; }).join('\n'), /unknown group "Z"/);
    assert.match(issuesOf((r) => { r.criteria.D3.metrics[0].good = { en: 3 }; }).join('\n'), /no value for language "vi"/);
    assert.match(issuesOf((r) => { r.criteria.C1.metrics[0].type = 'bigger'; }).join('\n'), /unknown type/);
    assert.match(issuesOf((r) => { r.gates.camera_context_weight_to = 'D1'; }).join('\n'), /same group/);
    assert.match(issuesOf((r) => { delete r.mode_group_weights.debating; }).join('\n'), /missing mode "debating"/);
    assert.match(issuesOf((r) => { r.criteria.D1.metrics[0].requires = ['nope']; }).join('\n'), /requires unknown param/);
  });

  test('ConfigError lists every issue at once', () => {
    const issues = issuesOf((r) => { r.criteria.A2.metrics[0].weight = 0.8; r.mode_group_weights.pitching.E_presence = 25; });
    assert.ok(issues.length >= 2);
  });
});

// ------------------------------------------------------------------ metric math (4.1, 4.2)
describe('metric scoring', () => {
  test('lower_better', () => {
    const t = { good: 0.05, bad: 0.30 };
    assert.equal(scoreMetric('lower_better', 0, t), 10);
    assert.equal(scoreMetric('lower_better', 0.05, t), 10);
    near(scoreMetric('lower_better', 0.175, t), 5);
    assert.equal(scoreMetric('lower_better', 0.30, t), 0);
    assert.equal(scoreMetric('lower_better', 2, t), 0);
  });
  test('higher_better', () => {
    const t = { good: 0.70, bad: 0.40 };
    assert.equal(scoreMetric('higher_better', 0.9, t), 10);
    near(scoreMetric('higher_better', 0.55, t), 5);
    assert.equal(scoreMetric('higher_better', 0.40, t), 0);
    assert.equal(scoreMetric('higher_better', -1, t), 0);
  });
  test('range: both sides and edges', () => {
    const t = { good_min: 0.30, good_max: 0.70, bad_min: 0.10, bad_max: 0.90 };
    assert.equal(scoreMetric('range', 0.30, t), 10);
    assert.equal(scoreMetric('range', 0.70, t), 10);
    near(scoreMetric('range', 0.20, t), 5);
    near(scoreMetric('range', 0.80, t), 5);
    assert.equal(scoreMetric('range', 0.05, t), 0);
    assert.equal(scoreMetric('range', 0.95, t), 0);
  });
  test('range with bad_min == good_min is a step (smile_ratio has bad_min 0, still continuous)', () => {
    assert.equal(scoreMetric('range', 0.05, { good_min: 0.1, good_max: 0.4, bad_min: 0.1, bad_max: 0.7 }), 0);
    near(scoreMetric('range', 0.05, { good_min: 0.1, good_max: 0.4, bad_min: 0, bad_max: 0.7 }), 5);
  });
  test('non-finite values are rejected', () => assert.throws(() => scoreMetric('lower_better', NaN, { good: 0, bad: 1 }), RangeError));
  test('criterion score renormalises over available metrics', () => {
    near(combineMetricScores([{ score: 10, weight: 0.4 }, { score: null, weight: 0.4 }, { score: 4, weight: 0.2 }]), 8, 1e-9);
    assert.equal(combineMetricScores([{ score: null, weight: 1 }]), null);
  });
  test('levels use config thresholds; boundaries inclusive', () => {
    const lv = cfg.report.levels;
    assert.equal(levelFor(85, lv), 'excellent');
    assert.equal(levelFor(84.99, lv), 'good');
    assert.equal(levelFor(70, lv), 'good');
    assert.equal(levelFor(50, lv), 'fair');
    assert.equal(levelFor(49.99, lv), 'needs_work');
  });
});

// ------------------------------------------------------------------ error-state model
describe('error states (% time in state)', () => {
  const ctx = { speaking: null, denominator: 100, minDuration: 2 };
  test('interval helpers', () => {
    assert.deepEqual(mergeIntervals([{ start: 5, end: 8 }, { start: 0, end: 2 }, { start: 7, end: 9 }]), [{ start: 0, end: 2 }, { start: 5, end: 9 }]);
    assert.deepEqual(intersectIntervals([{ start: 0, end: 10 }], [{ start: 2, end: 4 }, { start: 8, end: 12 }]), [{ start: 2, end: 4 }, { start: 8, end: 10 }]);
    assert.deepEqual(filterMinDuration([{ start: 0, end: 1.5 }, { start: 3, end: 6 }], 2), [{ start: 3, end: 6 }]);
    assert.deepEqual(filterMinDuration([{ start: 0, end: 1 }, { start: 1, end: 2.5 }], 2), [{ start: 0, end: 2.5 }]); // adjacent pieces merge first
  });
  test('frames → intervals (frame covers until the next frame; last frame = median step)', () => {
    const f = [0, 0.5, 1, 1.5, 2, 2.5].map((t) => ({ t, on: t >= 1 }));
    assert.deepEqual(framesToIntervals(f), [{ start: 1, end: 3 }]);
  });
  test('classifyAny: any measure at/over threshold, abs value, absent or TBD ignored', () => {
    const th = { neck_ratio_drop: 0.2, shoulder_width_shrink: 0.1, torso_lean_deg: 15 };
    assert.equal(classifyAny({ neck_ratio_drop: 0.05, shoulder_width_shrink: 0.12 }, th), true);
    assert.equal(classifyAny({ neck_ratio_drop: 0.05, shoulder_width_shrink: 0.02 }, th), false); // no hips → torso ignored
    assert.equal(classifyAny({ torso_lean_deg: -16 }, th), true);
    assert.equal(classifyAny({ torso_lean_deg: 30 }, { torso_lean_deg: null }), false);
  });
  test('min state duration drops brief episodes before the ratio', () => {
    const s = summarizeState('slouching', [{ start: 0, end: 1.9 }, { start: 10, end: 20 }], ctx);
    assert.equal(s.time_s, 10);
    assert.equal(s.ratio, 0.1);
  });
  test('ratio is over speaking time only when VAD is given', () => {
    const s = summarizeState('tilted', [{ start: 0, end: 20 }], { speaking: [{ start: 0, end: 10 }, { start: 30, end: 40 }], denominator: 20, minDuration: 2 });
    assert.equal(s.time_s, 10);
    assert.equal(s.ratio, 0.5);
  });

  const base = { session_id: 'x', language: 'en', mode: 'presentation', context: 'audience', duration_s: 60 } as const;
  test('A1 slouching from posture frames with YAML thresholds', () => {
    const frames = Array.from({ length: 120 }, (_, k) => ({ t: k * 0.5, neck_ratio_drop: k >= 20 && k < 32 ? 0.25 : 0.05 })); // 6 s slouch
    const d = deriveStateMetrics({ ...base, posture_frames: frames }, cfg);
    near(d.metrics.slouch_time_ratio!, 0.1, 1e-9);
    assert.deepEqual(d.evidence.A1, [{ t_start: 10, t_end: 16, note: 'slouching' }]);
  });
  test('A2 tilted: brief head tilt (< 2 s) is not penalised', () => {
    const frames = Array.from({ length: 120 }, (_, k) => ({ t: k * 0.5, shoulder_tilt_deg: 2, head_roll_deg: k >= 10 && k < 13 ? 20 : 2 })); // 1.5 s
    assert.equal(deriveStateMetrics({ ...base, posture_frames: frames }, cfg).metrics.tilt_time_ratio, 0);
  });
  test('A3 sway from windows uses params.sway_state_amplitude', () => {
    const w = Array.from({ length: 15 }, (_, k) => ({ start: k * 4, end: k * 4 + 4, amplitude: k < 3 ? 0.25 : 0.1 }));
    near(deriveStateMetrics({ ...base, sway_windows: w }, cfg).metrics.sway_time_ratio!, 0.2, 1e-9);
    const loose = variant((r) => { r.criteria.A3.params.sway_state_amplitude = 0.3; });
    assert.equal(deriveStateMetrics({ ...base, sway_windows: w }, loose).metrics.sway_time_ratio, 0);
  });
  test('precomputed states win (incl. A3 swaying, which has no `state:` block)', () => {
    const d = deriveStateMetrics({ ...base, states: { swaying: [{ start: 0, end: 12 }], slouching: [{ start: 0, end: 6 }] } }, cfg);
    assert.equal(d.metrics.sway_time_ratio, 0.2);
    assert.equal(d.metrics.slouch_time_ratio, 0.1);
  });
  test('B3 closed = union of closed_if_any sub-states, overlap counted once', () => {
    const d = deriveStateMetrics({ ...base, states: { arms_crossed: [{ start: 0, end: 10 }], hands_clasped_low_front: [{ start: 5, end: 15 }] } }, cfg);
    near(d.metrics.closed_posture_ratio!, 0.25, 1e-9);
    assert.deepEqual(d.evidence.B3!.map((e) => e.note).sort(), ['arms_crossed', 'hands_clasped_low_front']);
  });
  test('C1 gaze: short down glance counts as audience time; long down glance becomes evidence', () => {
    const gaze = [
      { start: 0, end: 20, zone: 'audience_or_camera' as const }, { start: 20, end: 21, zone: 'down' as const },
      { start: 21, end: 40, zone: 'audience_or_camera' as const }, { start: 40, end: 52, zone: 'down' as const }, { start: 52, end: 60, zone: 'audience_or_camera' as const },
    ];
    const d = deriveStateMetrics({ ...base, gaze }, cfg);
    near(d.metrics.down_gaze_ratio!, 0.2, 1e-9);
    near(d.metrics.audience_gaze_ratio!, 0.8, 1e-9);
    assert.deepEqual(d.evidence.C1, [{ t_start: 40, t_end: 52, note: 'looking_down' }]);
  });
  test('C2 zone shares are computed inside audience time from yaw zones', () => {
    const gaze = [
      { start: 0, end: 30, zone: 'audience_or_camera' as const, yaw_zone: 'center' as const },
      { start: 30, end: 40, zone: 'audience_or_camera' as const, yaw_zone: 'left' as const },
      { start: 40, end: 50, zone: 'down' as const },
      { start: 50, end: 60, zone: 'audience_or_camera' as const, yaw_zone: 'right' as const },
    ];
    const d = deriveStateMetrics({ ...base, gaze }, cfg);
    near(d.metrics.min_zone_share!, 0.2, 1e-9);
    near(d.metrics.max_zone_share!, 0.6, 1e-9);
  });
  test('without VAD, ratios use duration_s and a no_vad warning is raised', () => {
    assert.deepEqual(deriveStateMetrics({ ...base, states: { slouching: [{ start: 0, end: 6 }] } }, cfg).warnings, ['no_vad']);
  });
  test('explicit metric values win over state-derived values', () => {
    const r = scoreSession(input({ states: { slouching: [{ start: 0, end: 60 }] }, metrics: { ...perfectMetrics(cfg, 'en'), slouch_time_ratio: 0 } }), cfg);
    assert.equal(r.criteria.A1!.score, 10);
  });
});

// ------------------------------------------------------------------ engine
describe('engine', () => {
  test('perfect inputs score 100 in every mode and context', () => {
    for (const mode of cfg.modes) for (const context of cfg.contexts) {
      const r = scoreSession(input({ mode, context }), cfg);
      assert.equal(r.total, 100, `${mode}/${context}`);
      assert.equal(r.level, 'excellent');
      assert.equal(r.partial, false);
      assert.deepEqual(r.top_improvements, []);
      near(Object.values(r.criteria).reduce((a, c) => a + c.weight, 0), 100, 0.01);
    }
  });

  test('report shape follows Section 8', () => {
    const r = scoreSession(input(), cfg);
    for (const k of ['session_id', 'rubric_version', 'language', 'mode', 'context', 'duration_s', 'partial', 'warnings', 'total', 'level', 'groups', 'criteria', 'top_improvements']) assert.ok(k in r, k);
    assert.equal(r.rubric_version, cfg.version);
    assert.deepEqual(Object.keys(r.groups), cfg.groupOrder);
    assert.deepEqual(Object.keys(r.criteria), cfg.criterionOrder);
    const a1 = r.criteria.A1!;
    for (const k of ['score', 'weight', 'points', 'status', 'metrics', 'evidence']) assert.ok(k in a1, k);
    assert.deepEqual(Object.keys(a1.metrics.slouch_time_ratio!).sort(), ['score', 'status', 'value', 'weight']);
  });

  test('mode weights (4.3): pitching doubles E, halves A', () => {
    const r = scoreSession(input({ mode: 'pitching' }), cfg);
    assert.equal(r.criteria.E1!.weight, 8);
    near(r.criteria.A1!.weight, 5 * 10 / 15, 1e-4);
    assert.equal(r.groups.E_presence!.max, 20);
  });

  test('top improvements: largest points lost first, count from config', () => {
    const r = scoreSession(input({ metrics: { ...perfectMetrics(cfg, 'en'), fillers_per_min: 8, audience_gaze_ratio: 0.4, down_gaze_ratio: 0.4, slouch_time_ratio: 0.175 } }), cfg);
    assert.deepEqual(r.top_improvements.map((t) => t.criterion), ['C1', 'D2', 'A1']);
    assert.equal(r.top_improvements[0]!.points_lost, 7);
    assert.equal(r.top_improvements[1]!.points_lost, 6);
    assert.equal(r.top_improvements[2]!.points_lost, 2.5);
    near(r.total!, 100 - 7 - 6 - 2.5);
    const two = variant((raw) => { raw.report.top_improvements = 2; });
    assert.equal(scoreSession(input({ metrics: { ...perfectMetrics(cfg, 'en'), fillers_per_min: 8, slouch_time_ratio: 0.3 } }), two).top_improvements.length, 2);
  });

  test('points_i and lost_i add up to the criterion weight', () => {
    const r = scoreSession(input({ metrics: { ...perfectMetrics(cfg, 'en'), fillers_per_min: 5.5 } }), cfg);
    const d2 = r.criteria.D2!;
    assert.equal(d2.score, 5);
    assert.equal(d2.points, 3);
    assert.equal(d2.points_lost, 3);
  });

  test('missing metric: renormalised inside the criterion', () => {
    const m = perfectMetrics(cfg, 'en'); delete m.gesture_variety; m.gesture_speech_sync = 0.15; // B1: ratio 10 (0.5), sync 0 (0.3)
    const b1 = scoreSession(input({ metrics: m }), cfg).criteria.B1!;
    near(b1.score!, 10 * 0.5 / 0.8);
    assert.equal(b1.metrics.gesture_variety!.reason, 'missing');
    near(b1.metrics.active_gesture_ratio!.weight, 0.625, 1e-4);
  });

  test('criterion unavailable → weight goes proportionally to the same group', () => {
    const m = perfectMetrics(cfg, 'en'); delete m.fidget_events_per_min; // B4 (4) unavailable; B1 7, B2 5, B3 4 share it
    const r = scoreSession(input({ metrics: m }), cfg);
    assert.equal(r.criteria.B4!.status, 'unavailable');
    assert.equal(r.criteria.B4!.reason, 'all_metrics_unavailable');
    near(r.criteria.B1!.weight, 7 + 4 * 7 / 16, 1e-4);
    near(r.criteria.B3!.weight, 4 + 4 * 4 / 16, 1e-4);
    assert.equal(r.groups.B_body_language!.points, 20);
    assert.equal(r.total, 100);
    assert.equal(r.partial, false);
  });

  test('camera context: C2 dropped, its weight goes to C1 (7 → 11)', () => {
    const r = scoreSession(input({ context: 'camera' }), cfg);
    assert.equal(r.criteria.C2!.status, 'unavailable');
    assert.equal(r.criteria.C2!.reason, 'context');
    assert.equal(r.criteria.C1!.weight, 11);
    assert.equal(r.criteria.C3!.weight, 4);
    const audience = scoreSession(input({ context: 'audience' }), cfg);
    assert.equal(audience.criteria.C1!.weight, 7);
    assert.equal(audience.criteria.C2!.status, 'scored');
  });

  test('camera context with C1 unavailable: C2 weight falls back to proportional', () => {
    const m = perfectMetrics(cfg, 'en'); delete m.audience_gaze_ratio; delete m.down_gaze_ratio;
    const r = scoreSession(input({ context: 'camera', metrics: m }), cfg);
    assert.equal(r.criteria.C3!.weight, 15);
  });

  test('person gate: A, B, C not scored, report partial, total rescaled over scored weights', () => {
    const m = { ...perfectMetrics(cfg, 'en'), fillers_per_min: 8 }; // D2 loses 6 of the 50 remaining points
    const r = scoreSession(input({ metrics: m, gates: { person_detected_ratio: 0.5, snr_db: 30, has_script: true } }), cfg);
    for (const g of ['A_posture', 'B_body_language', 'C_eye_contact']) { assert.equal(r.groups[g]!.status, 'not_scored'); assert.equal(r.groups[g]!.points, null); }
    assert.equal(r.criteria.A1!.reason, 'group_gate');
    assert.equal(r.partial, true);
    assert.ok(r.warnings.includes('low_person_detection'));
    near(r.total!, 100 * 44 / 50);
  });

  test('person gate exactly at the minimum still scores', () => {
    assert.equal(scoreSession(input({ gates: { person_detected_ratio: 0.70, snr_db: 30 } }), cfg).partial, false);
  });

  test('low SNR: D5 skipped without penalty, warning raised', () => {
    const m = { ...perfectMetrics(cfg, 'en'), asr_confidence_mean: 0.5 };
    const r = scoreSession(input({ metrics: m, gates: { person_detected_ratio: 1, snr_db: 10, has_script: true } }), cfg);
    assert.equal(r.criteria.D5!.status, 'unavailable');
    assert.equal(r.criteria.D5!.reason, 'low_snr');
    assert.ok(r.warnings.includes('low_snr'));
    assert.equal(r.total, 100);
  });

  test('no script: key_point_coverage dropped even if a value is supplied', () => {
    const m = { ...perfectMetrics(cfg, 'en'), key_point_coverage: 0 };
    const r = scoreSession(input({ metrics: m, gates: { person_detected_ratio: 1, snr_db: 30, has_script: false } }), cfg);
    assert.equal(r.criteria.F2!.metrics.key_point_coverage!.reason, 'no_user_script');
    assert.equal(r.criteria.F2!.score, 10);
  });

  test('upper body / seated only add warnings (they change measurement, not scoring)', () => {
    const r = scoreSession(input({ gates: { person_detected_ratio: 1, snr_db: 30, upper_body_only: true, seated: true } }), cfg);
    assert.ok(r.warnings.includes('upper_body_only') && r.warnings.includes('seated'));
    assert.equal(r.total, 100);
  });

  test('nothing measurable → total and level are null, everything not scored', () => {
    const r = scoreSession(input({ metrics: {} }), cfg);
    assert.equal(r.total, null);
    assert.equal(r.level, null);
    assert.equal(r.partial, true);
  });

  test('a whole group with no data is not scored and the total is rescaled', () => {
    const m = perfectMetrics(cfg, 'en');
    for (const id of ['llm_opening_score', 'llm_structure_score', 'key_point_coverage', 'llm_conclusion_score', 'duration_deviation']) delete m[id];
    const r = scoreSession(input({ metrics: m }), cfg);
    assert.equal(r.groups.F_content!.status, 'not_scored');
    assert.equal(r.partial, true);
    assert.equal(r.total, 100);
  });

  test('unknown mode / language / context throw', () => {
    assert.throws(() => scoreSession(input({ mode: 'karaoke' }), cfg), ScoringInputError);
    assert.throws(() => scoreSession(input({ language: 'fr' }), cfg), ScoringInputError);
    assert.throws(() => scoreSession(input({ context: 'stage' }), cfg), ScoringInputError);
  });

  test('NaN / Infinity / null metric values are treated as missing', () => {
    const r = scoreSession(input({ metrics: { ...perfectMetrics(cfg, 'en'), fillers_per_min: NaN, rate_drift: Infinity, smile_ratio: null } }), cfg);
    assert.equal(r.criteria.D2!.status, 'unavailable');
    assert.equal(r.criteria.D1!.metrics.rate_drift!.reason, 'missing');
    assert.equal(r.criteria.B2!.metrics.smile_ratio!.reason, 'missing');
  });

  test('state timelines flow through to scores and evidence', () => {
    const m = perfectMetrics(cfg, 'en'); delete m.slouch_time_ratio;
    const r = scoreSession(input({ metrics: m, duration_s: 100, speaking: [{ start: 0, end: 100 }], states: { slouching: [{ start: 10, end: 27.5 }] } }), cfg);
    assert.equal(r.criteria.A1!.metrics.slouch_time_ratio!.value, 0.175);
    assert.equal(r.criteria.A1!.score, 5);
    assert.deepEqual(r.criteria.A1!.evidence, [{ t_start: 10, t_end: 27.5, note: 'slouching' }]);
  });
});

// ------------------------------------------------------------------ TBD handling
describe('TBD thresholds', () => {
  test('B2 expression_variability (TBD for all languages) is skipped; smile and frown renormalise 2:1', () => {
    const m = { ...perfectMetrics(cfg, 'en'), expression_variability: 999, frown_ratio: 0.30 };
    const b2 = scoreSession(input({ metrics: m }), cfg).criteria.B2!;
    assert.equal(b2.metrics.expression_variability!.reason, 'tbd');
    assert.equal(b2.metrics.expression_variability!.value, 999); // raw value kept for tuning
    near(b2.score!, 10 * 2 / 3);
  });

  test('E1 voice_tremor TBD: skipped, other metrics renormalised', () => {
    const e1 = scoreSession(input(), cfg).criteria.E1!;
    assert.equal(e1.metrics.voice_tremor!.reason, 'tbd');
    near(e1.metrics.energy_retention!.weight, 0.625, 1e-4);
    assert.equal(e1.score, 10);
  });

  test('D3 pitch: scored in English, skipped in Vietnamese', () => {
    const m = (lang: string) => ({ ...perfectMetrics(cfg, lang), phrase_pitch_std_semitones: 1.5, emphasis_alignment: 0.5 });
    near(scoreSession(input({ language: 'en', metrics: m('en') }), cfg).criteria.D3!.score!, 3);
    const vi = scoreSession(input({ language: 'vi', metrics: m('vi') }), cfg).criteria.D3!;
    assert.equal(vi.metrics.phrase_pitch_std_semitones!.reason, 'tbd');
    assert.equal(vi.score, 10);
  });

  test('D1 is skipped as a whole in Vietnamese while acceptable_rate.vi is TBD; weight stays in group D', () => {
    const m = { ...perfectMetrics(cfg, 'vi'), windows_in_range_ratio: 1, rate_drift: 0 };
    const r = scoreSession(input({ language: 'vi', metrics: m }), cfg);
    const d1 = r.criteria.D1!;
    assert.equal(d1.status, 'unavailable');
    assert.equal(d1.reason, 'tbd');
    assert.equal(d1.score, null);
    assert.equal(d1.metrics.rate_drift!.value, 0); // raw value kept for tuning
    near(r.criteria.D2!.weight, 6 + 5 * 6 / 20, 1e-4);
    near(['D2', 'D3', 'D4', 'D5'].reduce((a, id) => a + r.criteria[id]!.weight, 0), 25, 1e-3);
    assert.equal(r.groups.D_voice!.status, 'scored');
    assert.equal(r.total, 100);
    assert.equal(r.partial, false);
  });

  test('D1 is still scored in English', () => {
    const d1 = scoreSession(input({ language: 'en', metrics: { ...perfectMetrics(cfg, 'en'), windows_in_range_ratio: 0.5 } }), cfg).criteria.D1!;
    assert.equal(d1.status, 'scored');
    assert.equal(d1.metrics.windows_in_range_ratio!.score, 0);
    near(d1.score!, 3);
  });

  test('criterion-level requires is validated', () => {
    assert.match(issuesOf((r) => { r.criteria.D1.requires = ['nope']; }).join('\n'), /criterion D1: requires unknown param "nope"/);
  });

  test('a fully TBD criterion becomes unavailable and its weight stays in the group', () => {
    const c = variant((r) => { for (const m of r.criteria.E1.metrics) { m.good = 'TBD'; m.bad = 'TBD'; } });
    const r = scoreSession(input(), c);
    assert.equal(r.criteria.E1!.status, 'unavailable');
    near(r.criteria.E2!.weight + r.criteria.E3!.weight, 10, 1e-3);
    assert.equal(r.total, 100);
  });

  test('filling a TBD in the YAML turns the metric on (tuning without code changes)', () => {
    const c = variant((r) => { const m = r.criteria.B2.metrics[1]; m.good = 0.08; m.bad = 0.02; });
    const b2 = scoreSession(input({ metrics: { ...perfectMetrics(cfg, 'en'), expression_variability: 0.05 } }), c).criteria.B2!;
    assert.equal(b2.metrics.expression_variability!.status, 'scored');
    assert.equal(b2.metrics.expression_variability!.score, 5);
    near(b2.score!, (10 * 0.4 + 5 * 0.4 + 10 * 0.2));
    const vi = variant((r) => { r.criteria.D1.params.acceptable_rate.vi = [150, 190]; });
    const d1 = scoreSession(input({ language: 'vi', metrics: perfectMetrics(cfg, 'vi') }), vi).criteria.D1!;
    assert.equal(d1.status, 'scored');
    assert.equal(d1.weight, 5);
  });

  test('TBD never distorts a perfect score in any language', () => {
    for (const lang of cfg.languages) assert.equal(scoreSession(input({ language: lang, metrics: perfectMetrics(cfg, lang) }), cfg).total, 100);
  });
});

// ------------------------------------------------------------------ batch CSV
describe('batch CSV', () => {
  const items = [
    { clip: 'a.json', input: input({ session_id: 'a', human: { A1: 9, D2: 4 } }) },
    { clip: 'b, "quoted".json', input: input({ session_id: 'b', language: 'vi', metrics: perfectMetrics(cfg, 'vi') }) },
  ];
  test('one row per clip in its own mode; per mode with modes=all', () => {
    assert.equal(runBatch(items, cfg).length, 2);
    const all = runBatch(items, cfg, { modes: 'all' });
    assert.equal(all.length, 2 * cfg.modes.length);
    assert.deepEqual(all.slice(0, cfg.modes.length).map((r) => r.report.mode), cfg.modes);
    assert.deepEqual(runBatch(items, cfg, { modes: ['debating'] }).map((r) => r.report.mode), ['debating', 'debating']);
  });
  test('columns cover every group, criterion and metric; human diff only when ratings exist', () => {
    const cols = batchColumns(cfg, true);
    const metricCount = Object.values(cfg.criteria).reduce((a, c) => a + c.metrics.length, 0);
    assert.equal(cols.length, 12 + 3 * cfg.groupOrder.length + cfg.criterionOrder.length * 7 + metricCount * 3);
    assert.ok(cols.includes('B2.expression_variability.status') && cols.includes('A1.human') && cols.includes('A1.diff'));
    assert.ok(!batchColumns(cfg, false).includes('A1.human'));
  });
  test('CSV escapes commas and quotes, rows align with the header', () => {
    const csv = toCsv(runBatch(items, cfg), cfg);
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 3);
    assert.ok(lines[2]!.startsWith('"b, ""quoted"".json",b,'));
    const split = (l: string) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.slice(0, -1);
    assert.equal(split(lines[1]!).length, split(lines[0]!).length);
    const h = split(lines[0]!).map((c) => c.replace(/,$/, '')), row = split(lines[1]!).map((c) => c.replace(/,$/, ''));
    assert.equal(row[h.indexOf('A1.human')], '9');
    assert.equal(row[h.indexOf('A1.diff')], '1');
    assert.equal(row[h.indexOf('D2.diff')], '6');
    assert.equal(row[h.indexOf('B2.expression_variability.status')], 'tbd');
    assert.equal(row[h.indexOf('total')], '100');
  });
  test('csvCell', () => {
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(true), 'true');
    assert.equal(csvCell('a\nb'), '"a\nb"');
  });
});
