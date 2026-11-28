import { FILLERS, norm } from './lexicon.ts';
import type { Lang, Transcript, Word } from './types.ts';

/**
 * Vùng tốc độ dễ nghe theo ngôn ngữ (đơn vị: "từ" mà STT trả về mỗi phút).
 * Tiếng Việt: Whisper trả từng âm tiết là một từ, nên tốc độ tự nhiên cao hơn hẳn tiếng Anh. Vùng 170–230 tiếng/phút
 * là mức thuyết trình rõ ràng; dưới 130 nghe ngập ngừng, trên 260 dễ nuốt chữ. Tiếng Anh: 120–160 từ/phút.
 */
export const PACE = {
  vi: { lo: 170, hi: 230, spikeHi: 260, spikeLo: 130 },
  en: { lo: 120, hi: 160, spikeHi: 180, spikeLo: 100 },
} as const satisfies Record<Lang, { lo: number; hi: number; spikeHi: number; spikeLo: number }>;

export interface SpeechMetrics {
  lang: Lang; paceRange: [number, number];
  durationSec: number; wordCount: number; wpmAvg: number; wpmPerMinute: number[];
  fillers: { text: string; start: number }[]; fillerCount: number; fillerPerMin: number;
  longPauses: { start: number; durationSec: number }[]; longPausePerMin: number; repetitions: number;
}
export const clamp = (v: number, lo = 0, hi = 100) => Math.round(Math.max(lo, Math.min(hi, v)));

/** Khi STT không trả mốc thời gian từng từ: chia đều thời gian của mỗi đoạn cho các từ trong đoạn. */
export function wordsFrom(t: Transcript): Word[] {
  if (t.words.length) return t.words;
  return t.segments.flatMap((s) => {
    const ws = s.text.split(/\s+/).filter(Boolean), step = (s.end - s.start) / Math.max(ws.length, 1);
    return ws.map((w, i) => ({ word: w, start: s.start + i * step, end: s.start + (i + 1) * step }));
  });
}

/** Chỉ số giọng nói đo bằng code (không dùng LLM): tốc độ theo phút, từ đệm, ngắt nghỉ dài, lặp từ. */
export function speechMetrics(t: Transcript, lang: Lang, longPauseSec = 2.5): SpeechMetrics {
  const words = wordsFrom(t), dur = Math.max(t.durationSec, words.at(-1)?.end ?? 0, 1), minutes = dur / 60;
  const n = words.map((w) => norm(w.word));
  const lex = FILLERS[lang];
  const fillers: { text: string; start: number }[] = [];
  for (let i = 0; i < n.length; i++) {
    const p = lex.phrases.find((ph) => ph.every((x, k) => n[i + k] === x));
    if (p) { fillers.push({ text: p.join(' '), start: words[i]!.start }); i += p.length - 1; continue; }
    if (lex.single.includes(n[i]!)) fillers.push({ text: n[i]!, start: words[i]!.start });
  }
  const longPauses: { start: number; durationSec: number }[] = [];
  let repetitions = 0;
  for (let i = 1; i < words.length; i++) {
    const gap = words[i]!.start - words[i - 1]!.end;
    if (gap >= longPauseSec) longPauses.push({ start: Math.round(words[i - 1]!.end * 10) / 10, durationSec: Math.round(gap * 10) / 10 });
    if (n[i] && n[i] === n[i - 1] && !lex.single.includes(n[i]!)) repetitions++;
  }
  const buckets = Math.max(1, Math.ceil(dur / 60)), counts = new Array<number>(buckets).fill(0);
  words.forEach((w) => { counts[Math.min(buckets - 1, Math.floor(w.start / 60))]!++; });
  const lastLen = dur - (buckets - 1) * 60;
  const wpmPerMinute = counts.map((c, i) => Math.round(c / ((i === buckets - 1 ? Math.max(lastLen, 15) : 60) / 60)));
  return {
    lang, paceRange: [PACE[lang].lo, PACE[lang].hi],
    durationSec: Math.round(dur * 10) / 10, wordCount: words.length, wpmAvg: Math.round(words.length / minutes), wpmPerMinute,
    fillers, fillerCount: fillers.length, fillerPerMin: Math.round(fillers.length / minutes * 10) / 10,
    longPauses, longPausePerMin: Math.round(longPauses.length / minutes * 10) / 10, repetitions,
  };
}

/** Điểm tốc độ (thang 100): lệch khỏi vùng dễ nghe tính theo % để tiếng Việt và tiếng Anh được chấm công bằng như nhau. */
export function paceScore(m: SpeechMetrics) {
  const P = PACE[m.lang];
  const d = m.wpmAvg < P.lo ? (P.lo - m.wpmAvg) / P.lo : m.wpmAvg > P.hi ? (m.wpmAvg - P.hi) / P.hi : 0;
  const spikes = m.wpmPerMinute.filter((w) => w > P.spikeHi || w < P.spikeLo).length;
  return clamp(95 - d * 160 - spikes * 3, 30, 98);
}
export const fillerScore = (m: SpeechMetrics) => clamp(95 - Math.max(0, m.fillerPerMin - 0.5) * 14, 30, 98);
export const fluencyScore = (m: SpeechMetrics) => clamp(92 - m.fillerPerMin * 6 - m.longPausePerMin * 8 - (m.repetitions / Math.max(m.durationSec / 60, 1)) * 5, 35, 98);

/** Ghi chú về cách nói (mã + số liệu) để giao diện dịch theo ngôn ngữ hiển thị. */
export function deliveryNotes(m: SpeechMetrics) {
  const notes: { code: string; data: Record<string, number> }[] = [];
  const P = PACE[m.lang], range = { lo: P.lo, hi: P.hi };
  const fast = m.wpmPerMinute.findIndex((w) => w > P.spikeHi), slow = m.wpmPerMinute.findIndex((w) => w < P.spikeLo);
  if (m.wpmAvg > P.hi) notes.push({ code: 'pace_fast', data: { wpm: m.wpmAvg, ...range } });
  else if (m.wpmAvg < P.lo) notes.push({ code: 'pace_slow', data: { wpm: m.wpmAvg, ...range } });
  if (fast >= 0) notes.push({ code: 'pace_spike', data: { minute: fast + 1, wpm: m.wpmPerMinute[fast]! } });
  if (slow >= 0 && m.wpmPerMinute.length > 1) notes.push({ code: 'pace_drop', data: { minute: slow + 1, wpm: m.wpmPerMinute[slow]! } });
  if (m.fillerPerMin > 2) notes.push({ code: 'filler_high', data: { perMin: m.fillerPerMin, count: m.fillerCount } });
  if (m.longPausePerMin > 1.5) notes.push({ code: 'pauses_long', data: { count: m.longPauses.length } });
  return notes;
}

/**
 * Số liệu theo từng câu (đoạn STT) để AI chỉ ra đúng chỗ: tốc độ riêng của câu, từ đệm trong câu, khoảng lặng trước câu.
 * `rate` = số từ/phút trong chính câu đó (câu ngắn dưới 1,5 giây không đủ tin cậy → null).
 */
export interface SegmentFact { i: number; start: number; end: number; rate: number | null; fillers: string[]; pauseBefore: number }
export function segmentFacts(t: Transcript, m: SpeechMetrics): SegmentFact[] {
  const words = wordsFrom(t);
  return t.segments.map((s, i) => {
    const n = words.filter((w) => w.start >= s.start - 0.05 && w.start < s.end).length || s.text.split(/\s+/).filter(Boolean).length;
    const len = s.end - s.start;
    return {
      i, start: Math.round(s.start * 10) / 10, end: Math.round(s.end * 10) / 10,
      rate: len >= 1.5 ? Math.round(n / (len / 60)) : null,
      fillers: m.fillers.filter((f) => f.start >= s.start - 0.05 && f.start < s.end).map((f) => f.text),
      pauseBefore: i === 0 ? 0 : Math.max(0, Math.round((s.start - t.segments[i - 1]!.end) * 10) / 10),
    };
  });
}

/** Thống kê kịch bản (đo bằng code). */
export function scriptStats(text: string, target: [number, number]) {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const sentences = (text.match(/[^.!?…\n]+[.!?…]*/g) ?? []).map((s) => s.trim()).filter((s) => s.split(/\s+/).length > 1);
  const wc = text.split(/\s+/).filter(Boolean).length, estSec = Math.round(wc / 130 * 60);
  const long = sentences.filter((s) => s.split(/\s+/).length > 30);
  const numbers = (text.match(/\d+([.,]\d+)?/g) ?? []).length;
  const [lo, hi] = target, diffMin = estSec < lo * 60 ? (lo * 60 - estSec) / 60 : estSec > hi * 60 ? (estSec - hi * 60) / 60 : 0;
  return {
    wordCount: wc, paragraphs: paras.length, sentences: sentences.length, estSec, numbers,
    longSentences: long.slice(0, 5).map((s) => ({ text: s, words: s.split(/\s+/).length })),
    lengthScore: clamp(92 - diffMin * 16, 35, 98), wordingScore: clamp(92 - long.length * 8, 35, 98),
  };
}
