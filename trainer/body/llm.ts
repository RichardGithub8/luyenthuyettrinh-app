/**
 * Gọi LLM tương thích OpenAI (mặc định DeepSeek, giống sản phẩm). Khóa đọc từ biến môi trường, không ghi ra đĩa.
 *   DEEPSEEK_API_KEY       bắt buộc
 *   TRAINER_COACH_MODEL    mô hình được huấn luyện (mặc định deepseek-chat, như sản phẩm)
 *   TRAINER_JUDGE_MODEL    mô hình giám khảo / tối ưu prompt (mặc định deepseek-chat, nhiệt độ 0)
 *   TRAINER_BASE_URL       mặc định https://api.deepseek.com
 */
export interface Msg { role: 'system' | 'user' | 'assistant'; content: string }
export const usage = { calls: 0, input: 0, output: 0 };

const KEY = process.env.DEEPSEEK_API_KEY ?? '';
const BASE = process.env.TRAINER_BASE_URL ?? 'https://api.deepseek.com';
export const COACH_MODEL = process.env.TRAINER_COACH_MODEL ?? 'deepseek-chat';
export const JUDGE_MODEL = process.env.TRAINER_JUDGE_MODEL ?? 'deepseek-chat';

export async function chat(messages: Msg[], o: { model: string; temperature?: number; maxTokens?: number }): Promise<string> {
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
