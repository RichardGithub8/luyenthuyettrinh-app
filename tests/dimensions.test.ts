import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSegmentText, cleanTranscript, fillerLists } from '../src/ai/core/transcript-clean.ts';
import { bodyDimension, buildOverview, contentDimension, deliveryDimension, fluencyDimension, measureFluency, overallScore, DIMENSION_KEYS, type DimensionKey, type DimensionResult } from '../src/ai/core/dimensions/index.ts';
import { lowerBetter, higherBetter, combine } from '../src/ai/core/dimensions/config.ts';
import { speechMetrics } from '../src/ai/core/metrics.ts';
import { buildSpeechReport } from '../src/ai/core/report.ts';
import { mockSpeechScoring, mockTranscript } from '../src/ai/core/mock.ts';
import { parseLlmJson, SpeechScoringSchema, groundMoments } from '../src/ai/core/schema.ts';
import { buildSpeechMessagesV3, PROMPT_VERSION_V3 } from '../src/ai/core/prompts/scoring.v3.ts';
import { segmentFacts } from '../src/ai/core/metrics.ts';
import type { BodyMetrics } from '../src/ai/core/body.ts';
import type { Transcript } from '../src/ai/core/types.ts';

const persona = { name: 'Coach', role: 'speaking coach', focus: 'clarity', questions: [] };
const VI = fillerLists('vi'), EN = fillerLists('en');

/** Build a transcript: each sentence is spoken word by word at `step` seconds, `gap` seconds of silence between sentences. */
function talk(sentences: string[], o: { step?: number; gap?: number; lang?: string; midGaps?: Record<string, number> } = {}): Transcript {
  const step = o.step ?? 0.3, gap = o.gap ?? 0.8, words: Transcript['words'] = [], segments: Transcript['segments'] = [];
  let t = 0.5;
  for (const s of sentences) {
    const start = t;
    for (const w of s.split(' ')) {
      t += o.midGaps?.[w] ?? 0;
      words.push({ word: w, start: t, end: t + step * 0.9 }); t += step;
    }
    segments.push({ start: Math.round(start * 100) / 100, end: Math.round(t * 100) / 100, text: s });
    t += gap;
  }
  return { text: sentences.join(' '), durationSec: Math.ceil(t), language: o.lang ?? 'vi', segments, words };
}

const BODY: BodyMetrics = { version: 1, durationSec: 120, samples: 120, eyeContactRatio: 0.8, handsVisibleRatio: 0.7, gestureRatePerMin: 8, postureShiftsPerMin: 1, avgShoulderTiltDeg: 2, smileRatio: 0.2, faceVisibleRatio: 0.95, lookDownRatio: 0.05 };

// ---------------- raw vs clean transcript

test('clean transcript: drops hesitation fillers and repeated words, keeps meaning words and timing', () => {
  assert.equal(cleanSegmentText('Ừm, hôm nay em em sẽ, à, trình bày về AI.', VI).text, 'Hôm nay em sẽ, trình bày về AI.');
  // sentence-final "à" is a question particle in Vietnamese, kept
  assert.equal(cleanSegmentText('Anh đi rồi à?', VI).text, 'Anh đi rồi à?');
  // context-dependent words ("thì", "là") are never removed
  assert.equal(cleanSegmentText('Cái này thì là quan trọng', VI).text, 'Cái này quan trọng');
  assert.equal(cleanSegmentText('Kết quả là tốt', VI).text, 'Kết quả là tốt');
  assert.equal(cleanSegmentText('Um, so I I think, you know, it works.', EN).text, 'So I think, it works.');
  const t = talk(['Ừm xin chào các bạn.', 'Hôm nay à em nói về AI.']);
  const c = cleanTranscript(t, VI);
  assert.deepEqual(c.segments.map((s) => [s.start, s.end]), t.segments.map((s) => [s.start, s.end]));
  assert.equal(c.removed, 2);
  assert.equal(c.text, 'Xin chào các bạn. Hôm nay em nói về AI.');
});

// ---------------- scoring helpers

test('lowerBetter / higherBetter / combine', () => {
  assert.equal(lowerBetter(2, 2, 8), 95);
  assert.equal(lowerBetter(8, 2, 8), 40);
  assert.equal(lowerBetter(100, 2, 8), 20);
  assert.equal(higherBetter(0.7, 0.7, 0.3), 95);
  assert.equal(higherBetter(0.3, 0.7, 0.3), 40);
  assert.equal(combine([{ score: 80, weight: 1 }, { score: null, weight: 3 }]), 80);
  assert.equal(combine([{ score: null, weight: 1 }]), null);
});

// ---------------- fluency

const FILLERY = Array.from({ length: 12 }, (_, i) => (i === 3 ? 'Ừm ừm à em nghĩ là ờ cái này ừm khá hay' : `Câu số ${i} nói về một ý ừm khá rõ ràng`));
const CLEAN = Array.from({ length: 12 }, (_, i) => `Câu số ${i} nói về một ý khá rõ ràng và mạch lạc`);

test('fluency: filler rate finding points to the sentence with the most fillers', () => {
  const t = talk(FILLERY);
  const d = fluencyDimension({ lang: 'vi', transcript: t, fillers: VI });
  const f = d.improvements.find((x) => x.code === 'filler_rate');
  assert.ok(f, 'filler finding');
  assert.equal(f.where.start_sec, t.segments[3]!.start);
  assert.match(f.where.quote!, /em nghĩ/);
  assert.ok(f.what && f.why && f.how, 'what / why / how');
  assert.equal(d.status, 'ok');
  const clean = fluencyDimension({ lang: 'vi', transcript: talk(CLEAN), fillers: VI });
  assert.ok(clean.score! > d.score!, `${clean.score} > ${d.score}`);
  assert.equal(clean.improvements.length, 0);
  assert.ok(clean.strengths.some((s) => /Ít từ đệm/.test(s)));
});

test('fluency: mid-sentence gaps are hesitations, gaps between sentences are not', () => {
  const t = talk(['Hôm nay em sẽ trình bày về dự án', 'Dự án giúp sinh viên tìm phòng'], { gap: 2, midGaps: { 'trình': 1.5, 'tìm': 2 } });
  const m = measureFluency(t, VI);
  assert.equal(m.hesitations.length, 2);
  assert.ok(m.hesitations.every((h) => h.durationSec >= 1.2));
  const d = fluencyDimension({ lang: 'en', transcript: t, fillers: VI });
  const h = d.improvements.find((x) => x.code === 'hesitation');
  assert.ok(h && h.where.start_sec != null && /dự án|Dự án/.test(h.where.quote ?? ''));
  assert.equal(d.status, 'partial', 'short sample');
  assert.equal(d.reason, 'short_sample');
});

// ---------------- delivery

test('delivery: always partial (pitch and volume not measured), flags a fast average pace', () => {
  const t = talk(Array.from({ length: 30 }, (_, i) => `câu ${i} có khá nhiều tiếng được nói rất nhanh liên tục`), { step: 0.18, gap: 0.3 });
  const m = speechMetrics(t, 'vi');
  const d = deliveryDimension({ lang: 'vi', transcript: t, metrics: m });
  assert.equal(d.status, 'partial');
  assert.deepEqual(d.unmeasured, ['pitch', 'volume']);
  assert.ok(m.wpmAvg > 230, `wpm ${m.wpmAvg}`);
  assert.ok(d.improvements.some((x) => x.code === 'pace_fast'));
  assert.ok(d.evidence.some((e) => e.id === 'wpm_avg' && e.value === m.wpmAvg));
  assert.match(d.summary, /Cao độ và âm lượng chưa được đo/);
});

test('delivery: a sentence much faster than the speaker\'s own median is reported with its timestamp', () => {
  const sentences = Array.from({ length: 10 }, (_, i) => `đây là câu số ${i} nói với tốc độ bình thường và khá đều đặn như mọi câu khác trong bài này`);
  const t = talk(sentences, { step: 0.33 });
  // squeeze sentence 6 to twice the speed
  const s6 = t.segments[6]!, ws = t.words.filter((w) => w.start >= s6.start && w.start < s6.end);
  ws.forEach((w, k) => { w.start = s6.start + k * 0.2; w.end = w.start + 0.18; });
  s6.end = Math.round((ws.at(-1)!.end) * 100) / 100;
  const d = deliveryDimension({ lang: 'en', transcript: t, metrics: speechMetrics(t, 'vi') });
  const f = d.improvements.find((x) => x.code === 'segment_fast');
  assert.ok(f, JSON.stringify(d.improvements.map((x) => x.code)));
  assert.equal(f.where.start_sec, s6.start);
});

// ---------------- body

test('body: audio only and face mostly out of frame are unavailable, never a fake score', () => {
  const a = bodyDimension({ lang: 'vi', isVideo: false, body: null, segments: [] });
  assert.equal(a.status, 'unavailable'); assert.equal(a.score, null); assert.equal(a.reason, 'no_video');
  const n = bodyDimension({ lang: 'vi', isVideo: true, body: null, segments: [] });
  assert.equal(n.reason, 'no_body_metrics');
  const f = bodyDimension({ lang: 'en', isVideo: true, body: { ...BODY, faceVisibleRatio: 0.3 }, segments: [] });
  assert.equal(f.status, 'unavailable'); assert.equal(f.reason, 'person_not_visible'); assert.equal(f.score, null);
});

test('body: smile/expression does not change the score; low eye contact gives a timestamped finding', () => {
  const segs = talk(['Mở đầu bài nói', 'Con số quan trọng nhất là 45%', 'Kết luận']).segments;
  const a = bodyDimension({ lang: 'vi', isVideo: true, body: BODY, segments: segs });
  const b = bodyDimension({ lang: 'vi', isVideo: true, body: { ...BODY, smileRatio: 0 }, segments: segs });
  assert.equal(a.score, b.score);
  assert.equal(a.status, 'ok');
  assert.ok(!a.components.some((c) => /smile|expression/.test(c.id)));
  const low = bodyDimension({ lang: 'vi', isVideo: true, segments: segs, body: { ...BODY, eyeContactRatio: 0.3, awayIntervals: [{ from: segs[1]!.start + 0.1, to: segs[1]!.start + 4, kind: 'down' }] } });
  const eye = low.improvements.find((x) => x.code === 'eye_contact');
  assert.ok(eye);
  assert.match(eye.where.quote ?? '', /45%/);
  assert.ok(low.score! < a.score!);
  assert.ok(low.evidence.some((e) => e.id === 'look_away' && e.start_sec != null));
});

test('body: body-coach text is used when present, expression moments are dropped', () => {
  const segs = talk(['Một', 'Hai']).segments;
  const coach = {
    summary: 'Coach summary', strengths: ['Giữ vai thẳng'], confidence_note: null, top_priority: { dimension: 'eye' as const, action: 'x', drill: 'y' },
    dimensions: [{ key: 'eye' as const, level: 2, headline: 'Nhìn xuống ghi chú nhiều', evidence: 'e', why: 'w', fix: 'f', drill: 'd' }],
    moments: [{ from: 1, to: 2, dimension: 'expression' as const, observation: 'o', fix: 'f' }, { from: 1, to: 2, dimension: 'eye' as const, observation: 'Nhìn xuống lúc 00:01', fix: 'Nhìn lên' }],
  };
  const d = bodyDimension({ lang: 'vi', isVideo: true, body: { ...BODY, eyeContactRatio: 0.3 }, segments: segs, coach });
  assert.equal(d.summary, 'Coach summary');
  assert.equal(d.improvements.find((x) => x.code === 'eye_contact')!.what, 'Nhìn xuống ghi chú nhiều');
  assert.equal(d.improvements.filter((x) => x.source === 'body_coach' && !x.code).length, 1);
});

// ---------------- content

const CRIT = { content: { score: 70, reason: 'r1' }, structure: { score: 60, reason: 'r2' }, relevance: { score: 90, reason: 'r3' } };

test('content: unavailable without LLM criteria; routes only content issues/moments; blends rubric items', () => {
  assert.equal(contentDimension({ lang: 'vi', segments: [], criteria: null, issues: [], moments: [], rewrites: [] }).status, 'unavailable');
  const moments = [
    { seg: 0, type: 'structure' as const, quote: null, what: 'w1', why: 'y', redo: 'r', drill: null, start_sec: 1, end_sec: 2 },
    { seg: 1, type: 'filler' as const, quote: null, what: 'w2', why: 'y', redo: 'r', drill: null, start_sec: 3, end_sec: 4 },
  ];
  const issues = [{ category: 'opening', title: 'No hook', detail: 'd', fix: 'f', quote: null, start_sec: null }, { category: 'delivery', title: 'Fast', detail: 'd', fix: 'f' }];
  const d = contentDimension({ lang: 'en', segments: [], criteria: CRIT, issues, moments, rewrites: [] });
  assert.equal(d.score, Math.round(70 * 0.4 + 60 * 0.35 + 90 * 0.25));
  assert.deepEqual(d.improvements.map((x) => x.what).sort(), ['No hook', 'w1']);
  const rubric = { llm_opening_score: 10, llm_structure_score: 10, llm_conclusion_score: 10, llm_connection_score: 10, self_deprecation_count: 0, key_point_coverage: null,
    items: {} as never, evidence: { e3: [], f1: ['q'], f2: [], f3: [] }, suggestions: { e3: '', f1: 'Hook', f2: '', f3: '' }, self_deprecation_quotes: [] };
  const withRubric = contentDimension({ lang: 'en', segments: [], criteria: CRIT, issues: [], moments: [], rewrites: [], rubric });
  assert.equal(withRubric.score, Math.round(d.score! * 0.75 + 100 * 0.25));
  assert.ok(withRubric.evidence.some((e) => e.id === 'rubric_opening' && e.quote === 'q'));
});

// ---------------- overall + overview

const dim = (key: DimensionKey, score: number | null, status: DimensionResult['status'] = 'ok', imps: string[] = []): DimensionResult => ({
  key, score, status, reason: null, summary: '', strengths: [`${key} good`], recommendations: [], evidence: [], components: [], unmeasured: [],
  improvements: imps.map((w, k) => ({ what: w, why: 'y', how: 'h', drill: null, source: 'metric', severity: 0.8 - k * 0.1, where: { start_sec: null, end_sec: null, quote: null } })),
});

test('overall: weighted mean of available dimensions, renormalised; unavailable when content is missing', () => {
  const all = { content: dim('content', 80), fluency: dim('fluency', 60), delivery: dim('delivery', 70, 'partial'), body: dim('body', 90) };
  const o = overallScore(all);
  assert.equal(o.score, Math.round((80 * 35 + 60 * 20 + 70 * 20 + 90 * 25) / 100));
  assert.equal(o.status, 'partial');
  const audio = overallScore({ ...all, body: dim('body', null, 'unavailable') });
  assert.equal(audio.score, Math.round((80 * 35 + 60 * 20 + 70 * 20) / 75));
  assert.equal(audio.reason, 'missing:body');
  assert.ok(Math.abs(Object.values(audio.weights).reduce((a, x) => a + x!, 0) - 1) < 0.01);
  const none = overallScore({ ...all, content: dim('content', null, 'unavailable') });
  assert.equal(none.score, null); assert.equal(none.status, 'unavailable');
});

test('overview: one improvement per dimension first, weakest dimension first; strengths filled to 3', () => {
  const dims = { content: dim('content', 80, 'ok', ['c1', 'c2']), fluency: dim('fluency', 50, 'ok', ['f1', 'f2']), delivery: dim('delivery', 70, 'ok', []), body: dim('body', 60, 'ok', ['b1']) };
  const ov = buildOverview(dims, { summary: 'S', strengths: ['LLM strength'] });
  assert.deepEqual(ov.improvements.map((x) => `${x.dimension}:${x.what}`), ['fluency:f1', 'body:b1', 'content:c1']);
  assert.deepEqual(ov.strengths, ['LLM strength', 'content good', 'fluency good']);
  assert.equal(DIMENSION_KEYS.length, 4);
});

// ---------------- prompt v3 + schema

test('prompt v3: content judged on clean text, spoken fillers in tags, observable-behaviour rule, audio-only note', () => {
  const t = talk(['Ừm xin chào các bạn.', 'Hôm nay à em nói về AI.']), m = speechMetrics(t, 'vi'), c = cleanTranscript(t, VI);
  const msgs = buildSpeechMessagesV3({ goalName: 'presentation', persona, title: 'AI', uiLang: 'vi', speechLang: 'vi', segments: t.segments, cleanText: c.segments.map((x) => x.text), metrics: m, facts: segmentFacts(t, m), body: null });
  assert.equal(PROMPT_VERSION_V3, 'scoring-v3');
  assert.match(msgs[1]!.content, /\] Xin chào các bạn\./);
  assert.match(msgs[1]!.content, /spoken fillers: ừm/);
  assert.match(msgs[0]!.content, /Never infer or mention personality, confidence/);
  assert.match(msgs[0]!.content, /audio only: write nothing about body language/);
  assert.match(msgs[0]!.content, /Pitch and volume are NOT measured/);
  assert.doesNotMatch(msgs[0]!.content, /audience_questions/);
});

test('schema: v2 replies still parse; v3 dimension notes and up to 10 moments accepted; clean-text quotes ground', () => {
  const base = { summary: 's', criteria: CRIT, strengths: [], issues: [], rewrites: [] };
  assert.ok(parseLlmJson(JSON.stringify(base), SpeechScoringSchema));
  const moments = Array.from({ length: 10 }, (_, k) => ({ seg: k % 2, type: 'filler', quote: k === 0 ? 'Xin chào các bạn' : null, what: 'w', why: 'y', redo: 'r', drill: null }));
  const v3 = parseLlmJson(JSON.stringify({ ...base, moments, dimension_notes: { fluency: { summary: 'ok', strengths: ['a'] } } }), SpeechScoringSchema);
  assert.equal(v3.moments.length, 10);
  assert.equal(v3.dimension_notes?.fluency?.summary, 'ok');
  const c = cleanTranscript(talk(['Ừm xin chào các bạn.', 'Hai.']), VI);
  assert.equal(groundMoments(v3, c.segments).moments[0]!.quote, 'Xin chào các bạn');
});

// ---------------- full report (mock LLM, video)

test('report v3: four dimensions, dim_* criteria, legacy criteria kept, overall from dimensions', () => {
  const tr = mockTranscript('presentation', 'vi', 150), m = speechMetrics(tr, 'vi');
  const llm = parseLlmJson(JSON.stringify(mockSpeechScoring({ transcript: tr, title: 'AI trong giáo dục', uiLang: 'vi', persona })), SpeechScoringSchema);
  const r = buildSpeechReport({ goal: 'presentation', uiLang: 'vi', transcript: tr, metrics: m, body: BODY, llm: groundMoments(llm, tr.segments), isVideo: true });
  const fb = r.feedback;
  assert.deepEqual(Object.keys(fb.dimensions), ['content', 'fluency', 'delivery', 'body']);
  for (const k of DIMENSION_KEYS) assert.equal(r.criteria[`dim_${k}`], fb.dimensions[k].score);
  for (const k of ['content', 'structure', 'relevance', 'pace', 'fluency', 'filler', 'body']) assert.ok(k in r.criteria, `legacy ${k}`);
  assert.equal(r.overall, fb.overall.score);
  assert.ok(r.overall! >= 30 && r.overall! <= 98);
  assert.equal(fb.overall.status, 'partial', 'delivery is partial');
  assert.ok(fb.overview.improvements.length >= 1 && fb.overview.improvements.length <= 3);
  assert.ok(fb.overview.strengths.length <= 3);
  // mock transcript has "ừm"/"à" → fluency finding, and the clean transcript is stored alongside the raw one
  assert.ok(fb.dimensions.fluency.improvements.some((x) => x.code === 'filler_rate'));
  assert.equal(r.transcript.clean.length, tr.segments.length);
  assert.ok(!r.transcript.clean.join(' ').includes('ừm'));
  assert.ok(!fb.delivery_notes.some((n) => n.code === 'expression_flat'));
});
