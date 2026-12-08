/**
 * Vocal Delivery: speaking pace, pace changes, pausing for emphasis, intonation/pitch and volume.
 * Measured today: pace (whole talk and per sentence vs the speaker's own median) and where pauses fall.
 * NOT measured yet: pitch and volume (need audio-waveform features). The dimension is therefore always "partial"
 * and the UI says so; nothing is invented for the missing parts.
 */
import { PACE, paceScore, segmentFacts, wordsFrom, type SpeechMetrics } from '../metrics.ts';
import type { GroundedMoment } from '../schema.ts';
import type { Lang, Transcript } from '../types.ts';
import { DELIVERY, combine, higherBetter } from './config.ts';
import { MOMENT_DIMENSION, T, bySeverity, momentFinding, recommendationsFrom, mmss } from './common.ts';
import { wordGaps } from './fluency.ts';
import type { DimensionResult, EvidenceItem, Finding, LlmDimensionNote } from './types.ts';

export interface DeliveryInput { lang: Lang; transcript: Transcript; metrics: SpeechMetrics; moments?: GroundedMoment[]; note?: LlmDimensionNote | null }

export function deliveryDimension(i: DeliveryInput): DimensionResult {
  const L = (vi: string, en: string) => T(i.lang, vi, en);
  const m = i.metrics, P = PACE[m.lang], segs = i.transcript.segments, unit = m.lang === 'vi' ? L('tiếng/phút', 'syllables/min') : L('từ/phút', 'words/min');
  const pauses = wordGaps(wordsFrom(i.transcript), segs.map((s) => s.end), DELIVERY.pauseMinS);
  const boundaryRatio = pauses.length >= 3 ? pauses.filter((p) => p.boundary).length / pauses.length : null;
  const pace = paceScore(m);
  const components = [
    { id: 'pace', score: pace, weight: DELIVERY.weights.pace },
    { id: 'pausing', score: boundaryRatio == null ? null : higherBetter(boundaryRatio, DELIVERY.boundaryPauseRatio.good, DELIVERY.boundaryPauseRatio.bad), weight: DELIVERY.weights.pausing },
  ];
  const findings: Finding[] = [];
  const fast = m.wpmAvg > P.hi, slow = m.wpmAvg < P.lo;
  if (fast || slow) {
    const peak = m.wpmPerMinute.indexOf(fast ? Math.max(...m.wpmPerMinute) : Math.min(...m.wpmPerMinute));
    findings.push({
      code: fast ? 'pace_fast' : 'pace_slow', source: 'metric', severity: Math.min(0.95, Math.max(0.35, (100 - pace) / 60)),
      what: L(`Tốc độ trung bình ${m.wpmAvg} ${unit}, ${fast ? 'nhanh hơn' : 'chậm hơn'} vùng dễ nghe ${P.lo}–${P.hi}.`, `Average pace ${m.wpmAvg} ${unit}, ${fast ? 'faster' : 'slower'} than the comfortable ${P.lo}–${P.hi}.`),
      where: { start_sec: peak * 60, end_sec: Math.min((peak + 1) * 60, m.durationSec), quote: null },
      why: fast ? L('Nói nhanh khiến người nghe không kịp tiếp nhận ý và dễ nuốt chữ.', 'Speaking fast leaves listeners no time to take in each point and swallows words.')
        : L('Nói quá chậm làm bài nghe kéo dài và người nghe dễ mất tập trung.', 'Speaking too slowly drags the talk out and listeners drift away.'),
      how: fast ? L('Dừng ngắn sau mỗi câu và ngắt rõ trước con số, tên riêng, ý chính.', 'Pause briefly after each sentence and slow down before numbers, names and key points.')
        : L('Nối các câu ngắn thành một hơi, chỉ chậm lại ở ý quan trọng.', 'Join short phrases into one breath and slow down only for key points.'),
      drill: L(`Bật đồng hồ, đọc một đoạn 60 giây và đếm số ${m.lang === 'vi' ? 'tiếng' : 'từ'}; lặp lại đến khi nằm trong ${P.lo}–${P.hi}.`, `Time yourself reading a 60-second passage and count the words; repeat until you land in ${P.lo}–${P.hi}.`),
    });
  }
  // Sentences clearly faster/slower than the speaker's own median (only sentences ≥ 3 s, rates are unreliable below that).
  const facts = segmentFacts(i.transcript, m).filter((f) => f.rate != null && f.end - f.start >= 3);
  const rates = facts.map((f) => f.rate!).sort((a, b) => a - b), median = rates.length >= 4 ? rates[Math.floor(rates.length / 2)]! : null;
  const outliers = median ? facts.map((f) => ({ f, d: f.rate! / median - 1 })).filter((x) => Math.abs(x.d) >= DELIVERY.segmentDeviation).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 2) : [];
  for (const { f, d } of outliers) {
    const up = d > 0, pct = Math.round(Math.abs(d) * 100), seg = segs[f.i]!;
    findings.push({
      code: up ? 'segment_fast' : 'segment_slow', source: 'metric', severity: Math.min(0.7, 0.3 + Math.abs(d) / 2),
      what: L(`Câu lúc ${mmss(f.start)} ${up ? 'nhanh' : 'chậm'} hơn ${pct}% so với tốc độ thường của chính bạn (${f.rate} so với ${median} ${unit}).`, `The sentence at ${mmss(f.start)} is ${pct}% ${up ? 'faster' : 'slower'} than your own usual pace (${f.rate} vs ${median} ${unit}).`),
      where: { start_sec: seg.start, end_sec: seg.end, quote: seg.text.trim().slice(0, 160) },
      why: up ? L('Tăng tốc đột ngột thường làm mất ý quan trọng nhất trong câu.', 'Sudden speed-ups usually lose the most important part of the sentence.')
        : L('Chậm hẳn lại giữa bài làm nhịp nói bị hụt, nghe như đang ngập ngừng.', 'A sudden slow-down breaks the rhythm and sounds hesitant.'),
      how: up ? L('Nói lại câu này với nhịp như các câu khác, dừng một nhịp trước từ khóa.', 'Say this sentence again at your normal pace, with a beat of silence before the key word.')
        : L('Chuẩn bị trước ý của câu này để nói liền một hơi.', 'Prepare this sentence in advance so it comes out in one breath.'),
      drill: null,
    });
  }
  if (boundaryRatio != null && boundaryRatio < DELIVERY.boundaryPauseRatio.good) {
    const mid = pauses.filter((p) => !p.boundary).sort((a, b) => b.durationSec - a.durationSec)[0];
    findings.push({
      code: 'pause_placement', source: 'metric', severity: Math.min(0.7, 0.3 + (DELIVERY.boundaryPauseRatio.good - boundaryRatio)),
      what: L(`Chỉ ${Math.round(boundaryRatio * 100)}% khoảng dừng rơi vào cuối câu; phần còn lại nằm giữa câu.`, `Only ${Math.round(boundaryRatio * 100)}% of your pauses fall at the end of a sentence; the rest are mid-sentence.`),
      where: mid ? { start_sec: mid.start, end_sec: mid.end, quote: null } : { start_sec: null, end_sec: null, quote: null },
      why: L('Khoảng dừng đúng chỗ giúp nhấn ý và cho người nghe thời gian hiểu; dừng sai chỗ làm câu rời rạc.', 'Well-placed pauses emphasise a point and give listeners time to absorb it; misplaced ones fragment the sentence.'),
      how: L('Dừng có chủ đích: sau ý quan trọng và trước khi chuyển sang ý mới.', 'Pause on purpose: right after a key point and before moving to the next one.'),
      drill: null,
    });
  }
  (i.moments ?? []).filter((x) => MOMENT_DIMENSION[x.type] === 'delivery').forEach((x, k) => findings.push(momentFinding(x, k)));
  const improvements = findings.sort(bySeverity);

  const evidence: EvidenceItem[] = [
    { id: 'wpm_avg', label: L('Tốc độ trung bình', 'Average pace'), value: m.wpmAvg, unit },
    { id: 'pace_range', label: L('Vùng dễ nghe', 'Comfortable range'), value: `${P.lo}–${P.hi}`, unit },
    { id: 'wpm_per_minute', label: L('Tốc độ theo từng phút', 'Pace by minute'), value: m.wpmPerMinute.join(' · '), unit },
    { id: 'boundary_pause_ratio', label: L('Khoảng dừng ở cuối câu', 'Pauses at sentence ends'), value: boundaryRatio == null ? null : Math.round(boundaryRatio * 100), unit: '%' },
  ];
  const strengths: string[] = [...(i.note?.strengths ?? []).filter(Boolean)];
  if (strengths.length < 3 && !fast && !slow) strengths.push(L(`Tốc độ ${m.wpmAvg} ${unit}, nằm trong vùng dễ nghe.`, `Pace of ${m.wpmAvg} ${unit}, within the comfortable range.`));
  if (strengths.length < 3 && boundaryRatio != null && boundaryRatio >= DELIVERY.boundaryPauseRatio.good) strengths.push(L('Khoảng dừng chủ yếu rơi vào cuối câu, đúng chỗ.', 'Pauses mostly fall at sentence ends, where they belong.'));

  return {
    key: 'delivery', score: combine(components), status: 'partial', reason: 'pitch_volume_not_measured',
    summary: i.note?.summary?.trim() || L(`Tốc độ ${m.wpmAvg} ${unit} (vùng dễ nghe ${P.lo}–${P.hi}). Cao độ và âm lượng chưa được đo.`, `Pace ${m.wpmAvg} ${unit} (comfortable ${P.lo}–${P.hi}). Pitch and volume are not measured yet.`),
    strengths: strengths.slice(0, 3), improvements, recommendations: recommendationsFrom(improvements), evidence, components, unmeasured: [...DELIVERY.unmeasured],
  };
}
