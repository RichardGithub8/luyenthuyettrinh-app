/**
 * Raw vs clean transcript.
 *   raw   = exactly what speech recognition returned (fillers, repetitions and false starts kept). Used for Fluency
 *           and Vocal Delivery, where disfluencies ARE the signal.
 *   clean = raw with hesitation fillers and immediate word repetitions removed. Used for Content & Structure, so the
 *           content judge is not distracted by "ừm… à…".
 * Timestamps are untouched: clean segments keep the raw segment's start/end, so evidence always points to the
 * real moment in the recording. Pure, no I/O. The STT model is NOT changed here; any provider that returns a
 * `Transcript` (text, segments, optional word timestamps) can be cleaned the same way.
 *
 * Filler lists come from scoring/scoring_config.yaml (criterion D2) so the rubric engine, the Fluency dimension and
 * the cleaner count the same words. Context-dependent words (vi "thì", "là", "kiểu"; en "so", "like") are never
 * removed or counted automatically: they are often meaningful.
 */
import { defaultScoringConfig } from '../../scoring/default-config.ts';
import type { Lang, Segment, Transcript } from './types.ts';

export interface FillerLists { fillers: string[]; contextDependent: string[] }
export interface CleanTranscript { text: string; segments: Segment[]; removed: number }

const tok = (w: string) => w.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}']+/gu, '');

/** Filler lists for a language from the bundled scoring config (D2). */
export function fillerLists(lang: Lang): FillerLists {
  const cfg = defaultScoringConfig();
  const d2 = cfg.criterionOrder.map((id) => cfg.criteria[id]!).find((c) => c.metrics.some((m) => m.id === 'fillers_per_min'));
  const lists = (d2?.params?.fillers ?? {}) as Record<string, string[] | undefined>;
  return { fillers: lists[lang] ?? [], contextDependent: lists[`${lang}_context_dependent`] ?? [] };
}

/**
 * Hesitation fillers that are safe to drop for content analysis: single tokens from the list that are not
 * context-dependent. Multi-word discourse markers ("nói chung là", "you know") are dropped too. Vietnamese "à"/"ừ"
 * at the very end of a sentence are question/answer particles, so a sentence-final one is kept.
 */
export function cleanSegmentText(text: string, lists: FillerLists): { text: string; removed: number } {
  const ctx = new Set(lists.contextDependent.map(tok));
  const phrases = lists.fillers.map((f) => f.split(/\s+/).map(tok).filter(Boolean))
    .filter((p) => p.length > 1 || (p.length === 1 && !ctx.has(p[0]!)))
    .sort((a, b) => b.length - a.length);
  const raw = text.split(/\s+/).filter(Boolean), n = raw.map(tok);
  const keep: string[] = [];
  let removed = 0;
  for (let i = 0; i < raw.length; i++) {
    if (!n[i]) { keep.push(raw[i]!); continue; }
    const p = phrases.find((ph) => ph.every((x, k) => n[i + k] === x));
    const last = i + (p?.length ?? 1) >= raw.length || /[.!?…]$/.test(raw[i + (p?.length ?? 1) - 1]!);
    if (p && !(p.length === 1 && last && (n[i] === 'à' || n[i] === 'ừ'))) {
      // Keep sentence punctuation that was attached to the dropped filler ("ừm." → ".").
      const tail = raw[i + p.length - 1]!.match(/[.!?…]+$/)?.[0];
      if (tail && keep.length) keep[keep.length - 1] = keep[keep.length - 1]!.replace(/[,;:]+$/, '') + tail;
      removed += p.length; i += p.length - 1; continue;
    }
    if (i > 0 && n[i] === n[i - 1] && !ctx.has(n[i]!) && keep.length && tok(keep[keep.length - 1]!) === n[i]) { removed++; continue; }
    keep.push(raw[i]!);
  }
  let out = keep.join(' ').replace(/^[,;:\s]+/, '').replace(/\s+([,.!?…])/g, '$1').replace(/,{2,}/g, ',').trim();
  if (out) out = out[0]!.toUpperCase() + out.slice(1);
  return { text: out, removed };
}

export function cleanTranscript(t: Transcript, lists: FillerLists): CleanTranscript {
  let removed = 0;
  const segments = t.segments.map((s) => { const c = cleanSegmentText(s.text, lists); removed += c.removed; return { start: s.start, end: s.end, text: c.text }; });
  return { text: segments.map((s) => s.text).filter(Boolean).join(' '), segments, removed };
}
