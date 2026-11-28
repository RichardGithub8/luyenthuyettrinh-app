/**
 * AI huấn luyện ngôn ngữ cơ thể: nhận số đo MediaPipe (+ ánh mắt từng câu nếu có bản chép lời) và mức 1–5 do code
 * tính theo thang chấm (body-rubric.ts), trả về nhận xét kiểu huấn luyện viên chuyên nghiệp bằng JSON.
 *
 * Phần "có thể tinh chỉnh" (system prompt, ví dụ mẫu) nằm ở body-coach.config.ts và do AI Trainer
 * (trainer/body) tối ưu; phần cố định ở đây gồm thang chấm, định dạng JSON và các luật không được phá.
 * checkBodyCoach() là bộ kiểm tra tất định dùng chung cho sản phẩm (lọc output hỏng) và Trainer (chấm điểm).
 */
import { z } from 'zod';
import { BODY_DIMS, RUBRIC, measurementConfidence, rubricLevels, type BodyDim, type BodyFeatures } from '../body-rubric.ts';
import { BODY_COACH_CONFIG, type BodyCoachConfig } from './body-coach.config.ts';

export interface ChatMsg { role: 'system' | 'user' | 'assistant'; content: string }
const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const pct = (x: number | undefined) => (x == null ? null : Math.round(x * 100));

export const BodyCoachSchema = z.object({
  summary: z.string().min(1).max(500),
  dimensions: z.array(z.object({
    key: z.enum(['eye', 'posture', 'gestures', 'expression']),
    level: z.number().int().min(1).max(5).nullable(),
    headline: z.string().min(1).max(140),
    evidence: z.string().max(350),
    why: z.string().max(350),
    fix: z.string().max(350),
    drill: z.string().max(350).nullable(),
  })).length(4),
  top_priority: z.object({ dimension: z.enum(['eye', 'posture', 'gestures', 'expression', 'setup']), action: z.string().min(1).max(350), drill: z.string().max(350) }),
  moments: z.array(z.object({ from: z.number().min(0), to: z.number().min(0), dimension: z.enum(['eye', 'posture', 'gestures', 'expression']), observation: z.string().max(240), fix: z.string().max(240) })).max(6),
  strengths: z.array(z.string().max(200)).max(3),
  confidence_note: z.string().max(400).nullable(),
});
export type BodyCoach = z.infer<typeof BodyCoachSchema>;

export const BODY_SCHEMA_TEXT = `{"summary": string, "dimensions": [{"key": "eye"|"posture"|"gestures"|"expression", "level": 1-5|null, "headline": string, "evidence": string, "why": string, "fix": string, "drill": string|null}] (exactly 4, in the order eye, posture, gestures, expression), "top_priority": {"dimension": "eye"|"posture"|"gestures"|"expression"|"setup", "action": string, "drill": string}, "moments": [{"from": seconds, "to": seconds, "dimension": ..., "observation": string, "fix": string}], "strengths": string[], "confidence_note": string|null}`;

/** Luật cố định (không cho Trainer sửa): đảm bảo đúng dữ liệu, đúng định dạng. */
export const HARD_RULES = `Hard rules (never break):
- Use EXACTLY the "level" given for each dimension in the input (null stays null). Do not re-grade.
- "evidence" must cite at least one measured number or time from the input (e.g. "62% thời gian", "02:10–02:18"). Never invent a number, a time or a behaviour that was not measured.
- Indicators marked "not measured" must not be judged or mentioned as observed.
- If level is null, say plainly why it could not be judged (e.g. hands out of frame) and give a setup fix instead of a behaviour critique.
- "moments" may only use look-away intervals given in the input (same from/to), at most 6, most important first.
- "top_priority": if measurement confidence is "low", it MUST be "setup" (how to place the camera, light and framing so the next recording can be measured). If it is "medium", choose "setup" (e.g. record a full-length take) or the measured dimension that matters most, and keep every judgement tentative ("trong đoạn ngắn này…"). If "high", pick the measured dimension (level not null) whose improvement helps the audience most; never "setup" and never a null-level dimension.
- If measurement confidence is not "high", fill "confidence_note" explaining what limited the measurement and how to film better; otherwise null.
- Write every text field in natural Vietnamese (with full diacritics), second person ("bạn"). Times as mm:ss.
- Length limits (hard): summary at most 2 sentences (under 350 characters); headline under 100 characters; evidence, why, fix, drill, action each 1-2 short sentences (under 250 characters); strengths at most 3 items; confidence_note under 300 characters.
- Reply with ONE JSON object only.`;

function rubricText() {
  return BODY_DIMS.map((d) => {
    const r = RUBRIC[d];
    return `${d} (${r.vi}):\n${([5, 4, 3, 2, 1] as const).map((l) => `  ${l}: ${r.levels[l]}`).join('\n')}`;
  }).join('\n');
}

/** Dữ liệu đầu vào dạng văn bản gọn: mức, số đo (đánh dấu chưa đo), quãng rời mắt, câu bị rời mắt. */
export function featuresBlock(f: BodyFeatures, sentences?: { start: number; end: number; text: string; eye: number | null }[]) {
  const lv = rubricLevels(f), conf = measurementConfidence(f);
  const lines: string[] = [`Duration: ${fmt(f.durationSec)} · samples: ${f.samples} · measurement confidence: ${conf.level}${conf.reasons.length ? ` (${conf.reasons.join(', ')})` : ''}`];
  for (const d of BODY_DIMS) {
    const r = RUBRIC[d];
    const vals = r.indicators.map((ind) => {
      const v = f[ind.key];
      if (!ind.measured || v == null) return `${ind.en}: not measured`;
      if (ind.key === 'awayIntervals') return `${ind.en}: ${(f.awayIntervals ?? []).length ? (f.awayIntervals ?? []).map((a) => `${fmt(a.from)}-${fmt(a.to)} (${a.kind})`).join(', ') : 'none'}`;
      return `${ind.en}: ${ind.unit === '%' ? `${pct(v as number)}%` : `${v}${ind.unit.startsWith('/') ? ind.unit.replace('/phút', '/min') : ind.unit === '°' ? '°' : ''}`}`;
    });
    lines.push(`[${d}] level ${lv[d] ?? 'null'} · ${vals.join(' · ')}`);
  }
  if (sentences?.length) {
    const away = sentences.filter((s) => s.eye != null && s.eye < 0.5).slice(0, 8);
    if (away.length) lines.push(`Sentences said while mostly looking away:\n${away.map((s) => `  ${fmt(s.start)} "${s.text.slice(0, 120)}" (eye contact ${pct(s.eye!)}%)`).join('\n')}`);
  }
  return lines.join('\n');
}

export function buildBodyCoachMessages(i: { features: BodyFeatures; goal: string; sentences?: { start: number; end: number; text: string; eye: number | null }[] }, cfg: BodyCoachConfig = BODY_COACH_CONFIG): ChatMsg[] {
  const msgs: ChatMsg[] = [{ role: 'system', content: `${cfg.system}\n\nRubric (levels are computed by software from the measurements):\n${rubricText()}\n\n${HARD_RULES}\n\nJSON shape: ${BODY_SCHEMA_TEXT}` }];
  for (const ex of cfg.fewShots) {
    msgs.push({ role: 'user', content: `Talk type: ${ex.goal}\n${featuresBlock(ex.features)}` }, { role: 'assistant', content: JSON.stringify(ex.output) });
  }
  msgs.push({ role: 'user', content: `Talk type: ${i.goal}\n${featuresBlock(i.features, i.sentences)}` });
  return msgs;
}

/** Đọc JSON trả về (bỏ ```json), kiểm tra schema. */
export function parseBodyCoach(raw: string): { ok: true; data: BodyCoach } | { ok: false; error: string } {
  const s = raw.replace(/```(?:json)?/gi, ''), a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return { ok: false, error: 'no JSON object' };
  let obj: unknown;
  try { obj = JSON.parse(s.slice(a, b + 1)); } catch (e) { return { ok: false, error: `JSON parse: ${String(e)}` }; }
  const r = BodyCoachSchema.safeParse(obj);
  return r.success ? { ok: true, data: r.data } : { ok: false, error: r.error.issues.slice(0, 5).map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') };
}

/**
 * Kiểm tra tất định (không dùng LLM): đúng mức, có bằng chứng bằng số, quãng thời gian có thật, có ghi chú độ tin cậy,
 * tiếng Việt có dấu, không dùng câu sáo rỗng. Trả về danh sách lỗi (rỗng = đạt).
 */
const GENERIC = [/^hãy tự tin hơn\.?$/i, /cố gắng (hơn|nhiều hơn)/i, /chú ý hơn/i, /cải thiện (thêm|hơn nữa)\.?$/i, /tiếp tục phát huy\.?$/i];
export function checkBodyCoach(out: BodyCoach, f: BodyFeatures): string[] {
  const errs: string[] = [], lv = rubricLevels(f), conf = measurementConfidence(f);
  const order = out.dimensions.map((d) => d.key).join(',');
  if (order !== BODY_DIMS.join(',')) errs.push(`dimension order ${order}`);
  for (const d of out.dimensions) {
    if (d.level !== lv[d.key]) errs.push(`${d.key}: level ${d.level} ≠ rubric ${lv[d.key]}`);
    if (lv[d.key] != null && !/\d/.test(d.evidence)) errs.push(`${d.key}: evidence has no number`);
    for (const t of [d.headline, d.fix, d.drill ?? '']) if (GENERIC.some((re) => re.test(t.trim()))) errs.push(`${d.key}: generic phrase "${t.slice(0, 60)}"`);
  }
  const away = f.awayIntervals ?? [];
  for (const m of out.moments) if (!away.some((a) => Math.abs(a.from - m.from) <= 1 && Math.abs(a.to - m.to) <= 1)) errs.push(`moment ${m.from}-${m.to} not in measured intervals`);
  if (conf.level !== 'high' && !out.confidence_note) errs.push('missing confidence_note');
  if (conf.level === 'high' && out.confidence_note) errs.push('confidence_note given although confidence is high');
  const text = [out.summary, ...out.dimensions.flatMap((d) => [d.headline, d.evidence, d.why, d.fix]), out.top_priority.action].join(' ');
  const letters = text.replace(/[^a-zA-ZÀ-ỹ]/g, ''), viMarks = (text.match(/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi) ?? []).length;
  if (letters.length > 50 && viMarks / letters.length < 0.08) errs.push('text does not look like Vietnamese with diacritics');
  const tp = out.top_priority.dimension;
  if (conf.level === 'low') { if (tp !== 'setup') errs.push(`top_priority must be setup when confidence is low (got ${tp})`); }
  else if (conf.level === 'medium') { if (tp !== 'setup' && lv[tp] == null) errs.push(`top_priority on unmeasured dimension ${tp}`); }
  else if (tp === 'setup' || lv[tp] == null) errs.push(`top_priority on unmeasured dimension ${tp}`);
  return errs;
}

/** Sửa các trường kiểm chứng được bằng code (thay vì bỏ cả kết quả): mức theo thang chấm, bỏ quãng thời gian không có thật, ghi chú độ tin cậy khớp số đo. */
export function sanitizeBodyCoach(d: BodyCoach, f: BodyFeatures): BodyCoach {
  const lv = rubricLevels(f), conf = measurementConfidence(f), away = f.awayIntervals ?? [];
  const byKey = new Map(d.dimensions.map((x) => [x.key, x]));
  return {
    ...d,
    dimensions: BODY_DIMS.map((k) => ({ ...(byKey.get(k) ?? { key: k, headline: '', evidence: '', why: '', fix: '', drill: null }), key: k, level: lv[k] })),
    moments: d.moments.filter((m) => away.some((a) => Math.abs(a.from - m.from) <= 1 && Math.abs(a.to - m.to) <= 1)),
    confidence_note: conf.level === 'high' ? null : d.confidence_note,
  };
}

export type { BodyDim };
