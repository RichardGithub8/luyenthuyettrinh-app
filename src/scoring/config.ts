/**
 * Parse and validate scoring_config.yaml (Section 9.1). All numbers live in the YAML; this file only checks
 * that they are consistent so a bad edit fails loudly instead of silently skewing scores.
 */
import { parse } from 'yaml';
import type { CriterionDef, MetricDef, ScoringConfig, Threshold } from './types.ts';

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid scoring config:\n- ${issues.join('\n- ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

const EPS = 1e-6;
const isTbd = (v: unknown): v is 'TBD' => typeof v === 'string' && v.trim().toUpperCase() === 'TBD';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Resolve a threshold for a language. `null` = TBD or not defined for that language (metric unavailable). */
export function resolveThreshold(v: Threshold | undefined, lang: string): number | null {
  if (v == null || isTbd(v)) return null;
  if (isNum(v)) return v;
  if (typeof v === 'object') { const x = (v as Record<string, unknown>)[lang]; return isNum(x) ? x : null; }
  return null;
}

/**
 * Resolve a criterion param for a language. A mapping whose keys are all configured languages is treated as
 * per-language (e.g. `acceptable_rate: { en: [120, 170], vi: TBD }`) and `lang` is picked. "TBD" → null.
 */
export function resolveParam(c: CriterionDef, name: string, lang: string, languages: string[]): unknown {
  const v = c.params?.[name];
  if (v == null || isTbd(v)) return null;
  const keys = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [];
  if (keys.length && keys.every((k) => languages.includes(k))) {
    const x = (v as Record<string, unknown>)[lang];
    return x == null || isTbd(x) ? null : x;
  }
  return v;
}

export const THRESHOLD_KEYS: Record<MetricDef['type'], (keyof MetricDef)[]> = {
  lower_better: ['good', 'bad'],
  higher_better: ['good', 'bad'],
  range: ['bad_min', 'good_min', 'good_max', 'bad_max'],
};

export function parseConfig(text: string): ScoringConfig {
  const raw = parse(text) as Record<string, any>;
  if (!raw || typeof raw !== 'object') throw new ConfigError(['config is empty or not a YAML mapping']);
  const groups: ScoringConfig['groups'] = {};
  for (const [id, g] of Object.entries<any>(raw.groups ?? {})) groups[id] = { id, name: g?.name ?? id, base_weight: g?.base_weight };
  const criteria: ScoringConfig['criteria'] = {};
  for (const [id, c] of Object.entries<any>(raw.criteria ?? {})) criteria[id] = { ...c, id, metrics: Array.isArray(c?.metrics) ? c.metrics : [] };
  const cfg: ScoringConfig = {
    version: String(raw.version ?? ''),
    globals: { min_state_duration_s: 0, speaking_time_only: true, ...(raw.globals ?? {}) },
    languages: raw.languages ?? [],
    contexts: raw.contexts ?? [],
    modes: raw.modes ?? [],
    groups, groupOrder: Object.keys(groups),
    mode_group_weights: raw.mode_group_weights ?? {},
    gates: raw.gates ?? {},
    criteria, criterionOrder: Object.keys(criteria),
    report: { top_improvements: 3, levels: {}, ...(raw.report ?? {}) },
  };
  const issues = validateConfig(cfg);
  if (issues.length) throw new ConfigError(issues);
  return cfg;
}

function checkThreshold(where: string, v: unknown, langs: string[], issues: string[]) {
  if (v === undefined) { issues.push(`${where} is missing`); return; }
  if (isNum(v) || isTbd(v)) return;
  if (v && typeof v === 'object') {
    for (const l of langs) if (!(l in (v as object))) issues.push(`${where} has no value for language "${l}" (use TBD if unknown)`);
    for (const [l, x] of Object.entries(v as object)) if (!isNum(x) && !isTbd(x)) issues.push(`${where}.${l} must be a number or TBD`);
    return;
  }
  issues.push(`${where} must be a number, TBD, or a per-language map`);
}

/** Returns every problem found (empty = valid). */
export function validateConfig(cfg: ScoringConfig): string[] {
  const issues: string[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) < EPS;
  if (!cfg.version) issues.push('version is missing');
  if (!cfg.languages.length) issues.push('languages is empty');
  if (!cfg.modes.length) issues.push('modes is empty');
  if (!cfg.groupOrder.length) issues.push('groups is empty');
  if (!cfg.criterionOrder.length) issues.push('criteria is empty');

  let groupTotal = 0;
  for (const g of Object.values(cfg.groups)) {
    if (!isNum(g.base_weight) || g.base_weight <= 0) issues.push(`group ${g.id}: base_weight must be a positive number`);
    else groupTotal += g.base_weight;
  }
  if (cfg.groupOrder.length && !near(groupTotal, 100)) issues.push(`group base weights sum to ${groupTotal}, expected 100`);

  const perGroup: Record<string, number> = {};
  let criteriaTotal = 0;
  for (const c of Object.values(cfg.criteria)) {
    const at = `criterion ${c.id}`;
    if (!cfg.groups[c.group]) issues.push(`${at}: unknown group "${c.group}"`);
    if (!isNum(c.weight) || c.weight <= 0) issues.push(`${at}: weight must be a positive number`);
    else { perGroup[c.group] = (perGroup[c.group] ?? 0) + c.weight; criteriaTotal += c.weight; }
    for (const p of c.requires ?? []) if (!(c.params && p in c.params)) issues.push(`${at}: requires unknown param "${p}"`);
    for (const ctx of c.contexts ?? []) if (!cfg.contexts.includes(ctx)) issues.push(`${at}: unknown context "${ctx}"`);
    if (!c.metrics.length) { issues.push(`${at}: has no metrics`); continue; }
    const ids = new Set<string>();
    let wsum = 0;
    for (const m of c.metrics) {
      const mat = `${at} metric ${m.id ?? '?'}`;
      if (!m.id) issues.push(`${at}: a metric has no id`);
      else if (ids.has(m.id)) issues.push(`${mat}: duplicate id`);
      ids.add(m.id);
      if (!isNum(m.weight) || m.weight <= 0) issues.push(`${mat}: weight must be a positive number`); else wsum += m.weight;
      const keys = THRESHOLD_KEYS[m.type as MetricDef['type']];
      if (!keys) { issues.push(`${mat}: unknown type "${m.type}"`); continue; }
      for (const k of keys) checkThreshold(`${mat}.${k}`, m[k], cfg.languages, issues);
      for (const p of m.requires ?? []) if (!(c.params && p in c.params)) issues.push(`${mat}: requires unknown param "${p}"`);
      // Ordering, per language, only where every threshold is numeric (TBD is checked at scoring time).
      for (const lang of cfg.languages) {
        const t = keys.map((k) => resolveThreshold(m[k] as Threshold, lang));
        if (t.some((x) => x == null)) continue;
        const [a, b, c2, d] = t as number[];
        if (m.type === 'lower_better' && !(a! < b!)) issues.push(`${mat} [${lang}]: lower_better needs good < bad (got ${a} / ${b})`);
        if (m.type === 'higher_better' && !(a! > b!)) issues.push(`${mat} [${lang}]: higher_better needs good > bad (got ${a} / ${b})`);
        if (m.type === 'range' && !(a! <= b! && b! < c2! && c2! <= d!)) issues.push(`${mat} [${lang}]: range needs bad_min <= good_min < good_max <= bad_max (got ${t.join(', ')})`);
      }
    }
    if (!near(wsum, 1)) issues.push(`${at}: metric weights sum to ${+wsum.toFixed(6)}, expected 1`);
  }
  for (const g of Object.values(cfg.groups)) {
    const s = perGroup[g.id] ?? 0;
    if (isNum(g.base_weight) && !near(s, g.base_weight)) issues.push(`group ${g.id}: criterion weights sum to ${s}, expected base_weight ${g.base_weight}`);
  }
  if (cfg.criterionOrder.length && !near(criteriaTotal, 100)) issues.push(`criterion weights sum to ${criteriaTotal}, expected 100`);

  for (const mode of cfg.modes) {
    const w = cfg.mode_group_weights[mode];
    if (!w) { issues.push(`mode_group_weights: missing mode "${mode}"`); continue; }
    let s = 0;
    for (const g of cfg.groupOrder) {
      const x = w[g];
      if (!isNum(x) || x < 0) issues.push(`mode_group_weights.${mode}.${g} must be a number >= 0`); else s += x;
    }
    for (const g of Object.keys(w)) if (!cfg.groups[g]) issues.push(`mode_group_weights.${mode}: unknown group "${g}"`);
    if (!near(s, 100)) issues.push(`mode_group_weights.${mode} sums to ${s}, expected 100`);
  }
  for (const m of Object.keys(cfg.mode_group_weights)) if (!cfg.modes.includes(m)) issues.push(`mode_group_weights: "${m}" is not listed in modes`);

  const gt = cfg.gates;
  for (const g of gt.person_gate_groups ?? []) if (!cfg.groups[g]) issues.push(`gates.person_gate_groups: unknown group "${g}"`);
  for (const id of [...(gt.camera_context_drops ?? []), ...(gt.low_snr_unavailable ?? [])]) if (!cfg.criteria[id]) issues.push(`gates: unknown criterion "${id}"`);
  if (gt.camera_context_weight_to) {
    const to = cfg.criteria[gt.camera_context_weight_to];
    if (!to) issues.push(`gates.camera_context_weight_to: unknown criterion "${gt.camera_context_weight_to}"`);
    else for (const id of gt.camera_context_drops ?? []) if (cfg.criteria[id] && cfg.criteria[id]!.group !== to.group) issues.push(`gates: ${id} and ${to.id} must be in the same group to move weight`);
  }
  const allMetrics = new Set(Object.values(cfg.criteria).flatMap((c) => c.metrics.map((m) => m.id)));
  for (const m of gt.no_user_script_drops_metrics ?? []) if (!allMetrics.has(m)) issues.push(`gates.no_user_script_drops_metrics: unknown metric "${m}"`);
  for (const k of ['min_person_detected_ratio', 'high_noise_snr_db'] as const) if (gt[k] != null && !isNum(gt[k])) issues.push(`gates.${k} must be a number`);
  if (!isNum(cfg.globals.min_state_duration_s) || cfg.globals.min_state_duration_s < 0) issues.push('globals.min_state_duration_s must be a number >= 0');

  const lv = Object.entries(cfg.report.levels);
  if (!lv.length) issues.push('report.levels is empty');
  for (const [k, v] of lv) if (!isNum(v)) issues.push(`report.levels.${k} must be a number`);
  if (!Number.isInteger(cfg.report.top_improvements) || cfg.report.top_improvements < 0) issues.push('report.top_improvements must be an integer >= 0');
  return issues;
}
