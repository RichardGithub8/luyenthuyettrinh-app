import 'server-only';
import type { LlmProvider } from '@/ai/providers/llm';
import type { BodyMetrics } from '@/ai/core/body';
import { segmentBody } from '@/ai/core/body';
import { buildBodyCoachMessages, parseBodyCoach, checkBodyCoach, sanitizeBodyCoach, type BodyCoach } from '@/ai/core/prompts/body-coach';
import { BODY_COACH_CONFIG } from '@/ai/core/prompts/body-coach.config';
import type { Segment } from '@/ai/core/types';

/**
 * Chạy AI huấn luyện ngôn ngữ cơ thể (prompt do AI Trainer tinh chỉnh) cho một bài có số đo MediaPipe.
 * Đọc JSON hỏng → gửi lại một lần kèm lỗi. Các trường kiểm chứng được bằng code thì SỬA thay vì bỏ cả kết quả:
 * mức luôn lấy theo thang chấm, quãng thời gian không có thật bị bỏ, ghi chú độ tin cậy khớp với số đo.
 * Lỗi bất kỳ → trả null (báo cáo vẫn có phần số đo, chỉ thiếu lời huấn luyện).
 */
export async function coachBody(llm: LlmProvider, i: { body: BodyMetrics; goal: string; segments: Segment[] }) {
  const usage = { input: 0, cachedInput: 0, output: 0 };
  const sb = segmentBody(i.body, i.segments);
  const sentences = i.segments.map((s, k) => ({ start: s.start, end: s.end, text: s.text, eye: sb[k]?.eye ?? null }));
  const messages = buildBodyCoachMessages({ features: i.body, goal: i.goal, sentences });
  let convo = messages, data: BodyCoach | null = null, lastErr = '';
  for (let attempt = 1; attempt <= 2 && !data; attempt++) {
    const r = await llm.complete(convo);
    usage.input += r.inputTokens; usage.cachedInput += r.cachedInputTokens; usage.output += r.outputTokens;
    const p = parseBodyCoach(r.content);
    if (p.ok) data = p.data;
    else { lastErr = p.error; convo = [...messages, { role: 'assistant', content: r.content }, { role: 'user', content: `Your reply did not match the required JSON shape (${p.error}). Reply again with only the corrected JSON object.` }]; }
  }
  if (!data) return { data: null, usage, issues: [`parse: ${lastErr}`], promptVersion: BODY_COACH_CONFIG.version };
  const issues = checkBodyCoach(data, i.body);
  return { data: sanitizeBodyCoach(data, i.body), usage, issues, promptVersion: BODY_COACH_CONFIG.version };
}
