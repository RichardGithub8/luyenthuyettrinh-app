# Presentation scoring engine

- Spec: `presentation_scoring_rubric.md` (Sections 4, 6, 8, 9)
- Numbers: `scoring_config.yaml` (the YAML wins over the spec)
- Code: `src/scoring/` (pure TypeScript, no file access except `load.ts`)

```ts
import { loadConfigFile } from '@/scoring/load';
import { scoreSession } from '@/scoring';
const report = scoreSession(input, loadConfigFile());   // Section 8 report JSON
```

## Input

`ScoringInput` (`src/scoring/types.ts`). It needs `session_id`, `language`, `mode`, `context` and `duration_s`, plus one or both of the following:

- **`metrics`**: raw values by metric id (e.g. `fillers_per_min: 4.2`).
- **Error-state timelines** for posture, body language and gaze. Each is a named state plus the intervals spent in it. The engine turns them into `% time in state` and applies the 2 s minimum duration and the speaking-time (VAD) rule:
  - `posture_frames`: raw per-frame measures, classified with the `slouching_if_any` / `tilted_if_any` thresholds (A1, A2);
  - `sway_windows`: one amplitude per window, compared with `sway_state_amplitude` (A3);
  - `states`: pre-computed states such as `slouching`, `swaying`, `arms_crossed` (B3 uses the union of `closed_if_any`);
  - `gaze`: zones plus yaw zones (C1 ratios, C2 zone shares, long down-glance evidence);
  - `speaking`: the VAD intervals.

  Explicit `metrics` values win over values derived from timelines.

The other optional fields are `gates` (`person_detected_ratio`, `snr_db`, `has_script`, `upper_body_only`, `seated`), `evidence`, and `human` ratings for tuning.

## TBD and gates

A metric is skipped (status `unavailable`, reason `tbd`) and its weight renormalised inside the criterion when:
- any of its thresholds is `TBD` for the session language, or
- a param listed in its `requires` is `TBD`.

A criterion with `requires` is skipped as a whole while that param is `TBD`. D1 (speaking rate) is skipped in Vietnamese
until `acceptable_rate.vi` is measured: pace drift alone would give a steady but far-too-fast speaker 10/10.

The raw value is still kept in the report and the CSV.

A criterion with no available metric is redistributed within its group. In camera context the dropped criteria go to `gates.camera_context_weight_to`. A group with nothing scored is `not_scored`, and the total is then rescaled over the criteria that were scored (`partial: true`).

## Batch CSV (tuning)

```bash
npm run score:batch -- scoring/examples --modes all --out scores.csv --reports reports/
```

Each input file can be one `.json` input, a `.json` array, or `.jsonl`. The output has one row per (clip, mode), with every group, criterion and metric (value, score, status). If inputs carry `human` ratings, it adds `<criterion>.human` and `.diff` columns.

`--config other.yaml` scores against a candidate config. An invalid config is rejected with every problem listed.

## In the analysis pipeline

For audio and video sessions, `runAnalysis` (`src/ai/pipeline.ts`) saves a rubric report at `analysis_results.feedback.rubric`. It sits next to the existing report; `overall_score` is unchanged.

- **Config:** the YAML is embedded at build time (`npm run scoring:embed`, run automatically before `next build`). A test fails if the embedded copy is out of date. After editing the YAML, run `npm run scoring:embed` and commit both files.
- **Measured inputs:** `src/ai/core/rubric-input.ts`. Anything not measured is left missing, never faked:
  - transcript: D1, D2, D4, F4;
  - browser MediaPipe: C1, B2, and B1 as a proxy;
  - LLM (Section 7 rubric, two runs at temperature 0, averaged): E3, F1, F2, F3, and the E1 self-deprecation count.
- **`feedback.rubric.meta`** lists the proxies used, the goal→mode mapping (interview → presentation weights), the speaking-rate windows, and the LLM item scores and suggestions.
- **Failures:** if the rubric step fails, it is logged as a `rubric` warning event and the analysis still completes.
