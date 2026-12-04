/**
 * Batch CSV export (Section 9.4): one row per (clip, mode) with every raw metric value and score, so results can be
 * compared with human ratings during threshold tuning. Column order follows the YAML.
 */
import { scoreSession } from './engine.ts';
import type { Report, ScoringConfig, ScoringInput } from './types.ts';

export interface BatchItem { clip: string; input: ScoringInput }
export interface BatchOptions {
  /** 'input' = each clip's own mode (default), 'all' = every configured mode, or an explicit list. */
  modes?: 'input' | 'all' | string[];
}
export interface BatchRow { clip: string; report: Report; human?: Record<string, number> }

export function runBatch(items: BatchItem[], cfg: ScoringConfig, opts: BatchOptions = {}): BatchRow[] {
  const sel = opts.modes ?? 'input';
  const rows: BatchRow[] = [];
  for (const { clip, input } of items) {
    const modes = sel === 'input' ? [input.mode] : sel === 'all' ? cfg.modes : sel;
    for (const mode of modes) rows.push({ clip, report: scoreSession({ ...input, mode }, cfg), human: input.human });
  }
  return rows;
}

export function csvCell(v: unknown): string {
  if (v == null) return '';
  const s = typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function batchColumns(cfg: ScoringConfig, withHuman: boolean): string[] {
  const cols = ['clip', 'session_id', 'rubric_version', 'language', 'mode', 'context', 'duration_s', 'partial', 'total', 'level', 'warnings', 'top_improvements'];
  for (const g of cfg.groupOrder) cols.push(`${g}.points`, `${g}.max`, `${g}.status`);
  for (const id of cfg.criterionOrder) {
    cols.push(`${id}.score`, `${id}.weight`, `${id}.points`, `${id}.status`, `${id}.reason`);
    if (withHuman) cols.push(`${id}.human`, `${id}.diff`);
    for (const m of cfg.criteria[id]!.metrics) cols.push(`${id}.${m.id}.value`, `${id}.${m.id}.score`, `${id}.${m.id}.status`);
  }
  return cols;
}

export function rowValues(row: BatchRow, cfg: ScoringConfig, withHuman: boolean): unknown[] {
  const r = row.report;
  const out: unknown[] = [row.clip, r.session_id, r.rubric_version, r.language, r.mode, r.context, r.duration_s, r.partial, r.total, r.level,
    r.warnings.join(';'), r.top_improvements.map((t) => `${t.criterion}:${t.points_lost}`).join(';')];
  for (const g of cfg.groupOrder) { const x = r.groups[g]!; out.push(x.points, x.max, x.status); }
  for (const id of cfg.criterionOrder) {
    const c = r.criteria[id]!;
    out.push(c.score, c.weight, c.points, c.status, c.reason ?? '');
    if (withHuman) {
      const h = row.human?.[id];
      out.push(h, h != null && c.score != null ? Math.round((c.score - h) * 100) / 100 : null);
    }
    for (const m of cfg.criteria[id]!.metrics) { const x = c.metrics[m.id]!; out.push(x.value, x.score, x.status === 'scored' ? 'scored' : x.reason); }
  }
  return out;
}

export function toCsv(rows: BatchRow[], cfg: ScoringConfig): string {
  const withHuman = rows.some((r) => r.human && Object.keys(r.human).length);
  const lines = [batchColumns(cfg, withHuman).map(csvCell).join(',')];
  for (const row of rows) lines.push(rowValues(row, cfg, withHuman).map(csvCell).join(','));
  return lines.join('\n') + '\n';
}
