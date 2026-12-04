# Presentation Scoring Rubric — Luyenthuyettrinh.com

**Version:** v0.1 (DRAFT, for tuning) · **Companion file:** `scoring_config.yaml`

This document specifies how a recorded presentation is scored on a 100-point scale across 6 groups and 22 criteria. It is written as an implementation spec.

> **Source of truth:** every weight and threshold lives in `scoring_config.yaml`. This file explains what each criterion means and how each metric is computed. If the two disagree, the YAML wins. Do not hard-code numbers.

---

## 1. Overview

| Group | Weight | Criteria (points) | Main signals |
|---|---|---|---|
| A. Posture | 15 | A1 Upright posture (5) · A2 Balanced shoulders & head (4) · A3 Grounded stance (6) | Vision |
| B. Body language | 20 | B1 Hand gestures (7) · B2 Facial expression (5) · B3 Open posture (4) · B4 No fidgeting (4) | Vision |
| C. Eye contact | 15 | C1 Eye contact ratio (7) · C2 Gaze distribution (4) · C3 Gaze stability (4) | Vision |
| D. Voice & speech | 25 | D1 Speaking rate (5) · D2 Filler words (6) · D3 Intonation (5) · D4 Pausing (4) · D5 Clarity & volume (5) | Audio, Transcript |
| E. Presence | 10 | E1 Confidence & energy (4) · E2 Command of the frame (3) · E3 Audience connection (3) | Audio, Vision, LLM |
| F. Content & structure | 15 | F1 Opening (4) · F2 Structure (5) · F3 Conclusion (3) · F4 Time management (3) | Transcript, LLM |
| **Total** | **100** | 22 criteria | |

Weights shown are for the default `presentation` mode. Other modes (`pitching`, `reporting`, `debating`) use different group weights; see `mode_group_weights` in the YAML.

---

## 2. Signal sources

| Tag | Source | Suggested implementation |
|---|---|---|
| **[V] Vision** | Body, hand and face landmarks per frame | MediaPipe Holistic Landmarker (Pose 33 pts, Hands 21 pts, Face 478 pts + blendshapes + facial transformation matrix), `@mediapipe/tasks-vision`, running in the browser |
| **[A] Audio** | Acoustic features from the waveform | VAD (silence detection), F0 pitch tracking (e.g. YIN/pYIN), RMS loudness in dB, SNR |
| **[S] Transcript** | Verbatim speech-to-text with word-level timestamps and confidence | Any ASR that keeps disfluencies ("um", "ừm"). **Verify verbatim mode**: many ASR engines silently drop fillers |
| **[L] LLM** | Qualitative judgement on the transcript + computed metrics | Fixed rubric prompts (Section 7), temperature 0, run twice and average |

### Pipeline

```
video  ──► MediaPipe (browser) ──► per-frame landmarks ──► vision metrics ─┐
audio  ──► VAD + pitch + loudness ─────────────────────► audio metrics  ──┤
audio  ──► ASR (verbatim, word timestamps) ──► transcript metrics ────────┼──► scorer ──► report JSON ──► LLM feedback writer
transcript + user script ──► LLM rubric scores ───────────────────────────┘
```

---

## 3. Global conventions

- **Normalization:** divide all body distances by shoulder width, so distance to camera does not matter.
- **Calibration:** at session start the user holds an upright pose for 3 s. That pose is the user's personal baseline for A1/A2.
- **Minimum state duration:** a fault state (slouching, arms crossed, looking down…) only counts if it lasts ≥ 2 s. Brief glances are not penalized.
- **Speaking time only:** time-ratio metrics are computed over speaking time (from VAD), not over silences.
- **Language:** Vietnamese and English need **separate thresholds** for speaking rate and intonation. Vietnamese is counted in syllables, and because it is tonal, pitch must be measured at phrase level.
- **Context:**
  - `camera`: online / recorded pitch. Eye contact means looking at the lens.
  - `audience`: phone recording a speaker in a room. Eye contact means looking across the audience band, not down.

---

## 4. Scoring algorithm

### 4.1 Metric score (0–10)

```
lower_better:   s = 10 * clamp((bad - x) / (bad - good), 0, 1)
higher_better:  s = 10 * clamp((x - bad) / (good - bad), 0, 1)
range:          if good_min <= x <= good_max: s = 10
                elif x < good_min:  s = 10 * clamp((x - bad_min) / (good_min - bad_min), 0, 1)
                else:               s = 10 * clamp((bad_max - x) / (bad_max - good_max), 0, 1)
```

### 4.2 Criterion score

`criterion_score = Σ (metric_score × metric_weight)` (metric weights sum to 1 within a criterion). If a metric is unavailable (threshold is `TBD`, or a gate disables it), renormalize the remaining metric weights to sum to 1.

### 4.3 Mode weights

```
criterion_weight(mode) = criterion.weight × mode_group_weights[mode][group] / groups[group].base_weight
```

### 4.4 Unavailable criteria and gates

1. If a criterion cannot be measured, redistribute its weight to the other criteria **in the same group**, proportionally.
2. If a whole group cannot be scored (e.g. person detected < 70% of the time → A, B, C disabled), mark it `"not_scored"` and compute:
   `total = 100 × Σ(points earned) / Σ(weights of scored criteria)`. Flag the report as partial.
3. In `camera` context, C2 is dropped and its weight goes to C1.

### 4.5 Total and ranking

```
points_i = criterion_weight_i × criterion_score_i / 10
total    = Σ points_i                               (0–100)
lost_i   = criterion_weight_i × (10 - criterion_score_i) / 10
top_improvements = 3 criteria with the largest lost_i
```

Levels: `excellent ≥ 85`, `good ≥ 70`, `fair ≥ 50`, otherwise `needs work`.

---

## 5. Criteria

Each criterion lists: what good looks like, what gets penalized, and how to compute each metric. Thresholds are in the YAML.

### A. Posture — 15

**A1. Upright posture, no slouching — 5** [V]
- **Good:** straight back and neck, open chest, head above the shoulder line, maintained throughout (not only at the start).
- **Penalized:** slouching, sunken neck, leaning forward, sinking into the chair, posture collapsing towards the end.
- **Metrics:**
  - `neck_ratio` = vertical distance (nose → shoulder midpoint) / shoulder width. `neck_ratio_drop` = 1 − neck_ratio / baseline.
  - `shoulder_width_shrink` = 1 − shoulder_width / baseline (shoulders rolling inward).
  - `torso_lean_deg` = angle of (hip midpoint → shoulder midpoint) vs vertical, only when hips are visible.
  - Frame is *slouching* if any of the above exceeds its state threshold. `slouch_time_ratio` = slouching time / speaking time.

**A2. Balanced shoulders and head — 4** [V]
- **Good:** level shoulders, head upright; brief tilts to show listening or thinking are fine.
- **Penalized:** one shoulder raised for long periods, head constantly tilted, repeated shrugging.
- **Metrics:**
  - `shoulder_tilt_deg` = angle of the shoulder line vs horizontal; `head_roll_deg` = angle of the ear-to-ear line (Face Landmarker).
  - `tilt_time_ratio` = time in *tilted* state / speaking time.
  - `shrugs_per_min` = sudden shoulder rise-and-fall events per minute.

**A3. Grounded stance, no swaying — 6** [V]
- **Good:** stable on both feet; any movement is purposeful (walk to a spot, stop, speak).
- **Penalized:** rhythmic side-to-side or forward-back swaying, shifting weight between feet, swiveling the chair, bouncing a leg.
- **Metrics:**
  - Track the horizontal position of the hip midpoint (or the shoulder midpoint if hips are not visible).
  - In rolling 4 s windows, measure the amplitude of periodic motion in the 0.3–1.0 Hz band. A single shift followed by stillness is purposeful movement, not sway.
  - `sway_time_ratio` = share of windows whose periodic amplitude exceeds the state threshold.

### B. Body language — 20

**B1. Hand gestures that support speech — 7** [V][A]
- **Good:** hands visible and in the gesture zone (waist to shoulders); gestures match content (counting, pointing, showing size); strong gestures land on vocal emphasis; varied.
- **Penalized:** hands hanging or glued to the sides all talk; hands in pockets or behind back; nonstop flailing; one repeated gesture.
- **Metrics:**
  - `active_gesture_ratio` = speaking time with at least one wrist in the gesture zone **and** moving / speaking time.
  - `gesture_speech_sync` = share of hand-motion peaks within ±0.5 s of a pitch or loudness peak.
  - `gesture_variety` = number of distinct hand-trajectory clusters (e.g. k-means / DBSCAN over normalized trajectories).

**B2. Facial expression — 5** [V]
- **Good:** expression follows content; smiles at the opening, the close and light moments; raised brows on key points and questions.
- **Penalized:** blank face throughout; sustained frowning; forced smiling at serious moments; lip pressing or biting.
- **Metrics:** from Face Landmarker blendshapes.
  - `smile_ratio` = time with `mouthSmileLeft/Right` above threshold / speaking time.
  - `expression_variability` = mean temporal std of non-speech blendshapes (exclude `jawOpen` and other mouth shapes driven by speaking). Threshold **TBD** from the video set.
  - `frown_ratio` = time with `browDownLeft/Right` > 0.5 / speaking time.

**B3. Open body posture — 4** [V]
- **Good:** hands not shielding the torso, elbows slightly away from the body, palms often facing out or up.
- **Penalized:** crossed arms; hands clasped tightly in front of the belly; holding notes or a mic across the chest; hands behind the back the whole time.
- **Metrics:**
  - *Arms crossed:* each wrist near the opposite elbow.
  - *Clasped low front:* both wrists close together in front of the torso, below the chest.
  - *Palm orientation:* normal vector of the hand plane from Hand Landmarker (for feedback).
  - `closed_posture_ratio` = time in any closed state / speaking time.

**B4. No fidgeting or nervous movement — 4** [V]
- **Good:** when not gesturing, hands rest calmly.
- **Penalized:** touching face, nose or hair; rubbing hands; playing with a pen, ring or watch; tugging clothes; constantly adjusting glasses.
- **Metrics:** `fidget_events_per_min` = count per minute of
  - face touches (hand landmark within threshold distance of the face mesh),
  - small, fast, repetitive hand motion (low amplitude, ≥ 2 Hz),
  - repeated hand-to-hand contact.

### C. Eye contact — 15

The system only needs to classify a **gaze zone** (`audience_or_camera`, `down`, `up`, `off_frame`), not an exact gaze point. Estimate it from head pose (facial transformation matrix) combined with iris position relative to the eye corners (iris landmarks 468–477). Expected error is ~8–15°, which is enough for zones. If the iris is unreliable (glasses, low light), fall back to head pose only.

**C1. Eye contact ratio — 7** (11 in `camera` context) [V]
- **Good:** most of the time looking at the camera or the audience; quick glances at notes, then back up.
- **Penalized:** reading from paper or screen; turning to read slides; looking at the ceiling to recall content.
- **Metrics:**
  - `audience_gaze_ratio` = time in zone `audience_or_camera` / speaking time.
  - `down_gaze_ratio` = time in zone `down` / speaking time.
  - Face not detected (turned away) counts as `off_frame`. Down glances longer than 3 s are listed in feedback.

**C2. Gaze distribution across the room — 4** (`audience` context only) [V]
- **Good:** sweeps left, center and right evenly; holds each direction long enough to finish a thought.
- **Penalized:** only one side of the room; mechanical, metronome-like scanning unrelated to content.
- **Metrics:** split head yaw into `left` / `center` / `right` zones (within `audience_or_camera` time).
  - `min_zone_share` = smallest zone share.
  - `max_zone_share` = largest zone share.

**C3. Gaze stability — 4** [V]
- **Good:** each gaze hold lasts about 2–5 s; natural blinking.
- **Penalized:** darting eyes; staring fixedly at one point for too long; rapid blinking (often nervousness).
- **Metrics:** segment fixations by thresholding gaze-angle velocity.
  - `median_fixation_s`, `max_fixation_s`.
  - Blink rate from `eyeBlinkLeft/Right`: flag only (> 40/min, relative to the user's baseline), not scored.

### D. Voice & speech — 25

**D1. Speaking rate — 5** [S]
- **Good:** moderate, steady pace; deliberately slower on key points, slightly faster on transitions.
- **Penalized:** rushing (usually nerves), speeding up towards the end; dragging too slowly.
- **Metrics:**
  - Words per minute (EN) or syllables per minute (VI) in 30 s windows, excluding pauses > 2 s.
  - `windows_in_range_ratio` = share of windows inside `acceptable_rate[lang]`.
  - `rate_drift` = |rate(2nd half) − rate(1st half)| / rate(1st half).
  - **Vietnamese range is TBD** and must be measured.

**D2. Filler words — 6** [S][A][L]
- **Good:** replaces fillers with a short silence; no word repetition or stuttering.
- **Penalized:** fillers from the lists in the YAML (EN: "um", "uh", "like", "you know", "basically"…; VI: "ừm", "ờ", "à", "thì là", "kiểu là", "nói chung là"…); repeated words ("I I").
- **Metrics:** `fillers_per_min`, counting:
  - list matches in the verbatim transcript;
  - acoustic detection of drawn-out "um/uh" sounds the ASR may have missed;
  - context-dependent words ("so", "like", "thì"), which the LLM classifies as filler or meaningful from context.

**D3. Intonation and emphasis — 5** [A][S][L]
- **Good:** natural rise and fall; key words stressed (louder, slower); rising tone on questions.
- **Penalized:** monotone; uptalk at the end of every sentence; voice fading at sentence ends.
- **Metrics:**
  - `phrase_pitch_std_semitones` = std of the F0 contour smoothed per phrase, in semitones. **Vietnamese threshold TBD**; never measure per syllable.
  - `emphasis_alignment` = share of LLM-selected keywords (from the transcript) that coincide (±0.3 s) with a loudness or pitch peak.

**D4. Pausing and rhythm — 4** [A][S]
- **Good:** 0.5–2 s pauses after key points and between sections; sentences of reasonable length.
- **Penalized:** no breath pauses; pausing mid-phrase; long silences from forgetting content.
- **Metrics:**
  - `boundary_pause_ratio` = share of pauses that fall on sentence boundaries (ASR punctuation).
  - `intentional_pauses_per_min` = pauses of 0.5–2 s at boundaries, per minute.
  - `long_silence_count` = silences > 4 s.

**D5. Clarity and volume — 5** [A][S]
- **Good:** clear articulation, full word endings; audible volume held to the end of each sentence.
- **Penalized:** mumbling; swallowed words or endings; stuttering; volume fading at sentence ends.
- **Metrics:**
  - `asr_confidence_mean` = mean word confidence from ASR (a proxy for clarity).
  - `sentence_end_volume_drop_db` = mean loudness of the last word of each sentence vs the sentence mean.
  - If SNR is low, warn about the mic instead of penalizing the speaker.

### E. Presence — 10

Presence is holistic, so it can easily **double-count** groups A–D. Rule: each E criterion uses only signals not already scored elsewhere.

**E1. Confidence and energy — 4** [A][V][L]
- **Good:** decisive start; steady, non-shaky voice; energy maintained to the end; assertive rather than hedging.
- **Penalized:** hesitant opening; shaky voice; apologizing or self-undermining ("sorry, I'm a bit nervous", "this part probably isn't great"); heavy hedging ("I think maybe…"); clear energy drop in the second half.
- **Metrics:**
  - `energy_retention` = (normalized loudness + normalized body-movement amplitude) in the 2nd half / 1st half.
  - `self_deprecation_count` = LLM count of apologies, self-undermining statements and heavy hedges.
  - `voice_tremor` = short-term pitch jitter. Threshold **TBD**.

**E2. Command of the frame — 3** [V]
- **Good:** centered; sensible distance (head to chest or waist visible); head not cropped; face well lit.
- **Penalized:** far off to one side; too close or too far; walking out of frame; backlit.
- **Metrics:** `centered_ratio` = time with the shoulder midpoint inside the central 60% of the frame width and the head fully in frame / total time. Low face brightness is flagged in feedback only.

**E3. Connection with the audience — 3** [L]
- **Good:** addresses listeners ("you", "we"); rhetorical questions; relatable stories or examples; conversational tone.
- **Penalized:** reads like written text; monologue not aimed at anyone; no concrete examples.
- **Metrics:** `llm_connection_score` (0–10) from the rubric in Section 7. Do not reuse eye-contact or smile metrics.

### F. Content & structure — 15

If the user entered a topic and script/outline before practicing, F2 also measures coverage of that content.

**F1. Engaging opening — 4** [S][L]
- **Good:** a hook in the first 30 s (question, surprising number, short story); states the topic and the roadmap.
- **Penalized:** only "Hello, today I'll present about…" then straight into content; long, rambling opening.
- **Metrics:** `llm_opening_score` (0–10) on the first 60 s of transcript.

**F2. Logical structure and staying on script — 5** [S][L]
- **Good:** clear main points with supporting evidence; signposting ("first", "next", "to sum up"); covers the prepared points.
- **Penalized:** jumping between ideas; repetition; going off topic; skipping important prepared points.
- **Metrics:**
  - `llm_structure_score` (0–10).
  - `key_point_coverage` = share of key points (LLM-extracted from the user's script) that were actually said. Only when a script exists.

**F3. Clear conclusion — 3** [S][L]
- **Good:** recaps the main points; clear message or call to action; decisive ending.
- **Penalized:** "That's all" or "That's it"; abrupt stop; introducing new points at the very end.
- **Metrics:** `llm_conclusion_score` (0–10) on the last 60 s of transcript.

**F4. Time management — 3** [S][L]
- **Good:** finishes within ±10% of the target duration; sensible split (opening ~10–15%, body ~70–80%, conclusion ~10%).
- **Penalized:** far over or under the target; opening takes too long.
- **Metrics:**
  - `duration_deviation` = |actual − target| / target, where target is set by the user.
  - The LLM marks opening / body / conclusion boundaries on the transcript to report the split (feedback only).

---

## 6. Gates and recording checks

Run these before scoring:

| Condition | Action |
|---|---|
| Person detected < 70% of the time | Do not score A, B, C. Ask the user to adjust the camera and re-record. |
| Upper body only (laptop webcam) | A3 uses the shoulder midpoint; skip leg measures. |
| User is seated | A3 measures chair swivel and body rocking instead of standing sway. |
| SNR < 15 dB | Warn about the mic; reduce D5 confidence; do not penalize the speaker. |
| No user script | F2 uses `llm_structure_score` only. |
| `camera` context | Drop C2; move its weight to C1. |
| Any metric threshold = `TBD` | Treat the metric as unavailable; renormalize within the criterion. |

---

## 7. LLM rubric prompts

Use temperature 0, return strict JSON, run twice and average. Input: transcript (with timestamps), language, mode, and the user's script if any. Each rubric awards points per item; the score is the sum, out of 10.

**E3 — Audience connection (0–10)**
- Directly addresses listeners (you / we / us): 0–2
- Rhetorical or engaging questions: 0–2
- At least one concrete story or example: 0–3
- Conversational spoken style rather than read-aloud written text: 0–3

**F1 — Opening (0–10), first 60 s**
- Hook (question, striking fact, story, bold claim): 0–4
- Topic clearly stated: 0–3
- Roadmap or structure previewed: 0–3

**F2 — Structure (0–10)**
- Main points are identifiable and distinct: 0–3
- Each point has support (evidence, example, data): 0–3
- Transitions and signposting between points: 0–2
- Stays on topic, no repetition: 0–2

**F3 — Conclusion (0–10), last 60 s**
- Recap of main points: 0–4
- Clear takeaway or call to action: 0–4
- Decisive ending (not "that's all", no new points): 0–2

**E1 — Self-deprecation count**
Count sentences that apologize for the talk or oneself, undermine one's own content, or stack hedges ("I think maybe it could possibly…"). Return the count and the quoted sentences.

**D2 / D3 helpers**
- Classify each context-dependent word (so, like, thì…) as `filler` or `meaningful`.
- Pick 5–10 keywords that should carry emphasis.

Expected LLM output shape:

```json
{ "score": 7, "items": { "hook": 3, "topic": 3, "roadmap": 1 }, "evidence": ["quoted line…"], "suggestion": "one sentence" }
```

---

## 8. Report output schema

```json
{
  "session_id": "string",
  "rubric_version": "0.1",
  "language": "en | vi",
  "mode": "presentation | pitching | reporting | debating",
  "context": "camera | audience",
  "duration_s": 0,
  "partial": false,
  "warnings": ["low_snr", "upper_body_only"],
  "total": 0.0,
  "level": "excellent | good | fair | needs_work",
  "groups": {
    "A_posture": { "points": 0.0, "max": 15, "status": "scored | not_scored" }
  },
  "criteria": {
    "A1": {
      "score": 0.0,
      "weight": 5,
      "points": 0.0,
      "status": "scored | unavailable",
      "metrics": { "slouch_time_ratio": { "value": 0.12, "score": 7.2 } },
      "evidence": [{ "t_start": 42.0, "t_end": 47.5, "note": "slouching" }]
    }
  },
  "top_improvements": [{ "criterion": "C1", "points_lost": 3.1 }]
}
```

The `evidence` timestamps let the UI jump to the exact moment in the video. The report JSON (not raw video) is then passed to the feedback-writing LLM to produce the user-facing coaching text.

---

## 9. Implementation notes for the scorer

1. Load all numbers from `scoring_config.yaml`; validate that metric weights sum to 1 per criterion and that mode group weights sum to 100.
2. Implement the three metric types and the renormalization rules in Section 4 as pure, unit-tested functions.
3. Keep raw per-metric values in the output. They are needed for threshold tuning.
4. Provide a batch mode: run a folder of tuning clips and export one CSV row per clip with every raw metric value and score, so results can be compared against human ratings.
5. Version the config; store `rubric_version` in every report.

## 10. Tuning plan

Target: machine score within 1.5/10 of human score for ≥ 80% of clips, per criterion.

1. Record 20–50 clips (30–60 s), including good examples and deliberate faults for each criterion; vary people, lighting, device and language.
2. Have 2–3 raters score each clip independently on all 22 criteria (0–10). Rewrite any criterion where raters disagree a lot.
3. Run the scorer in batch mode and export raw metric values.
4. Adjust good/bad thresholds until machine scores match human scores.
5. Hold out ~20% of clips during tuning and use them only for the final check.
6. Pilot with real users and ask whether the feedback matches their own impression.

## 11. Open questions

- [ ] Default camera: laptop webcam (upper body) or phone at a distance (full body)?
- [ ] Support seated mode in the MVP, or standing only?
- [ ] Which ASR engine, and does it keep Vietnamese fillers verbatim?
- [ ] Where do Vietnamese baselines for speaking rate and intonation come from?
- [ ] Show users numeric scores, or levels only?
- [ ] Will a professional speaking coach join the rating round?
