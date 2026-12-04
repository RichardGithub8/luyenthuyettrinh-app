/**
 * Batch scorer for threshold tuning (rubric Section 9.4 / 10).
 *   npm run score:batch -- <file|folder>... [--config scoring/scoring_config.yaml] [--modes input|all|pitching,debating] [--out scores.csv] [--reports dir]
 * Inputs: .json (one ScoringInput or an array) or .jsonl. Output: one CSV row per (clip, mode).
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadBatchInputs, loadConfigFile, DEFAULT_CONFIG_PATH } from '../src/scoring/load.ts';
import { runBatch, toCsv } from '../src/scoring/csv.ts';
import { ConfigError } from '../src/scoring/config.ts';

const args = process.argv.slice(2), files: string[] = [], opts: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a.startsWith('--')) opts[a.slice(2)] = args[++i] ?? ''; else files.push(a);
}
if (!files.length) { console.error('usage: npm run score:batch -- <file|folder>... [--config path] [--modes input|all|m1,m2] [--out file.csv] [--reports dir]'); process.exit(2); }

try {
  const cfg = loadConfigFile(opts.config ?? DEFAULT_CONFIG_PATH);
  const m = opts.modes ?? 'input';
  const rows = runBatch(loadBatchInputs(files), cfg, { modes: m === 'input' || m === 'all' ? m : m.split(',').map((s) => s.trim()) });
  const csv = toCsv(rows, cfg);
  if (opts.out) { fs.writeFileSync(opts.out, csv); console.error(`${rows.length} rows → ${opts.out} (rubric ${cfg.version})`); } else process.stdout.write(csv);
  if (opts.reports) {
    fs.mkdirSync(opts.reports, { recursive: true });
    for (const r of rows) fs.writeFileSync(path.join(opts.reports, `${r.clip.replace(/[^\w.#-]+/g, '_')}.${r.report.mode}.json`), JSON.stringify(r.report, null, 2));
  }
} catch (e) {
  console.error(e instanceof ConfigError ? e.message : `error: ${(e as Error).message}`);
  process.exit(1);
}
