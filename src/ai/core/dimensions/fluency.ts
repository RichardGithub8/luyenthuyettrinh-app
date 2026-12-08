/**
 * Speech Fluency: filler words, word repetition, hesitations and pauses in the wrong place. Measured by code on the
 * RAW transcript (fillers kept) with word timestamps. The scoring LLM adds timestamped moments of type
 * filler / pause / clarity.
 */
import { fillerMetrics } from '../../../scoring/transcript.ts';
import { wordsFrom } from '../metrics.ts';
import type { GroundedMoment, GroundedUnclear } from '../schema.ts';
import type { FillerLists } from '../transcript-clean.ts';
import type { Lang, Transcript, Word } from '../types.ts';
import { FLUENCY, combine, lowerBetter } from './config.ts';
import { MOMENT_DIMENSION, T, bySeverity, momentFinding, mmss, r1, recommendationsFrom, segmentAt, whereAt } from './common.ts';
import type { DimensionResult, EvidenceItem, Finding, LlmDimensionNote } from './types.ts';

export interface FluencyInput {
  lang: Lang; transcript: Transcript; fillers: FillerLists;
  moments?: GroundedMoment[]; unclear?: GroundedUnclear[]; note?: LlmDimensionNote | null;
}

export interface Gap { start: number; end: number; durationSec: number }

/** Gaps between words. `boundary` = after sentence/clause punctuation or at the end of an ASR segment. */
export function wordGaps(words: Word[], segmentEnds: number[], minS: number): (Gap & { boundary: boolean })[] {
  const out: (Gap & { boundary: boolean })[] = [];
  for (let i = 1; i < words.length; i++) {
    const a = words[i - 1]!, b = words[i]!, gap = b.start - a.end;
    if (gap < minS) continue;
    const boundary = /[.,!?…;:]["'”’)]*$/.test(a.word.trim()) || segmentEnds.some((e) => e >= a.end - 0.3 && e <= b.start + 0.05);
    out.push({ start: r1(a.end), end: r1(b.start), durationSec: r1(gap), boundary });
  }
  return out;
}

export function measureFluency(t: Transcript, lists: FillerLists) {
  const words = wordsFrom(t), dur = Math.max(t.durationSec, words.at(-1)?.end ?? 0, 1), minutes = dur / 60;
  const base = { fillers: lists.fillers, contextDependent: lists.contextDependent };
  const f = fillerMetrics(words, dur, { ...base, countRepetitions: false });
  const withRep = fillerMetrics(words, dur, { ...base, countRepetitions: true });
  const fillerStarts = new Set(f.fillers.map((x) => x.start));
  const repetitions = withRep.fillers.filter((x) => !fillerStarts.has(x.start));
  const gaps = wordGaps(words, t.segments.map((s) => s.end), FLUENCY.hesitationGapS);
  const hesitations = gaps.filter((g) => !g.boundary);
  const longSilences = wordGaps(words, [], FLUENCY.longSilenceS).map(({ boundary: _b, ...g }) => g);
  const top = new Map<string, number>();
  f.fillers.forEach((x) => top.set(x.text, (top.get(x.text) ?? 0) + 1));
  return {
    durationSec: r1(dur), words: words.length,
    fillers: f.fillers, fillerCount: f.fillers.length, fillersPerMin: r1(f.fillers.length / minutes),
    topFillers: [...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3),
    repetitions, repetitionsPerMin: r1(repetitions.length / minutes),
    hesitations, hesitationsPerMin: r1(hesitations.length / minutes), longSilences,
  };
}
export type FluencyMeasures = ReturnType<typeof measureFluency>;

export function fluencyDimension(i: FluencyInput): DimensionResult {
  const L = (vi: string, en: string) => T(i.lang, vi, en);
  const m = measureFluency(i.transcript, i.fillers), segs = i.transcript.segments, C = FLUENCY;
  const components = [
    { id: 'fillers', score: lowerBetter(m.fillersPerMin, C.fillersPerMin.good, C.fillersPerMin.bad), weight: C.weights.fillers },
    { id: 'repetitions', score: lowerBetter(m.repetitionsPerMin, C.repetitionsPerMin.good, C.repetitionsPerMin.bad), weight: C.weights.repetitions },
    { id: 'hesitations', score: lowerBetter(m.hesitationsPerMin, C.hesitationsPerMin.good, C.hesitationsPerMin.bad), weight: C.weights.hesitations },
  ];
  const sev = (score: number) => Math.min(0.95, Math.max(0.3, (100 - score) / 70));
  const findings: Finding[] = [];

  if (m.fillersPerMin > C.fillersPerMin.good && m.fillerCount >= 2) {
    // Where: the sentence with the most fillers.
    const perSeg = segs.map((s) => m.fillers.filter((x) => x.start >= s.start - 0.05 && x.start < s.end).length);
    const k = perSeg.indexOf(Math.max(...perSeg)), seg = segs[k];
    const top = m.topFillers.map(([w, n]) => `"${w}" (${n})`).join(', ');
    findings.push({
      code: 'filler_rate', source: 'metric', severity: sev(components[0]!.score),
      what: L(`Bài có ${m.fillerCount} từ đệm, khoảng ${m.fillersPerMin} lần/phút (mức dễ nghe: dưới ${C.fillersPerMin.good}/phút). Dùng nhiều nhất: ${top}.`,
        `The talk has ${m.fillerCount} filler words, about ${m.fillersPerMin} per minute (easy to follow: under ${C.fillersPerMin.good}/min). Most used: ${top}.`),
      where: seg ? { start_sec: seg.start, end_sec: seg.end, quote: seg.text.trim().slice(0, 160) } : { start_sec: null, end_sec: null, quote: null },
      why: L('Từ đệm dày chen vào giữa ý làm người nghe khó theo mạch và lấn át thông điệp chính.', 'Frequent fillers break up your ideas, make the thread harder to follow and drown out the main message.'),
      how: L('Khi cần nghĩ, hãy im lặng nửa giây thay vì nói từ đệm. Nói lại câu này, dừng ngắn ở chỗ định nói từ đệm.', 'When you need a moment to think, pause silently for half a second instead of filling it. Say this sentence again, pausing where the filler was.'),
      drill: L(`Luyện 1 phút: kể lại ý chính của bài và tự ghi âm, đếm từ đệm. Mục tiêu dưới ${C.fillersPerMin.good} lần/phút.`, `1-minute drill: retell your main point, record it and count the fillers. Aim for under ${C.fillersPerMin.good} per minute.`),
    });
  }
  if (m.repetitionsPerMin > C.repetitionsPerMin.good && m.repetitions.length >= 2) {
    const ex = m.repetitions.slice(0, 3).map((x) => `"${x.text}" (${mmss(x.start)})`).join(', ');
    findings.push({
      code: 'repetition', source: 'metric', severity: sev(components[1]!.score),
      what: L(`Có ${m.repetitions.length} chỗ lặp từ liền nhau, ví dụ ${ex}.`, `${m.repetitions.length} immediate word repetitions, e.g. ${ex}.`),
      where: whereAt(segs, m.repetitions[0]!.start),
      why: L('Lặp từ nghe như đang vấp, làm câu thiếu dứt khoát.', 'Repeated words sound like stumbling and make sentences less decisive.'),
      how: L('Nghĩ trọn ý trước khi mở lời; nếu vấp, dừng lại rồi nói cả cụm từ đầu thay vì lặp lại một từ.', 'Form the whole thought before you start; if you stumble, pause and restart the phrase instead of repeating one word.'),
      drill: null,
    });
  }
  if (m.hesitationsPerMin > C.hesitationsPerMin.good && m.hesitations.length >= 2) {
    const longest = [...m.hesitations].sort((a, b) => b.durationSec - a.durationSec)[0]!;
    findings.push({
      code: 'hesitation', source: 'metric', severity: sev(components[2]!.score),
      what: L(`${m.hesitations.length} lần ngập ngừng giữa câu (khoảng lặng ≥ ${C.hesitationGapS} giây ở chỗ chưa hết ý). Dài nhất ${longest.durationSec} giây lúc ${mmss(longest.start)}.`,
        `${m.hesitations.length} hesitations mid-sentence (silences of ${C.hesitationGapS}s or more before the thought was finished). Longest: ${longest.durationSec}s at ${mmss(longest.start)}.`),
      where: whereAt(segs, longest.start, longest.end),
      why: L('Dừng giữa câu cắt đôi ý, người nghe tưởng bạn quên bài. Khoảng dừng nên rơi vào cuối câu hoặc trước ý quan trọng.', 'Stopping mid-sentence splits the idea and sounds like you lost your place. Pauses belong at the end of a sentence or before a key point.'),
      how: L('Nói trọn câu rồi mới dừng. Nếu cần nghĩ, dừng ở cuối câu trước đó.', 'Finish the sentence, then pause. If you need to think, pause at the end of the previous sentence.'),
      drill: L('Đọc to đoạn này, đánh dấu "/" ở cuối mỗi câu và chỉ được dừng ở dấu "/".', 'Read this part aloud, mark "/" at the end of each sentence and only pause at a "/".'),
    });
  }
  (i.moments ?? []).filter((x) => MOMENT_DIMENSION[x.type] === 'fluency').forEach((x, k) => findings.push(momentFinding(x, k)));
  const improvements = findings.sort(bySeverity);

  const evidence: EvidenceItem[] = [
    { id: 'fillers_per_min', label: L('Từ đệm mỗi phút', 'Fillers per minute'), value: m.fillersPerMin, unit: '/min' },
    { id: 'filler_count', label: L('Tổng số từ đệm', 'Filler words'), value: m.fillerCount },
    { id: 'repetitions', label: L('Lặp từ liền nhau', 'Immediate repetitions'), value: m.repetitions.length },
    { id: 'hesitations', label: L('Ngập ngừng giữa câu', 'Mid-sentence hesitations'), value: m.hesitations.length },
    ...m.fillers.slice(0, 8).map((x) => ({ id: 'filler', label: L('Từ đệm', 'Filler'), value: x.text, start_sec: r1(x.start), quote: segmentAt(segs, x.start)?.text.trim().slice(0, 160) ?? null })),
    ...m.hesitations.slice(0, 5).map((g) => ({ id: 'hesitation', label: L('Ngập ngừng', 'Hesitation'), value: g.durationSec, unit: 's', start_sec: g.start, end_sec: g.end, quote: segmentAt(segs, g.start)?.text.trim().slice(0, 160) ?? null })),
    ...m.longSilences.filter((g) => !m.hesitations.some((h) => h.start === g.start)).slice(0, 3).map((g) => ({ id: 'long_silence', label: L('Khoảng lặng dài', 'Long silence'), value: g.durationSec, unit: 's', start_sec: g.start, end_sec: g.end })),
    ...(i.unclear ?? []).slice(0, 6).map((u) => ({ id: 'unclear_word', label: L('Từ máy nghe chưa rõ (có thể do phát âm hoặc tiếng ồn)', 'Word the recogniser misheard (unclear pronunciation or noise)'), value: `${u.heard} → ${u.likely}`, start_sec: u.start_sec })),
  ];

  const strengths: string[] = [...(i.note?.strengths ?? []).filter(Boolean)];
  if (strengths.length < 3 && m.fillersPerMin <= C.fillersPerMin.good) strengths.push(L(`Ít từ đệm: ${m.fillersPerMin} lần/phút.`, `Few fillers: ${m.fillersPerMin} per minute.`));
  if (strengths.length < 3 && m.hesitationsPerMin <= C.hesitationsPerMin.good) strengths.push(L('Nói liền mạch, hầu như không ngập ngừng giữa câu.', 'Smooth delivery with almost no mid-sentence hesitation.'));

  const short = m.durationSec < C.minDurationS;
  return {
    key: 'fluency', score: combine(components), status: short ? 'partial' : 'ok', reason: short ? 'short_sample' : null,
    summary: i.note?.summary?.trim() || L(`Từ đệm ${m.fillersPerMin} lần/phút, ${m.repetitions.length} chỗ lặp từ, ${m.hesitations.length} lần ngập ngừng giữa câu.`, `${m.fillersPerMin} fillers per minute, ${m.repetitions.length} repetitions, ${m.hesitations.length} mid-sentence hesitations.`),
    strengths: strengths.slice(0, 3), improvements, recommendations: recommendationsFrom(improvements), evidence, components, unmeasured: [],
  };
}
