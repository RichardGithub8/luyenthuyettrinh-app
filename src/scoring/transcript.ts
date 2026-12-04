/**
 * Transcript-based metric extractors for the scoring engine (rubric D1, D2, D4, F4). Pure functions; every
 * parameter (window length, pause bounds, filler lists, rate range) is passed in from scoring_config.yaml.
 * Words need start/end times in seconds (Whisper word timestamps).
 */
import type { Interval } from './types.ts';

export interface TWord { word: string; start: number; end: number }
export interface TSegment { start: number; end: number; text: string }

/** Lower-case, NFC, strip punctuation (keeps letters, digits, apostrophes). */
export const normToken = (w: string) => w.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}']+/gu, '');

/** Speech intervals = word spans joined across gaps shorter than `maxGap` (pauses longer than that are excluded). */
export function speechIntervals(words: TWord[], maxGap: number): Interval[] {
  const out: Interval[] = [];
  for (const w of [...words].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && w.start - last.end <= maxGap) last.end = Math.max(last.end, w.end);
    else out.push({ start: w.start, end: Math.max(w.end, w.start) });
  }
  return out;
}

const overlap = (iv: Interval[], from: number, to: number) => iv.reduce((a, i) => a + Math.max(0, Math.min(i.end, to) - Math.max(i.start, from)), 0);

/**
 * D1. Rate (words or syllables per minute; Whisper returns Vietnamese syllables as words) per window, excluding pauses
 * longer than `excludePauseS`. A window counts only if it holds at least half a window of speech.
 *   windows_in_range_ratio = share of counted windows inside `range` (null if range is unknown or no window counted)
 *   rate_drift = |rate(2nd half) − rate(1st half)| / rate(1st half), halves split at the time midpoint of speech
 */
export function speakingRateMetrics(words: TWord[], o: { windowS: number; excludePauseS: number; range: [number, number] | null }) {
  if (!words.length) return { windows_in_range_ratio: null, rate_drift: null, windowRates: [] as number[] };
  const speech = speechIntervals(words, o.excludePauseS);
  const t0 = speech[0]!.start, t1 = speech[speech.length - 1]!.end;
  const rateIn = (from: number, to: number) => {
    const talk = overlap(speech, from, to), n = words.filter((w) => w.start >= from && w.start < to).length;
    return talk > 0 ? { rate: (n / talk) * 60, talk } : null;
  };
  const windowRates: number[] = [];
  for (let from = t0; from < t1; from += o.windowS) {
    const r = rateIn(from, Math.min(from + o.windowS, t1 + 1e-6));
    if (r && r.talk >= o.windowS / 2) windowRates.push(r.rate);
  }
  const inRange = o.range && windowRates.length ? windowRates.filter((x) => x >= o.range![0] && x <= o.range![1]).length / windowRates.length : null;
  const mid = (t0 + t1) / 2, a = rateIn(t0, mid), b = rateIn(mid, t1 + 1e-6);
  const drift = a && b && a.rate > 0 ? Math.abs(b.rate - a.rate) / a.rate : null;
  return { windows_in_range_ratio: inRange, rate_drift: drift, windowRates: windowRates.map((x) => Math.round(x)) };
}

/**
 * D2. Fillers from the YAML lists (longest phrase first). Context-dependent words ("so", "thì", "kiểu", ...) are NOT
 * counted here: the spec leaves them to an LLM, so they are skipped even if they also appear in the main list.
 * Word repetitions ("I I", "tôi tôi") are counted when `countRepetitions`.
 */
export function fillerMetrics(words: TWord[], durationS: number, o: { fillers: string[]; contextDependent: string[]; countRepetitions: boolean }) {
  const ctx = new Set(o.contextDependent.map(normToken));
  const phrases = o.fillers.map((f) => f.split(/\s+/).map(normToken).filter(Boolean))
    .filter((p) => p.length > 1 || (p.length === 1 && !ctx.has(p[0]!)))
    .sort((a, b) => b.length - a.length);
  const n = words.map((w) => normToken(w.word));
  const found: { text: string; start: number }[] = [];
  let repetitions = 0;
  for (let i = 0; i < n.length; i++) {
    if (!n[i]) continue;
    const p = phrases.find((ph) => ph.every((x, k) => n[i + k] === x));
    if (p) { found.push({ text: p.join(' '), start: words[i]!.start }); i += p.length - 1; continue; }
    if (o.countRepetitions && i > 0 && n[i] === n[i - 1] && !ctx.has(n[i]!)) { repetitions++; found.push({ text: `${n[i]} ${n[i]}`, start: words[i - 1]!.start }); }
  }
  const minutes = Math.max(durationS, 1) / 60;
  return { fillers_per_min: found.length / minutes, fillers: found, repetitions };
}

/**
 * D4. Pauses = gaps between consecutive words of at least `intentional[0]` seconds.
 * A pause is at a sentence boundary when the word before it ends with sentence punctuation or ends an ASR segment
 * whose text ends with sentence punctuation.
 *   boundary_pause_ratio       = boundary pauses / all pauses (null when there are no pauses)
 *   intentional_pauses_per_min = boundary pauses lasting within [intentional[0], intentional[1]] per minute
 *   long_silence_count         = gaps longer than `longSilenceS`
 */
export function pauseMetrics(words: TWord[], segments: TSegment[], durationS: number, o: { intentional: [number, number]; longSilenceS: number }) {
  const w = [...words].sort((a, b) => a.start - b.start);
  const SENT = /[.!?…。]["'”’)]*$/;
  const segEnds = segments.filter((s) => SENT.test(s.text.trim())).map((s) => s.end);
  const atBoundary = (prev: TWord, next: TWord) => SENT.test(prev.word.trim()) || segEnds.some((e) => e >= prev.end - 0.3 && e <= next.start + 0.05);
  let pauses = 0, boundary = 0, intentional = 0, long = 0;
  const longSilences: Interval[] = [];
  for (let i = 1; i < w.length; i++) {
    const gap = w[i]!.start - w[i - 1]!.end;
    if (gap > o.longSilenceS) { long++; longSilences.push({ start: w[i - 1]!.end, end: w[i]!.start }); }
    if (gap < o.intentional[0]) continue;
    pauses++;
    if (atBoundary(w[i - 1]!, w[i]!)) { boundary++; if (gap <= o.intentional[1]) intentional++; }
  }
  const minutes = Math.max(durationS, 1) / 60;
  return { boundary_pause_ratio: pauses ? boundary / pauses : null, intentional_pauses_per_min: intentional / minutes, long_silence_count: long, longSilences };
}

/** F4. Deviation from a target duration or target range (0 inside the range). */
export function durationDeviation(actualS: number, target: number | [number, number]): number {
  const [lo, hi] = typeof target === 'number' ? [target, target] : target;
  if (actualS < lo) return (lo - actualS) / lo;
  if (actualS > hi) return (actualS - hi) / hi;
  return 0;
}

/** Text of the transcript between two times (by segment start), for the opening / conclusion rubric prompts. */
export function textBetween(segments: TSegment[], from: number, to: number) {
  return segments.filter((s) => s.start >= from && s.start < to).map((s) => s.text.trim()).join(' ');
}
