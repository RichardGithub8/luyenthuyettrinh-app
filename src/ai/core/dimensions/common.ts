/** Helpers shared by the dimension modules. Pure. */
import type { GroundedMoment } from '../schema.ts';
import type { Lang, Segment } from '../types.ts';
import type { DimensionKey, Finding, Where } from './types.ts';

export const T = (lang: Lang, vi: string, en: string) => (lang === 'en' ? en : vi);
export const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const r1 = (n: number) => Math.round(n * 10) / 10;

/** Moment type (scoring LLM) → dimension. */
export const MOMENT_DIMENSION: Record<GroundedMoment['type'], DimensionKey> = {
  content: 'content', structure: 'content', wording: 'content',
  filler: 'fluency', pause: 'fluency', clarity: 'fluency',
  pace: 'delivery', emphasis: 'delivery',
  body: 'body',
};

/** Issue category (scoring LLM, whole-talk issues) → dimension. */
export const ISSUE_DIMENSION: Record<string, DimensionKey> = {
  content: 'content', structure: 'content', relevance: 'content', opening: 'content', closing: 'content', clarity: 'content', delivery: 'delivery',
};

export interface LlmIssue { category: string; title: string; detail: string; fix: string; quote?: string | null; start_sec?: number | null }

export function momentFinding(m: GroundedMoment, rank: number): Finding {
  return {
    what: m.what, why: m.why, how: m.redo, drill: m.drill ?? null, source: 'llm', severity: Math.max(0.3, 0.65 - rank * 0.05),
    where: { start_sec: m.start_sec, end_sec: m.end_sec, quote: m.quote ?? null },
  };
}

export function issueFinding(i: LlmIssue, rank: number, segments: Segment[]): Finding {
  const seg = i.start_sec != null ? segments.find((s) => s.start === i.start_sec) : undefined;
  return {
    what: i.title, why: i.detail, how: i.fix, drill: null, source: 'llm', severity: Math.max(0.4, 0.75 - rank * 0.07),
    where: { start_sec: i.start_sec ?? null, end_sec: seg?.end ?? null, quote: i.quote ?? null },
  };
}

/** The segment containing time t (or the nearest one before it). */
export function segmentAt(segments: Segment[], t: number): Segment | null {
  let best: Segment | null = null;
  for (const s of segments) { if (s.start <= t + 0.05) best = s; else break; }
  return best && t <= best.end + 1 ? best : null;
}

export const whereAt = (segments: Segment[], start: number, end?: number): Where => {
  const s = segmentAt(segments, start);
  return { start_sec: r1(start), end_sec: end != null ? r1(end) : s ? s.end : null, quote: s ? s.text.trim().slice(0, 160) : null };
};

/** Up to n practice recommendations: drills first, then the "how" of the most severe findings. Deduplicated. */
export function recommendationsFrom(findings: Finding[], n = 3): string[] {
  const out: string[] = [];
  const add = (x: string | null | undefined) => { const v = x?.trim(); if (v && !out.includes(v) && out.length < n) out.push(v); };
  [...findings].sort((a, b) => b.severity - a.severity).forEach((f) => add(f.drill));
  [...findings].sort((a, b) => b.severity - a.severity).forEach((f) => add(f.how));
  return out;
}

export const bySeverity = (a: Finding, b: Finding) => b.severity - a.severity;
