import {
  DEFAULT_CLUSTER_BY,
  DEFAULT_DETAIL_TOP,
  DEFAULT_MAX_ROWS,
  DEFAULT_URGENCY_DAYS,
  DEFAULT_WORD_CAPS,
} from '../shared/constants';
import type { WordCapName } from '../shared/constants';
import { usageError } from '../shared/errors';
import type { Config } from '../shared/types';

export const defaultConfig = (): Config => ({
  cluster_by: [...DEFAULT_CLUSTER_BY],
  urgency_days: DEFAULT_URGENCY_DAYS,
  detail_top: DEFAULT_DETAIL_TOP,
  max_rows: DEFAULT_MAX_ROWS,
  max_effort_days: null,
  word_caps: { ...DEFAULT_WORD_CAPS },
  sensitive_types: [],
  how_to_sources: [],
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() !== '');

const wholeNumber = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min;

const wordCapsOf = (value: unknown, source: string): Config['word_caps'] => {
  if (!isObject(value)) throw usageError(`${source}: word_caps must be an object`);
  const unknown = Object.keys(value).filter((name) => !(name in DEFAULT_WORD_CAPS));
  if (unknown.length > 0) {
    throw usageError(`${source}: unknown word_caps key ${unknown.join(', ')}`);
  }
  const caps = { ...DEFAULT_WORD_CAPS } as Record<WordCapName, number>;
  for (const [name, cap] of Object.entries(value)) {
    if (!wholeNumber(cap, 1))
      throw usageError(`${source}: word_caps.${name} must be an integer >= 1`);
    caps[name as WordCapName] = cap;
  }
  return caps;
};

const maxEffortOf = (value: unknown, source: string): number | null => {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && value > 0) return value;
  throw usageError(`${source}: max_effort_days must be a number > 0 or null`);
};

const KEYS = [
  'cluster_by',
  'urgency_days',
  'detail_top',
  'max_rows',
  'max_effort_days',
  'word_caps',
  'sensitive_types',
  'how_to_sources',
];

// Validates the optional --config file; an unknown key or a wrong type exits with code 2 (rule 12
// of agentme-edr-021). Missing keys keep their generic default.
export const parseConfig = (raw: unknown, source: string): Config => {
  if (!isObject(raw)) throw usageError(`${source}: the config must be a JSON object`);
  const unknown = Object.keys(raw).filter((name) => !KEYS.includes(name));
  if (unknown.length > 0) {
    throw usageError(`${source}: unknown key ${unknown.join(', ')} (allowed: ${KEYS.join(', ')})`);
  }
  const base = defaultConfig();
  const pick = <T>(
    name: string,
    ok: (value: unknown) => value is T,
    hint: string,
  ): T | undefined => {
    if (raw[name] === undefined) return undefined;
    if (!ok(raw[name])) throw usageError(`${source}: ${name} must be ${hint}`);
    return raw[name];
  };
  const clusterBy = pick('cluster_by', textList, 'a list of finding attribute names');
  if (clusterBy?.length === 0) throw usageError(`${source}: cluster_by must not be empty`);
  return {
    cluster_by: clusterBy ?? base.cluster_by,
    urgency_days:
      pick('urgency_days', (v): v is number => wholeNumber(v, 0), 'an integer >= 0') ??
      base.urgency_days,
    detail_top:
      pick('detail_top', (v): v is number => wholeNumber(v, 0), 'an integer >= 0') ??
      base.detail_top,
    max_rows:
      pick('max_rows', (v): v is number => wholeNumber(v, 1), 'an integer >= 1') ?? base.max_rows,
    max_effort_days: maxEffortOf(raw.max_effort_days, source),
    word_caps: raw.word_caps === undefined ? base.word_caps : wordCapsOf(raw.word_caps, source),
    sensitive_types: pick('sensitive_types', textList, 'a list of finding types') ?? [],
    how_to_sources: pick('how_to_sources', textList, 'a list of places to search') ?? [],
  };
};
