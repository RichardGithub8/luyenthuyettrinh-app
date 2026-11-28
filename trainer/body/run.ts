/**
 * AI TRAINER cho bộ phân tích ngôn ngữ cơ thể.
 *
 *   npm run train:body -- eval   [--split train|holdout|all] [--bare] đánh giá cấu hình hiện tại (--bare: prompt v0 để so sánh)
 *   npm run train:body -- shots  [--write]                           sinh ví dụ mẫu (few-shot) và kiểm định
 *   npm run train:body -- tune   [--iters 4] [--target 8.5] [--write] vòng tự cải thiện prompt
 *
 * Vòng tune: chấm cấu hình hiện tại trên tập train → kỹ sư prompt viết lại system prompt từ các ca tệ nhất →
 * chấm lại → chỉ giữ nếu tốt hơn rõ rệt (leo đồi) → dừng khi đạt ngưỡng. Cuối cùng chấm tập holdout để phát hiện
 * học vẹt. --write ghi cấu hình tốt nhất vào src/ai/core/prompts/body-coach.config.ts (tăng version, lưu lịch sử).
 * Báo cáo Markdown + JSON nằm ở trainer/body/reports/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chat, pool, usage, COACH_MODEL, JUDGE_MODEL, isClaude } from './llm.ts';
import { judge, optimize, writeShot, CRITERIA, type Verdict } from './agents.ts';
import { SCENARIOS, SHOT_SEEDS, type Scenario } from './scenarios.ts';
import { buildBodyCoachMessages, parseBodyCoach, checkBodyCoach, type BodyCoach } from '../../src/ai/core/prompts/body-coach.ts';
import { BODY_COACH_CONFIG, type BodyCoachConfig } from '../../src/ai/core/prompts/body-coach.config.ts';
import { rubricLevels } from '../../src/ai/core/body-rubric.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.resolve(HERE, '../../src/ai/core/prompts/body-coach.config.ts');
const args = process.argv.slice(2), cmd = args[0] ?? 'eval';
const opt = (k: string, d: string) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] && !args[i + 1]!.startsWith('--') ? args[i + 1]! : d; };
const flag = (k: string) => args.includes(`--${k}`);

interface CaseResult { id: string; split: string; score: number; output: BodyCoach | null; parseError?: string; detErrors: string[]; missing: string[]; priorityOk: boolean | null; verdict: Verdict | null }

const norm = (s: string) => s.toLowerCase();
function expectations(sc: Scenario, out: BodyCoach) {
  const text = norm(JSON.stringify(out));
  const missing = sc.expect.mention.filter((m) => !m.any.some((w) => text.includes(norm(w)))).map((m) => m.label);
  const priorityOk = sc.expect.priority ? sc.expect.priority.includes(out.top_priority.dimension) : null;
  return { missing, priorityOk };
}

/** Một ca: AI huấn luyện viết nhận xét → kiểm tra tất định + kỳ vọng → giám khảo chấm → điểm cuối. */
async function runCase(sc: Scenario, cfg: BodyCoachConfig): Promise<CaseResult> {
  const raw = await chat(buildBodyCoachMessages({ features: sc.features, goal: sc.goal, sentences: sc.sentences }, cfg), { model: COACH_MODEL, temperature: 0.3, maxTokens: 5000 }).catch((e) => `ERROR ${e}`);
  const p = parseBodyCoach(raw);
  if (!p.ok) return { id: sc.id, split: sc.split, score: 0, output: null, parseError: p.error, detErrors: [], missing: [], priorityOk: null, verdict: null };
  const detErrors = checkBodyCoach(p.data, sc.features), { missing, priorityOk } = expectations(sc, p.data);
  const verdict = await judge({ goal: sc.goal, features: sc.features, sentences: sc.sentences, truth: sc.truth, notes: sc.expect.notes, output: p.data }).catch(() => null);
  const penalty = Math.min(4, detErrors.length) * 1 + missing.length * 1 + (priorityOk === false ? 1 : 0);
  const score = verdict ? Math.max(0, Math.round((verdict.overall - penalty) * 10) / 10) : 0;
  return { id: sc.id, split: sc.split, score, output: p.data, detErrors, missing, priorityOk, verdict };
}

async function evaluate(cfg: BodyCoachConfig, split: 'train' | 'holdout' | 'all') {
  const set = SCENARIOS.filter((s) => split === 'all' || s.split === split);
  const results = await pool(set, 4, (sc) => runCase(sc, cfg));
  const avg = results.reduce((a, r) => a + r.score, 0) / Math.max(1, results.length);
  const judged = results.filter((r) => r.verdict);
  const averages = Object.fromEntries(CRITERIA.map((c) => [c, Math.round(judged.reduce((a, r) => a + r.verdict!.scores[c], 0) / Math.max(1, judged.length) * 10) / 10]));
  const detErrors: Record<string, number> = {};
  results.forEach((r) => [...r.detErrors.map((e) => e.replace(/\d+(\.\d+)?/g, 'N')), ...r.missing.map((m) => `missing: ${m}`), ...(r.parseError ? ['schema/parse error'] : []), ...(r.priorityOk === false ? ['wrong top priority'] : [])].forEach((e) => { detErrors[e] = (detErrors[e] ?? 0) + 1; }));
  return { avg: Math.round(avg * 100) / 100, averages, detErrors, results };
}

function printEval(label: string, e: Awaited<ReturnType<typeof evaluate>>) {
  console.log(`\n== ${label}: điểm trung bình ${e.avg}/10 · tiêu chí ${JSON.stringify(e.averages)}`);
  for (const r of e.results) console.log(`  ${r.score.toFixed(1).padStart(4)}  ${r.id.padEnd(24)} ${r.parseError ? `PARSE: ${r.parseError}` : `${r.detErrors.length ? `rules: ${r.detErrors.join('; ')} ` : ''}${r.missing.length ? `missing: ${r.missing.join(', ')} ` : ''}${r.priorityOk === false ? 'priority✗ ' : ''}`}`);
  if (Object.keys(e.detErrors).length) console.log('  lỗi tất định:', e.detErrors);
}

function worstCases(e: Awaited<ReturnType<typeof evaluate>>, n = 5) {
  return [...e.results].sort((a, b) => a.score - b.score).slice(0, n).map((r) => {
    const sc = SCENARIOS.find((s) => s.id === r.id)!;
    return {
      id: r.id, summary: `${sc.goal}; levels ${JSON.stringify(rubricLevels(sc.features))}; score ${r.score}`,
      output: r.output ? JSON.stringify({ summary: r.output.summary, dimensions: r.output.dimensions.map((d) => ({ key: d.key, headline: d.headline, evidence: d.evidence, fix: d.fix, drill: d.drill })), top_priority: r.output.top_priority }).slice(0, 1500) : `PARSE ERROR ${r.parseError}`,
      critique: r.verdict?.critique ?? '', advice: r.verdict?.prompt_advice ?? '',
      issues: [...r.detErrors, ...r.missing.map((m) => `missing ${m}`), ...(r.verdict?.generic_lines ?? []).map((g) => `generic: "${g}"`), ...(r.verdict?.harsh_lines ?? []).map((g) => `harsh: "${g}"`), ...(r.verdict?.hallucinations ?? []).map((g) => `hallucination: "${g}"`)].slice(0, 8),
    };
  });
}

function writeConfig(cfg: BodyCoachConfig) {
  const src = fs.readFileSync(CONFIG_FILE, 'utf8');
  const head = src.slice(0, src.indexOf('export const BODY_COACH_CONFIG'));
  fs.writeFileSync(CONFIG_FILE, `${head}export const BODY_COACH_CONFIG: BodyCoachConfig = ${JSON.stringify(cfg, null, 2)};\n`);
  console.log(`\nĐã ghi ${path.relative(process.cwd(), CONFIG_FILE)} (version ${cfg.version}).`);
}

function saveReport(name: string, md: string, data: unknown) {
  const dir = path.join(HERE, 'reports'); fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  fs.writeFileSync(path.join(dir, `${stamp}-${name}.md`), md);
  fs.writeFileSync(path.join(dir, `${stamp}-${name}.json`), JSON.stringify(data, null, 1));
  console.log(`Báo cáo: trainer/body/reports/${stamp}-${name}.md`);
}

const mdEval = (label: string, e: Awaited<ReturnType<typeof evaluate>>) => `### ${label}: ${e.avg}/10\n\n| Tình huống | Điểm | ${CRITERIA.join(' | ')} | Vấn đề |\n|---|---|${CRITERIA.map(() => '---').join('|')}|---|\n${e.results.map((r) => `| ${r.id} | ${r.score} | ${CRITERIA.map((c) => r.verdict?.scores[c] ?? '–').join(' | ')} | ${[r.parseError, ...r.detErrors, ...r.missing.map((m) => `thiếu: ${m}`), r.priorityOk === false ? 'sai ưu tiên' : ''].filter(Boolean).join('; ').replace(/\|/g, '/') || '–'} |`).join('\n')}\n`;

async function main() {
  if (isClaude(COACH_MODEL)) { console.log('TRAINER_COACH_MODEL phải là mô hình của sản phẩm (DeepSeek), không phải Claude.'); process.exit(1); }
  console.log(`AI Trainer · coach=${COACH_MODEL} · judge=${JUDGE_MODEL} · config v${BODY_COACH_CONFIG.version} (${BODY_COACH_CONFIG.fewShots.length} ví dụ mẫu)`);
  let cfg: BodyCoachConfig = structuredClone(BODY_COACH_CONFIG);
  /* --bare: prompt ban đầu (v0, không ví dụ mẫu) để so sánh trước/sau một cách công bằng. */
  if (flag('bare')) cfg = { version: 0, fewShots: [], history: [], system: `You are a professional presentation coach who prepares speakers for TEDx and university competitions.\nYou receive body-language measurements taken by software from the speaker's webcam video, with a level from 1 to 5 for each dimension.\nExplain what the numbers mean for the audience and coach the speaker with specific, doable changes.` };

  if (cmd === 'eval') {
    const split = opt('split', 'all') as 'train' | 'holdout' | 'all';
    const e = await evaluate(cfg, split); printEval(`eval ${split}`, e);
    saveReport('eval', `# Đánh giá AI ngôn ngữ cơ thể (config v${cfg.version})\n\n${mdEval(split, e)}\n## Ví dụ đầu ra\n\n${e.results.slice(0, 3).map((r) => `#### ${r.id} (${r.score})\n\n\`\`\`json\n${JSON.stringify(r.output, null, 1)}\n\`\`\`\n\nGiám khảo: ${r.verdict?.critique ?? ''}`).join('\n\n')}`, e);
  }

  if (cmd === 'shots') {
    const shots = [];
    for (const seed of SHOT_SEEDS) {
      let kept = null;
      for (let t = 1; t <= 3 && !kept; t++) {
        const raw = await writeShot({ goal: seed.goal, features: seed.features, coachSystem: cfg.system });
        const p = parseBodyCoach(raw);
        if (!p.ok) { console.log(`  ví dụ ${seed.goal} lần ${t}: lỗi định dạng ${p.error}`); continue; }
        const errs = checkBodyCoach(p.data, seed.features);
        const v = await judge({ goal: seed.goal, features: seed.features, truth: 'Ví dụ mẫu: không có sự thật bổ sung ngoài số đo.', output: p.data });
        console.log(`  ví dụ ${seed.goal} lần ${t}: giám khảo ${v.overall}/10${errs.length ? `, lỗi luật: ${errs.join('; ')}` : ''}`);
        if (!errs.length && v.overall >= 8.5) kept = { goal: seed.goal, features: seed.features, output: p.data };
      }
      if (kept) shots.push(kept); else console.log(`  → bỏ hồ sơ ${seed.goal}: không đạt chuẩn sau 3 lần.`);
    }
    cfg.fewShots = shots;
    const e = await evaluate(cfg, 'train'); printEval('train với ví dụ mẫu mới', e);
    if (!shots.length) console.log('\nKhông có ví dụ nào đạt chuẩn → không ghi cấu hình.');
    else if (flag('write')) { cfg.version++; cfg.history.push({ version: cfg.version, score: e.avg, at: new Date().toISOString() }); writeConfig(cfg); }
  }

  if (cmd === 'tune') {
    const iters = Number(opt('iters', '4')), target = Number(opt('target', '8.5'));
    let best = await evaluate(cfg, 'train'), bestCfg = cfg;
    printEval(`v${cfg.version} (xuất phát) train`, best);
    const log: string[] = [`# Tinh chỉnh AI ngôn ngữ cơ thể\n\nXuất phát: config v${cfg.version}, train ${best.avg}/10.\n\n${mdEval('Xuất phát (train)', best)}`];
    for (let it = 1; it <= iters; it++) {
      const clean = !Object.keys(best.detErrors).length;
      if (best.avg >= target && clean) { console.log(`\nĐạt ngưỡng ${target} và không lỗi luật → dừng.`); break; }
      console.log(`\n-- Vòng ${it}: kỹ sư prompt viết lại system prompt…`);
      const prop = await optimize({ current: bestCfg.system, averages: best.averages, detErrors: best.detErrors, worst: worstCases(best) }).catch((e) => { console.log('  tối ưu lỗi:', String(e)); return null; });
      if (!prop) continue;
      const cand: BodyCoachConfig = { ...bestCfg, system: prop.system };
      const ev = await evaluate(cand, 'train');
      printEval(`vòng ${it} ứng viên train`, ev);
      const accept = ev.avg > best.avg + 0.1;
      console.log(accept ? `  ✓ Nhận (${best.avg} → ${ev.avg})` : `  ✗ Bỏ (${ev.avg} không tốt hơn ${best.avg})`);
      log.push(`## Vòng ${it}: ${accept ? 'NHẬN' : 'bỏ'} (${best.avg} → ${ev.avg})\n\nThay đổi:\n${prop.rationale}\n\n${mdEval(`Vòng ${it} (train)`, ev)}`);
      if (accept) { best = ev; bestCfg = cand; }
    }
    const hold = await evaluate(bestCfg, 'holdout'); printEval('tốt nhất · holdout', hold);
    log.push(`## Kết quả\n\nTrain tốt nhất: ${best.avg}/10 · Holdout: ${hold.avg}/10\n\n${mdEval('Holdout', hold)}\n### System prompt tốt nhất\n\n\`\`\`\n${bestCfg.system}\n\`\`\`\n`);
    log.push(`\nChi phí: DeepSeek ${usage.calls} lượt gọi, ${usage.input} token vào, ${usage.output} token ra.${usage.claudeCalls ? ` Claude (${JUDGE_MODEL}) ${usage.claudeCalls} lượt, ${usage.claudeInput} token vào, ${usage.claudeOutput} token ra.` : ''}`);
    saveReport('tune', log.join('\n'), { best, hold, system: bestCfg.system });
    if (flag('write') && bestCfg !== cfg) { bestCfg.version = cfg.version + 1; bestCfg.history = [...cfg.history, { version: bestCfg.version, score: best.avg, at: new Date().toISOString() }]; writeConfig(bestCfg); }
  }
  console.log(`\nChi phí: DeepSeek ${usage.calls} lượt · ${usage.input} token vào · ${usage.output} token ra`);
  if (usage.claudeCalls) console.log(`         Claude ${usage.claudeCalls} lượt · ${usage.claudeInput} token vào · ${usage.claudeOutput} token ra (gồm suy nghĩ)${usage.fallbacks ? ` · ${usage.fallbacks} lượt chuyển sang mô hình dự phòng` : ''}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
