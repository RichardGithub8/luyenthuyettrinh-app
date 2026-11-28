/**
 * Gọi LLM cho AI Trainer. Khóa đọc từ biến môi trường, không ghi ra đĩa.
 *   DEEPSEEK_API_KEY       bắt buộc cho mô hình DeepSeek / tương thích OpenAI (huấn luyện viên, như sản phẩm)
 *   ANTHROPIC_API_KEY      cho mô hình Claude (hoặc đăng nhập `ant auth login`)
 *   TRAINER_COACH_MODEL    mô hình được huấn luyện (mặc định deepseek-chat, như sản phẩm)
 *   TRAINER_JUDGE_MODEL    giám khảo / kỹ sư prompt / tác giả ví dụ mẫu. Mặc định claude-opus-5-5 nếu có ANTHROPIC_API_KEY,
 *                          ngược lại deepseek-chat. Giám khảo khác họ với huấn luyện viên → bớt thiên vị cùng mô hình.
 *   TRAINER_JUDGE_EFFORT   độ suy nghĩ của Claude: low | medium | high (mặc định) | xhigh | max
 *   TRAINER_BASE_URL       mặc định https://api.deepseek.com
 * Tên mô hình bắt đầu bằng "claude-" → gọi Anthropic SDK; còn lại → API tương thích OpenAI.
 */
import Anthropic from '@anthropic-ai/sdk';

export interface Msg { role: 'system' | 'user' | 'assistant'; content: string }
export const usage = { calls: 0, input: 0, output: 0, claudeCalls: 0, claudeInput: 0, claudeOutput: 0, fallbacks: 0 };

const KEY = process.env.DEEPSEEK_API_KEY ?? '';
const BASE = process.env.TRAINER_BASE_URL ?? 'https://api.deepseek.com';
export const COACH_MODEL = process.env.TRAINER_COACH_MODEL ?? 'deepseek-chat';
export const JUDGE_MODEL = process.env.TRAINER_JUDGE_MODEL ?? (process.env.ANTHROPIC_API_KEY ? 'claude-opus-5-5' : 'deepseek-chat');
const EFFORT = (process.env.TRAINER_JUDGE_EFFORT ?? 'high') as 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const isClaude = (model: string) => model.startsWith('claude-');

let anthropic: Anthropic | null = null;

/**
 * Claude: system tách riêng, không gửi temperature (mô hình Claude 5 từ chối tham số này), suy nghĩ thích ứng
 * với độ sâu theo TRAINER_JUDGE_EFFORT. Phần suy nghĩ tính vào max_tokens nên luôn chừa 16000.
 * Bật dự phòng phía máy chủ khi bị từ chối và đếm số lần dùng để báo cáo (giám khảo đổi giữa chừng thì điểm kém so sánh được).
 */
async function chatClaude(messages: Msg[], model: string): Promise<string> {
  anthropic ??= new Anthropic({ maxRetries: 3, timeout: 300_000 });
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const convo = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  const r = await anthropic.beta.messages.create({
    model, max_tokens: 16000, system: `${system}\n\nReply with the JSON object only, no prose or code fences.`, messages: convo,
    thinking: { type: 'adaptive' }, output_config: { effort: EFFORT },
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
  });
  usage.claudeCalls++; usage.claudeInput += r.usage.input_tokens; usage.claudeOutput += r.usage.output_tokens;
  if ((r.usage.iterations ?? []).some((e) => e.type === 'fallback_message')) usage.fallbacks++;
  if (r.stop_reason === 'refusal') throw Object.assign(new Error(`Claude refused (${r.stop_details?.category ?? 'unknown'})`), { fatal: true });
  if (r.stop_reason === 'max_tokens') throw new Error('reply truncated (max_tokens)');
  return r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
}

export async function chat(messages: Msg[], o: { model: string; temperature?: number; maxTokens?: number }): Promise<string> {
  if (isClaude(o.model)) return chatClaude(messages, o.model);
  if (!KEY) throw new Error('Thiếu DEEPSEEK_API_KEY');
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${BASE}/chat/completions`, {
        method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: o.model, messages, response_format: { type: 'json_object' }, temperature: o.temperature ?? 0.3, max_tokens: o.maxTokens ?? 5000 }),
        signal: AbortSignal.timeout(180_000),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`), { fatal: true });
      const j = await res.json() as { choices: { message: { content: string }; finish_reason: string }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
      usage.calls++; usage.input += j.usage?.prompt_tokens ?? 0; usage.output += j.usage?.completion_tokens ?? 0;
      const c = j.choices[0];
      if (c?.finish_reason === 'length') throw new Error('reply truncated (finish_reason=length)');
      return c?.message?.content ?? '';
    } catch (e) {
      if ((e as { fatal?: boolean }).fatal || attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

export function parseJson<T = unknown>(raw: string): T {
  const s = raw.replace(/```(?:json)?/gi, ''), a = s.indexOf('{'), b = s.lastIndexOf('}');
  return JSON.parse(s.slice(a, b + 1)) as T;
}

/** Chạy song song có giới hạn. */
export async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i]!, i); } }));
  return out;
}
