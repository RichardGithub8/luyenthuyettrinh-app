/**
 * Types for the presentation scoring engine (scoring/presentation_scoring_rubric.md, Sections 4, 8, 9).
 * Every number comes from scoring/scoring_config.yaml; nothing here hard-codes a weight or threshold.
 */

export type MetricType = 'lower_better' | 'higher_better' | 'range';
export type Tbd = 'TBD';
/** A threshold is a number, "TBD", or a per-language map of either (e.g. `{ en: 3.0, vi: TBD }`). */
export type Threshold = number | Tbd | Record<string, number | Tbd>;

export interface MetricDef {
  id: string;
  type: MetricType;
  weight: number;
  good?: Threshold; bad?: Threshold;
  good_min?: Threshold; good_max?: Threshold; bad_min?: Threshold; bad_max?: Threshold;
  /** Criterion params this metric needs; the metric is unavailable while any of them is TBD for the language. */
  requires?: string[];
}

export interface CriterionDef {
  id: string;
  name: string;
  group: string;
  weight: number;
  signals?: string[];
  /** Criterion params this criterion needs; the whole criterion is unavailable while any of them is TBD for the language. */
  requires?: string[];
  /** Contexts where the criterion applies (absent = all). */
  contexts?: string[];
  /** Fault-state definitions, e.g. `slouching_if_any: { neck_ratio_drop: 0.2 }` or `closed_if_any: [arms_crossed]`. */
  state?: Record<string, Record<string, Threshold> | string[]>;
  params?: Record<string, unknown>;
  metrics: MetricDef[];
}

export interface GroupDef { id: string; name: string; base_weight: number }

export interface Gates {
  min_person_detected_ratio?: number;
  high_noise_snr_db?: number;
  person_gate_groups?: string[];
  camera_context_drops?: string[];
  camera_context_weight_to?: string;
  low_snr_unavailable?: string[];
  no_user_script_drops_metrics?: string[];
  [k: string]: unknown;
}

export interface ScoringConfig {
  version: string;
  globals: { min_state_duration_s: number; speaking_time_only: boolean; [k: string]: unknown };
  languages: string[];
  contexts: string[];
  modes: string[];
  groups: Record<string, GroupDef>;
  /** Ordered as in the YAML. */
  groupOrder: string[];
  mode_group_weights: Record<string, Record<string, number>>;
  gates: Gates;
  criteria: Record<string, CriterionDef>;
  /** Ordered as in the YAML. */
  criterionOrder: string[];
  report: { top_improvements: number; levels: Record<string, number>; [k: string]: unknown };
}

// ---------------------------------------------------------------- input

export interface Interval { start: number; end: number }
export type GazeZone = 'audience_or_camera' | 'down' | 'up' | 'off_frame';
export type YawZone = 'left' | 'center' | 'right';

/**
 * Time-based signals in the unified error-state model: a named state plus the intervals spent in it.
 * The engine turns them into `% time in state` metrics (min-state-duration and speaking-time rules applied).
 */
export interface StateInputs {
  /** VAD speaking intervals. Without them, `duration_s` is the denominator and a `no_vad` warning is added. */
  speaking?: Interval[];
  /** Raw per-frame posture measures, classified with the `*_if_any` thresholds (A1 slouching, A2 tilted). */
  posture_frames?: Array<{ t: number } & Record<string, number | undefined>>;
  /** Rolling sway windows (A3); a window is `swaying` when amplitude >= params.sway_state_amplitude. */
  sway_windows?: Array<Interval & { amplitude: number }>;
  /** Pre-computed fault states by name (slouching, tilted, swaying, arms_crossed, ...). Wins over frames. */
  states?: Record<string, Interval[]>;
  /** Gaze zone timeline (C1, C2, C3 evidence). */
  gaze?: Array<Interval & { zone: GazeZone; yaw_zone?: YawZone }>;
}

export interface GateInputs {
  person_detected_ratio?: number;
  snr_db?: number;
  upper_body_only?: boolean;
  seated?: boolean;
  /** false = the user gave no script/outline. */
  has_script?: boolean;
}

export interface Evidence { t_start: number; t_end: number; note: string }

export interface ScoringInput extends StateInputs {
  session_id: string;
  language: string;
  mode: string;
  context: string;
  duration_s: number;
  /** Raw metric values by metric id. Explicit values win over values derived from state timelines. */
  metrics?: Record<string, number | null | undefined>;
  gates?: GateInputs;
  /** Extra evidence by criterion id (merged with evidence derived from states). */
  evidence?: Record<string, Evidence[]>;
  warnings?: string[];
  /** Optional human ratings (0-10) by criterion id, used by the batch CSV for tuning. */
  human?: Record<string, number>;
}

// ---------------------------------------------------------------- output (Section 8)

export type MetricStatus = 'scored' | 'unavailable';
export type MetricReason = 'tbd' | 'missing' | 'no_user_script' | 'criterion_unavailable';
export type CriterionReason = 'all_metrics_unavailable' | 'context' | 'group_gate' | 'low_snr' | 'tbd';

export interface MetricResult { value: number | null; score: number | null; status: MetricStatus; reason?: MetricReason; weight: number }

export interface CriterionResult {
  name: string;
  group: string;
  score: number | null;
  /** Effective weight after mode scaling and redistribution. */
  weight: number;
  /** Mode-scaled weight before redistribution. */
  mode_weight: number;
  points: number | null;
  points_lost: number | null;
  status: 'scored' | 'unavailable';
  reason?: CriterionReason;
  metrics: Record<string, MetricResult>;
  evidence: Evidence[];
}

export interface GroupResult { name: string; points: number | null; max: number; status: 'scored' | 'not_scored' }

export interface Report {
  session_id: string;
  rubric_version: string;
  language: string;
  mode: string;
  context: string;
  duration_s: number;
  partial: boolean;
  warnings: string[];
  total: number | null;
  level: string | null;
  groups: Record<string, GroupResult>;
  criteria: Record<string, CriterionResult>;
  top_improvements: Array<{ criterion: string; points_lost: number }>;
}
