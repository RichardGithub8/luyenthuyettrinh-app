/**
 * Ba vai của AI Trainer:
 *   judge()      Giám khảo (LLM-as-a-judge): chấm chất lượng nhận xét như một huấn luyện viên trưởng TEDx.
 *   optimize()   Kỹ sư prompt: đọc các lời phê bình tệ nhất, viết lại system prompt (không đụng luật cứng/thang chấm).
 *   writeShot()  Tác giả ví dụ mẫu: viết nhận xét "chuẩn vàng" cho một hồ sơ số đo, dùng làm few-shot.
 */
import { chat, parseJson, JUDGE_MODEL, type Msg } from './llm.ts';
import { featuresBlock, BODY_SCHEMA_TEXT, HARD_RULES, type BodyCoach } from '../../src/ai/core/prompts/body-coach.ts';
import { RUBRIC, BODY_DIMS, rubricLevels, type BodyFeatures } from '../../src/ai/core/body-rubric.ts';

export const CRITERIA = ['accuracy', 'specificity', 'actionability', 'prioritization', 'tone', 'language'] as const;
export type Criterion = typeof CRITERIA[number];
export interface Verdict {
  scores: Record<Criterion, number>; overall: number;
  hallucinations: string[]; generic_lines: string[]; harsh_lines: string[]; missing: string[];
  critique: string; prompt_advice: string;
}
const WEIGHTS: Record<Criterion, number> = { accuracy: 0.25, specificity: 0.2, actionability: 0.2, prioritization: 0.15, tone: 0.1, language: 0.1 };

const JUDGE_SYSTEM = `You are the head coach of a TEDx speaker programme in Vietnam and a native Vietnamese speaker. You review feedback that an AI body-language coach wrote for a speaker, based ONLY on software measurements from webcam video.
Score each criterion from 1 to 10 (10 = what an elite human coach would write):
- accuracy: every claim matches the measurements and the ground truth; no invented behaviour, numbers or times; unmeasurable dimensions (level null) are not judged.
- specificity: cites the actual numbers/times and ties them to moments of the talk; nothing that could be pasted into any other report.
- actionability: each fix is one concrete physical change the speaker can try tomorrow; drills are short (under 2 minutes) and clearly described.
- prioritization: the top priority is the change with the biggest audience impact for THIS speaker; strengths are real.
- tone: warm, direct, encouraging like a good coach; neither harsh/shaming nor empty praise.
- language: natural, fluent Vietnamese a university student would use; no awkward machine translation, consistent "bạn".
List exact quotes for: hallucinations (claims not supported by data), generic_lines (could apply to anyone), harsh_lines (shaming or discouraging). List "missing": important points a top coach would have made.
"critique": 2-4 sentences on what most limits this feedback. "prompt_advice": one or two instructions that, added to the coach's system prompt, would fix the weaknesses in general (not specific to this speaker).
Calibration:
- The coach was given the RUBRIC below (level descriptions with numeric ranges). Quoting or applying those ranges is correct, NOT an invented benchmark. Only numbers or behaviours absent from both the measurements and the rubric count as hallucinations.
- The ground truth may mention things software cannot measure (e.g. energy dropping over time, why the speaker looked away). Use it to check that claims are true, but do not list as "missing" or penalise anything that could not be inferred from the measurements given.
- "missing" = points a top coach would make FROM THESE MEASUREMENTS.
Be strict: 9-10 only for genuinely excellent feedback. Reply with one JSON object: {"scores": {"accuracy": n, "specificity": n, "actionability": n, "prioritization": n, "tone": n, "language": n}, "hallucinations": [], "generic_lines": [], "harsh_lines": [], "missing": [], "critique": "", "prompt_advice": ""}`;

export async function judge(i: { goal: string; features: BodyFeatures; sentences?: { start: number; end: number; text: string; eye: number | null }[]; truth: string; notes?: string; output: BodyCoach }): Promise<Verdict> {
  const msgs: Msg[] = [
    { role: 'system', content: JUDGE_SYSTEM },
    { role: 'user', content: `RUBRIC given to the coach:\n${BODY_DIMS.map((d) => `${d}: ${Object.entries(RUBRIC[d].levels).map(([k, v]) => `${k}=${v}`).join(' | ')}`).join('\n')}\n\nTalk type: ${i.goal}\nMeasurements given to the coach:\n${featuresBlock(i.features, i.sentences)}\n\nGround truth about the speaker (the coach did NOT see this): ${i.truth}${i.notes ? `\nWhat good feedback must do here: ${i.notes}` : ''}\n\nCoach output:\n${JSON.stringify(i.output, null, 1)}` },
  ];
  const v = parseJson<Partial<Omit<Verdict, 'overall'>>>(await chat(msgs, { model: JUDGE_MODEL, temperature: 0, maxTokens: 2500 }));
  const scores = Object.fromEntries(CRITERIA.map((c) => [c, Math.max(1, Math.min(10, Number(v.scores?.[c]) || 1))])) as Record<Criterion, number>;
  const overall = Math.round(CRITERIA.reduce((a, c) => a + scores[c] * WEIGHTS[c], 0) * 10) / 10;
  return { hallucinations: v.hallucinations ?? [], generic_lines: v.generic_lines ?? [], harsh_lines: v.harsh_lines ?? [], missing: v.missing ?? [], critique: v.critique ?? '', prompt_advice: v.prompt_advice ?? '', scores, overall };
}

const OPT_SYSTEM = `You are a senior prompt engineer improving the SYSTEM PROMPT of an AI presentation coach that turns body-language measurements into Vietnamese coaching (JSON). You will see the current system prompt, aggregate scores from a strict judge, and the worst cases with the judge's critique and advice.
Write an improved system prompt that fixes the recurring weaknesses in GENERAL (never mention specific test speakers or their numbers).
Constraints:
- The rubric, the hard rules and the JSON shape are appended automatically after your prompt: do not repeat or contradict them.
- Write the prompt in English (the model is more stable), but specify the Vietnamese register and coaching style precisely.
- Keep it under 3500 characters. Prefer concrete rules ("cite the number and the mm:ss time in evidence", "one physical change per fix") over vague ones ("be specific").
- Keep what already works; change what the critiques show is failing.
Reply with one JSON object: {"system": "...", "rationale": "what you changed and why, in 2-4 bullet points"}`;

export async function optimize(i: { current: string; averages: Record<string, number>; detErrors: Record<string, number>; worst: { id: string; summary: string; output: string; critique: string; advice: string; issues: string[] }[] }): Promise<{ system: string; rationale: string }> {
  const msgs: Msg[] = [
    { role: 'system', content: OPT_SYSTEM },
    { role: 'user', content: `CURRENT SYSTEM PROMPT:\n"""\n${i.current}\n"""\n\nAverage judge scores (1-10): ${JSON.stringify(i.averages)}\nRule violations caught by automatic checks (count): ${JSON.stringify(i.detErrors)}\n\nWORST CASES:\n${i.worst.map((w, k) => `--- case ${k + 1} (${w.summary})\nOutput excerpt: ${w.output}\nJudge critique: ${w.critique}\nJudge advice: ${w.advice}\nOther issues: ${w.issues.join(' | ') || 'none'}`).join('\n')}` },
  ];
  const r = parseJson<{ system: string; rationale: string }>(await chat(msgs, { model: JUDGE_MODEL, temperature: 0.4, maxTokens: 3000 }));
  if (!r.system || r.system.length < 200) throw new Error('optimizer returned an empty prompt');
  return { system: r.system.slice(0, 4000), rationale: r.rationale ?? '' };
}

/** Viết một nhận xét "chuẩn vàng" theo đúng thang chấm, dùng làm ví dụ mẫu. */
export async function writeShot(i: { goal: string; features: BodyFeatures; coachSystem: string }): Promise<string> {
  const lv = rubricLevels(i.features);
  const msgs: Msg[] = [
    { role: 'system', content: `You are an elite Vietnamese presentation coach (TEDx speaker coach). Write the IDEAL feedback that the AI coach below should produce for these measurements. It will be used as a few-shot example, so it must be flawless: exact levels, evidence citing real numbers and mm:ss times, one concrete physical change per fix, short drills, warm and direct natural Vietnamese.\n\nAI coach system prompt:\n${i.coachSystem}\n\nRubric:\n${BODY_DIMS.map((d) => `${d}: ${Object.entries(RUBRIC[d].levels).map(([k, v]) => `${k}=${v}`).join(' | ')}`).join('\n')}\n\nUse exactly these levels: ${JSON.stringify(lv)}.\n\n${HARD_RULES}\n\nJSON shape: ${BODY_SCHEMA_TEXT}` },
    { role: 'user', content: `Talk type: ${i.goal}\n${featuresBlock(i.features)}` },
  ];
  return chat(msgs, { model: JUDGE_MODEL, temperature: 0.5, maxTokens: 4000 });
}
