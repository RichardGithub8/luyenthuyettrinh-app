import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SCORING_CONFIG_YAML } from '../src/scoring/config.embedded.ts';
import { defaultScoringConfig } from '../src/scoring/default-config.ts';
import { scoreSession } from '../src/scoring/engine.ts';
import { speakingRateMetrics, fillerMetrics, pauseMetrics, durationDeviation, normToken, speechIntervals, type TWord } from '../src/scoring/transcript.ts';
import { scoreRubricReply, averageRubricScores, parseRubricLlm, buildRubricLlmMessages, type RubricLlmReply } from '../src/ai/core/prompts/rubric-llm.ts';
import { buildRubricInput, groundQuote, GOAL_TO_MODE } from '../src/ai/core/rubric-input.ts';
import type { BodyMetrics } from '../src/ai/core/body.ts';
import type { Transcript } from '../src/ai/core/types.ts';

const cfg = defaultScoringConfig();
const near = (a: number | null | undefined, b: number, eps = 0.011) => assert.ok(a != null && Math.abs(a - b) <= eps, `expected ≈${b}, got ${a}`);

/** n words at a steady rate (words per minute) starting at t0, each word 60/rate seconds long with no gaps. */
const steady = (n: number, rate: number, t0 = 0, word = 'word'): TWord[] => Array.from({ length: n }, (_, k) => ({ word, start: t0 + (k * 60) / rate, end: t0 + ((k + 1) * 60) / rate }));

describe('embedded config', () => {
  test('src/scoring/config.embedded.ts matches scoring/scoring_config.yaml (run `npm run scoring:embed`)', () => {
    assert.equal(SCORING_CONFIG_YAML, fs.readFileSync('scoring/scoring_config.yaml', 'utf8'));
  });
  test('bundled config parses and is cached', () => {
    assert.equal(defaultScoringConfig(), defaultScoringConfig());
    assert.equal(cfg.criterionOrder.length, 22);
  });
});

describe('transcript metrics', () => {
  test('speech intervals drop pauses longer than the limit', () => {
    assert.deepEqual(speechIntervals([{ word: 'a', start: 0, end: 1 }, { word: 'b', start: 2, end: 3 }, { word: 'c', start: 6, end: 7 }], 2), [{ start: 0, end: 3 }, { start: 6, end: 7 }]);
  });
  test('D1: steady in-range pace → all windows in range, no drift', () => {
    const r = speakingRateMetrics(steady(300, 150), { windowS: 30, excludePauseS: 2, range: [120, 170] });
    assert.equal(r.windows_in_range_ratio, 1);
    near(r.rate_drift, 0, 1e-9);
    assert.ok(r.windowRates.every((x) => x === 150));
  });
  test('D1: speeding up → windows out of range and drift', () => {
    const w = [...steady(150, 150), ...steady(200, 200, 60)];
    const r = speakingRateMetrics(w, { windowS: 30, excludePauseS: 2, range: [120, 170] });
    near(r.windows_in_range_ratio, 0.5);
    near(r.rate_drift, 1 / 3, 0.02);
  });
  test('D1: long pauses are excluded from the rate', () => {
    const w = [...steady(75, 150), ...steady(75, 150, 40)]; // 30 s talk, 10 s silence, 30 s talk
    const r = speakingRateMetrics(w, { windowS: 30, excludePauseS: 2, range: [120, 170] });
    assert.ok(r.windowRates.every((x) => x === 150));
  });
  test('D1: unknown range (TBD) → windows ratio null, drift still computed', () => {
    const r = speakingRateMetrics(steady(300, 200), { windowS: 30, excludePauseS: 2, range: null });
    assert.equal(r.windows_in_range_ratio, null);
    near(r.rate_drift, 0, 1e-9);
  });
  test('D2: phrases first, context-dependent words skipped, repetitions counted, punctuation ignored', () => {
    const toks = 'Um, so I I think you know this is like basically good'.split(' ');
    const w = toks.map((t, k) => ({ word: t, start: k, end: k + 0.9 }));
    const lists = cfg.criteria.D2!.params!.fillers as Record<string, string[]>;
    const r = fillerMetrics(w, 60, { fillers: lists.en!, contextDependent: lists.en_context_dependent!, countRepetitions: true });
    assert.deepEqual(r.fillers.map((f) => f.text), ['um', 'i i', 'you know', 'basically']); // "so", "like" are context-dependent
    assert.equal(r.fillers_per_min, 4);
  });
  test('D2: Vietnamese multi-word fillers', () => {
    const w = 'ừm thì là nói chung là chúng ta kiểu là cần ờ làm'.split(' ').map((t, k) => ({ word: t, start: k, end: k + 0.5 }));
    const lists = cfg.criteria.D2!.params!.fillers as Record<string, string[]>;
    const r = fillerMetrics(w, 30, { fillers: lists.vi!, contextDependent: lists.vi_context_dependent!, countRepetitions: true });
    assert.deepEqual(r.fillers.map((f) => f.text), ['ừm', 'thì là', 'nói chung là', 'kiểu là', 'ờ']);
  });
  test('D4: boundary vs mid-phrase pauses, intentional pauses, long silences', () => {
    const w: TWord[] = [
      { word: 'One', start: 0, end: 0.5 }, { word: 'point.', start: 0.5, end: 1 },          // boundary pause 1 s
      { word: 'Next', start: 2, end: 2.5 }, { word: 'we', start: 3.5, end: 4 },              // mid-phrase pause 1 s
      { word: 'go.', start: 4, end: 4.5 }, { word: 'Then', start: 9.5, end: 10 },            // boundary, 5 s long silence
    ];
    const r = pauseMetrics(w, [], 60, { intentional: [0.5, 2], longSilenceS: 4 });
    near(r.boundary_pause_ratio, 2 / 3, 1e-9);
    assert.equal(r.intentional_pauses_per_min, 1);
    assert.equal(r.long_silence_count, 1);
  });
  test('D4: segment ends with punctuation count as boundaries even when words carry none', () => {
    const w: TWord[] = [{ word: 'hello', start: 0, end: 1 }, { word: 'world', start: 2, end: 3 }];
    const r = pauseMetrics(w, [{ start: 0, end: 1, text: 'Hello.' }, { start: 2, end: 3, text: 'World.' }], 60, { intentional: [0.5, 2], longSilenceS: 4 });
    assert.equal(r.boundary_pause_ratio, 1);
  });
  test('F4: inside the target range = 0, outside = relative distance', () => {
    assert.equal(durationDeviation(240, [180, 420]), 0);
    near(durationDeviation(150, [180, 420]), 1 / 6, 1e-9);
    near(durationDeviation(504, [180, 420]), 0.2, 1e-9);
    near(durationDeviation(110, 100), 0.1, 1e-9);
  });
  test('normToken', () => assert.equal(normToken('“Ừm,”'), 'ừm'));
});

const reply = (o: Partial<RubricLlmReply> = {}): RubricLlmReply => ({
  e3: { items: { address: 2, questions: 1, story: 3, conversational: 2 }, evidence: [], suggestion: '' },
  f1: { items: { hook: 4, topic: 3, roadmap: 1 }, evidence: [], suggestion: '' },
  f2: { items: { points: 3, support: 2, transitions: 2, on_topic: 2 }, evidence: [], suggestion: '' },
  f3: { items: { recap: 2, takeaway: 4, ending: 2 }, evidence: [], suggestion: '' },
  self_deprecation: { count: 1, quotes: [] }, key_point_coverage: null, ...o,
});

describe('LLM rubric (Section 7)', () => {
  test('code sums items; the model cannot exceed an item maximum', () => {
    const s = scoreRubricReply(reply({ f1: { items: { hook: 9, topic: -2, roadmap: 3, bonus: 5 }, evidence: [], suggestion: '' } }));
    assert.deepEqual(s.items.f1, { hook: 4, topic: 0, roadmap: 3 });
    assert.equal(s.llm_opening_score, 7);
    assert.equal(s.llm_connection_score, 8);
    assert.equal(s.llm_structure_score, 9);
    assert.equal(s.llm_conclusion_score, 8);
  });
  test('two runs are averaged', () => {
    const a = scoreRubricReply(reply()), b = scoreRubricReply(reply({ f1: { items: { hook: 2, topic: 3, roadmap: 1 }, evidence: [], suggestion: '' }, self_deprecation: { count: 2, quotes: [] } }));
    const m = averageRubricScores([a, b]);
    assert.equal(m.llm_opening_score, 7);
    assert.equal(m.self_deprecation_count, 1.5);
    assert.equal(m.items.f1.hook, 3);
  });
  test('parser accepts fenced JSON and rejects garbage', () => {
    assert.equal(parseRubricLlm('```json\n' + JSON.stringify(reply()) + '\n```').f1.items.hook, 4);
    assert.throws(() => parseRubricLlm('no json here'));
    assert.throws(() => parseRubricLlm('{"e3": 1}'));
  });
  test('prompt has opening, conclusion and full transcript sections', () => {
    const segs = Array.from({ length: 20 }, (_, k) => ({ start: k * 10, end: k * 10 + 9, text: `câu ${k}` }));
    const m = buildRubricLlmMessages({ lang: 'vi', mode: 'presentation', segments: segs, openingS: 60, conclusionS: 60 });
    const u = m[1]!.content;
    assert.match(u, /OPENING \(first 60 s\):\n\[00:00\] câu 0[\s\S]*\[00:50\] câu 5\n\nCONCLUSION/);
    assert.ok(!/OPENING[\s\S]*câu 6\n\nCONCLUSION/.test(u));
    assert.match(u, /CONCLUSION \(last 60 s\):\n\[02:20\] câu 14/);
  });
});

// ---------------------------------------------------------------- adapter + end to end
const transcriptOf = (sentences: string[], rate = 150): Transcript => {
  const words: TWord[] = [], segments: { start: number; end: number; text: string }[] = [];
  let t = 0;
  for (const s of sentences) {
    const toks = s.split(' '), start = t;
    for (const tok of toks) { words.push({ word: tok, start: t, end: t + 60 / rate }); t += 60 / rate; }
    segments.push({ start, end: t, text: s });
    t += 0.8; // breath pause at each sentence end
  }
  return { text: sentences.join(' '), durationSec: t, language: 'en', segments, words };
};
const SENT = 'Today I will show you why sleep matters for students and what you can do about it tonight.';
const body = (o: Partial<BodyMetrics> = {}): BodyMetrics => ({
  version: 1, durationSec: 240, samples: 1000, eyeContactRatio: 0.75, handsVisibleRatio: 0.9, gestureRatePerMin: 8, postureShiftsPerMin: 1,
  avgShoulderTiltDeg: 2, smileRatio: 0.2, faceVisibleRatio: 0.95, lookDownRatio: 0.15,
  timeline: Array.from({ length: 240 }, (_, t) => ({ t, eye: 1 as const, gesture: (t % 2 === 0 ? 1 : 0) as 0 | 1 })),
  awayIntervals: [{ from: 40, to: 46, kind: 'down' }, { from: 90, to: 92, kind: 'down' }], ...o,
});

describe('pipeline → rubric input', () => {
  const tr = transcriptOf(Array(30).fill(SENT)); // ≈ 3m45s at 150 wpm
  test('goal → mode mapping (interview uses presentation weights, flagged)', () => {
    assert.equal(GOAL_TO_MODE.interview, 'presentation');
    const { input, meta } = buildRubricInput({ sessionId: 's', goal: 'interview', lang: 'en', transcript: tr, body: null, llm: null, cfg, targetRangeS: [60, 180], hasScript: false });
    assert.equal(input.mode, 'presentation');
    assert.ok(input.warnings!.includes('mode_mapped:interview->presentation'));
    assert.equal(meta.mode_from_goal.mapped, true);
  });

  test('audio only: vision groups not scored, partial report, transcript criteria scored, LLM criteria unavailable', () => {
    const { input } = buildRubricInput({ sessionId: 's', goal: 'presentation', lang: 'en', transcript: tr, body: null, llm: null, cfg, targetRangeS: [180, 420], hasScript: false });
    const r = scoreSession(input, cfg);
    for (const g of ['A_posture', 'B_body_language', 'C_eye_contact']) assert.equal(r.groups[g]!.status, 'not_scored');
    assert.equal(r.partial, true);
    assert.ok(r.warnings.includes('no_video'));
    assert.equal(r.criteria.D1!.status, 'scored');
    assert.equal(r.criteria.D1!.metrics.windows_in_range_ratio!.status, 'scored');
    assert.equal(r.criteria.D2!.score, 10);
    assert.equal(r.criteria.D3!.status, 'unavailable'); // needs audio pitch
    assert.equal(r.criteria.F4!.score, 10);
    assert.equal(r.criteria.F1!.status, 'unavailable');
    assert.ok(r.total != null);
  });

  test('video + LLM: vision metrics mapped, evidence grounded, proxies listed', () => {
    const scores = scoreRubricReply(reply({ f1: { items: { hook: 4, topic: 3, roadmap: 3 }, evidence: ['why sleep matters for students'], suggestion: 'x' } }));
    const { input, meta } = buildRubricInput({ sessionId: 's', goal: 'pitching', lang: 'en', transcript: tr, body: body(), llm: scores, cfg, targetRangeS: [180, 300], hasScript: false });
    assert.equal(input.metrics!.audience_gaze_ratio, 0.75);
    assert.equal(input.metrics!.down_gaze_ratio, 0.15);
    assert.equal(input.metrics!.smile_ratio, 0.2);
    assert.equal(input.metrics!.active_gesture_ratio, 0.5);
    assert.equal(input.gates!.person_detected_ratio, 0.95);
    assert.deepEqual(meta.proxies, ['person_detected_ratio=face_visible_ratio', 'active_gesture_ratio=gesture_seconds_share']);
    assert.deepEqual(input.evidence!.C1, [{ t_start: 40, t_end: 46, note: 'looking_down' }]); // 2 s glance is not listed
    assert.equal(input.evidence!.F1![0]!.t_start, 0);
    const r = scoreSession(input, cfg);
    assert.equal(r.mode, 'pitching');
    assert.equal(r.criteria.F1!.score, 10);
    assert.equal(r.criteria.E3!.status, 'scored');
    assert.equal(r.criteria.C1!.weight, 15); // camera context: C2's 4 points → C1; C3 (not measured) → C1 too
    assert.equal(r.criteria.A1!.status, 'unavailable'); // posture states not measured yet
    assert.equal(r.groups.A_posture!.status, 'not_scored');
    assert.equal(r.partial, true);
  });

  test('a face visible under 70% of the time triggers the person gate', () => {
    const { input } = buildRubricInput({ sessionId: 's', goal: 'presentation', lang: 'en', transcript: tr, body: body({ faceVisibleRatio: 0.5 }), llm: null, cfg, targetRangeS: [180, 420], hasScript: false });
    const r = scoreSession(input, cfg);
    assert.ok(r.warnings.includes('low_person_detection'));
    assert.equal(r.groups.C_eye_contact!.status, 'not_scored');
  });

  test('downsampled gesture timeline (> 10 min) is not used', () => {
    const { input, meta } = buildRubricInput({ sessionId: 's', goal: 'presentation', lang: 'en', transcript: tr, body: body({ durationSec: 900 }), llm: null, cfg, targetRangeS: [180, 420], hasScript: false });
    assert.equal(input.metrics!.active_gesture_ratio, undefined);
    assert.ok(!meta.proxies.includes('active_gesture_ratio=gesture_seconds_share'));
  });

  test('Vietnamese: D1 skipped (rate range TBD), fillers from the Vietnamese list', () => {
    const vi = transcriptOf(Array(10).fill('ừm hôm nay mình sẽ nói về giấc ngủ của sinh viên nói chung là rất quan trọng.'), 200);
    const { input } = buildRubricInput({ sessionId: 's', goal: 'presentation', lang: 'vi', transcript: vi, body: null, llm: null, cfg, targetRangeS: [180, 420], hasScript: false });
    const r = scoreSession(input, cfg);
    assert.equal(r.criteria.D1!.status, 'unavailable');
    assert.equal(r.criteria.D1!.reason, 'tbd');
    assert.ok(input.metrics!.fillers_per_min! > 5);
    assert.ok(input.evidence!.D2!.some((e) => e.note === 'filler: nói chung là'));
  });

  test('key_point_coverage is only used when a script exists', () => {
    const scores = scoreRubricReply(reply({ key_point_coverage: 0.2 }));
    assert.equal(buildRubricInput({ sessionId: 's', goal: 'presentation', lang: 'en', transcript: tr, body: null, llm: scores, cfg, targetRangeS: [180, 420], hasScript: false }).input.metrics!.key_point_coverage, undefined);
    assert.equal(buildRubricInput({ sessionId: 's', goal: 'presentation', lang: 'en', transcript: tr, body: null, llm: scores, cfg, targetRangeS: [180, 420], hasScript: true }).input.metrics!.key_point_coverage, 0.2);
  });

  test('groundQuote finds the segment of a verbatim quote, ignores short or unknown quotes', () => {
    assert.deepEqual(groundQuote('Why sleep matters', tr.segments), { start: tr.segments[0]!.start, end: tr.segments[0]!.end });
    assert.equal(groundQuote('hi', tr.segments), null);
    assert.equal(groundQuote('completely unrelated sentence', tr.segments), null);
  });
});
