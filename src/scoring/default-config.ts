/** The bundled config (scoring/scoring_config.yaml, embedded at build time), parsed and validated once. */
import { parseConfig } from './config.ts';
import { SCORING_CONFIG_YAML } from './config.embedded.ts';
import type { ScoringConfig } from './types.ts';

let cached: ScoringConfig | null = null;
export const defaultScoringConfig = (): ScoringConfig => (cached ??= parseConfig(SCORING_CONFIG_YAML));
