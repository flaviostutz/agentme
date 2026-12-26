import {
  DEFAULT_CLUSTER_BY,
  DEFAULT_DETAIL_TOP,
  DEFAULT_DISCLAIMER,
  DEFAULT_FALLBACK_GROUP,
  DEFAULT_MAX_ROWS,
  DEFAULT_SPREAD_DAYS,
  DEFAULT_URGENCY_WINDOWS,
  DEFAULT_WORD_CAPS,
  HIGH_SEVERITIES,
} from '../shared/constants';
import type { WordCapName } from '../shared/constants';
import { usageError } from '../shared/errors';
import { SEVERITIES, URGENCIES } from '../shared/skill-commons';
import type { Severity, Urgency } from '../shared/skill-commons';
import type { Config, UrgencyRule, UrgencyRules } from '../shared/types';

// Each severity has its own window; a given `urgency_days` replaces `then_days` of all of them and
// `now_days` is kept at most as large. Critical and high are now without a date, the others later.
export const defaultUrgencyRules = (thenDays: number | null = null): UrgencyRules =>
  Object.fromEntries(
    SEVERITIES.map((severity): [Severity, UrgencyRule] => {
      const window = DEFAULT_URGENCY_WINDOWS[severity];
      return [
        severity,
        {
          now_days: thenDays === null ? window.now_days : Math.min(window.now_days, thenDays),
          then_days: thenDays ?? window.then_days,
          no_date: HIGH_SEVERITIES.includes(severity) ? 'now' : 'later',
        },
      ];
    }),
  ) as UrgencyRules;

export const defaultConfig = (): Config => ({
  cluster_by: [...DEFAULT_CLUSTER_BY],
  urgency_days: null,
  urgency_rules: defaultUrgencyRules(),
  detail_top: DEFAULT_DETAIL_TOP,
  max_rows: DEFAULT_MAX_ROWS,
  max_effort_days: null,
  word_caps: { ...DEFAULT_WORD_CAPS },
  sensitive_types: [],
  how_to_sources: [],
  fallback_group: DEFAULT_FALLBACK_GROUP,
  disclaimer: DEFAULT_DISCLAIMER,
  placeholder_spread_days: DEFAULT_SPREAD_DAYS,
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() !== '');

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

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

const RULE_KEYS = ['now_days', 'then_days', 'no_date'];

// `urgency_rules` overrides, per severity, the default rule built from `urgency_days`; any key of
// a rule may be left out.
const urgencyRulesOf = (value: unknown, thenDays: number | null, source: string): UrgencyRules => {
  const base = defaultUrgencyRules(thenDays);
  if (value === undefined) return base;
  if (!isObject(value)) throw usageError(`${source}: urgency_rules must be an object`);
  const unknown = Object.keys(value).filter(
    (name) => !(SEVERITIES as readonly string[]).includes(name),
  );
  if (unknown.length > 0) {
    throw usageError(
      `${source}: unknown urgency_rules severity ${unknown.join(', ')} (allowed: ${SEVERITIES.join(', ')})`,
    );
  }
  const merged = Object.fromEntries(
    SEVERITIES.map((severity): [Severity, UrgencyRule] => {
      const rule = value[severity];
      if (rule === undefined) return [severity, base[severity]];
      if (!isObject(rule))
        throw usageError(`${source}: urgency_rules.${severity} must be an object`);
      const extra = Object.keys(rule).filter((name) => !RULE_KEYS.includes(name));
      if (extra.length > 0) {
        throw usageError(
          `${source}: unknown urgency_rules.${severity} key ${extra.join(', ')} (allowed: ${RULE_KEYS.join(', ')})`,
        );
      }
      const { now_days: nowDays, then_days: thenDays2, no_date: noDate } = rule;
      if (nowDays !== undefined && typeof nowDays !== 'number')
        throw usageError(`${source}: urgency_rules.${severity}.now_days must be an integer`);
      if (thenDays2 !== undefined && !wholeNumber(thenDays2, 0))
        throw usageError(`${source}: urgency_rules.${severity}.then_days must be an integer >= 0`);
      if (noDate !== undefined && !(URGENCIES as readonly unknown[]).includes(noDate))
        throw usageError(
          `${source}: urgency_rules.${severity}.no_date must be one of ${URGENCIES.join(', ')}`,
        );
      const resolved: UrgencyRule = {
        now_days: (nowDays as number | undefined) ?? base[severity].now_days,
        then_days: (thenDays2 as number | undefined) ?? base[severity].then_days,
        no_date: (noDate as Urgency | undefined) ?? base[severity].no_date,
      };
      if (!Number.isInteger(resolved.now_days) || resolved.now_days > resolved.then_days) {
        throw usageError(
          `${source}: urgency_rules.${severity} needs an integer now_days that is at most then_days`,
        );
      }
      return [severity, resolved];
    }),
  ) as UrgencyRules;
  return merged;
};

const maxEffortOf = (value: unknown, source: string): number | null => {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && value > 0) return value;
  throw usageError(`${source}: max_effort_days must be a number > 0 or null`);
};

const KEYS = [
  'cluster_by',
  'urgency_days',
  'urgency_rules',
  'detail_top',
  'max_rows',
  'max_effort_days',
  'word_caps',
  'sensitive_types',
  'how_to_sources',
  'fallback_group',
  'disclaimer',
  'placeholder_spread_days',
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
  const urgencyDays =
    raw.urgency_days === null
      ? null
      : (pick('urgency_days', (v): v is number => wholeNumber(v, 0), 'an integer >= 0') ?? null);
  return {
    cluster_by: clusterBy ?? base.cluster_by,
    urgency_days: urgencyDays,
    urgency_rules: urgencyRulesOf(raw.urgency_rules, urgencyDays, source),
    detail_top:
      pick('detail_top', (v): v is number => wholeNumber(v, 0), 'an integer >= 0') ??
      base.detail_top,
    max_rows:
      pick('max_rows', (v): v is number => wholeNumber(v, 1), 'an integer >= 1') ?? base.max_rows,
    max_effort_days: maxEffortOf(raw.max_effort_days, source),
    word_caps: raw.word_caps === undefined ? base.word_caps : wordCapsOf(raw.word_caps, source),
    sensitive_types: pick('sensitive_types', textList, 'a list of finding types') ?? [],
    how_to_sources: pick('how_to_sources', textList, 'a list of places to search') ?? [],
    fallback_group: pick('fallback_group', isText, 'a non-empty text') ?? base.fallback_group,
    disclaimer: pick('disclaimer', isText, 'a non-empty text') ?? base.disclaimer,
    placeholder_spread_days:
      pick('placeholder_spread_days', (v): v is number => wholeNumber(v, 1), 'an integer >= 1') ??
      base.placeholder_spread_days,
  };
};
