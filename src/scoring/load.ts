/** Node-only helpers: read the YAML config and batch inputs from disk. */
import fs from 'node:fs';
import path from 'node:path';
import { parseConfig } from './config.ts';
import type { BatchItem } from './csv.ts';
import type { ScoringConfig, ScoringInput } from './types.ts';

export const DEFAULT_CONFIG_PATH = 'scoring/scoring_config.yaml';

export function loadConfigFile(file = DEFAULT_CONFIG_PATH): ScoringConfig {
  return parseConfig(fs.readFileSync(path.resolve(file), 'utf8'));
}

/**
 * Read batch inputs from files or folders. `.json` = one input or an array of inputs; `.jsonl` = one input per line.
 * Clip name = file name (plus `#n` when a file holds several inputs).
 */
export function loadBatchInputs(paths: string[]): BatchItem[] {
  const files = paths.flatMap((p) => fs.statSync(p).isDirectory()
    ? fs.readdirSync(p).filter((f) => /\.(json|jsonl)$/i.test(f)).sort().map((f) => path.join(p, f))
    : [p]);
  const items: BatchItem[] = [];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8'), base = path.basename(f);
    const list: ScoringInput[] = /\.jsonl$/i.test(f)
      ? text.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
      : ([] as ScoringInput[]).concat(JSON.parse(text));
    list.forEach((input, k) => items.push({ clip: list.length > 1 ? `${base}#${k + 1}` : base, input }));
  }
  return items;
}
