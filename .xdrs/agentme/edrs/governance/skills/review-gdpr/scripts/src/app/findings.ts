import {
  type FindingsFile,
  type Finding as StandardFinding,
  buildStandardFile,
} from '../shared/skill-commons';

import type { CheckMode, CheckResult, Severity } from './check';

export const GENERATOR = 'review-gdpr';

export type JudgedFinding = {
  readonly severity: Severity;
  readonly rule: string;
  readonly file: string;
  readonly line?: number | null;
  readonly title: string;
  readonly description?: string;
};

export type FindingsInput = {
  readonly check: CheckResult;
  readonly judged?: readonly JudgedFinding[];
  readonly application: string;
  readonly runId: string;
  readonly now: Date;
};

const SEVERITY_MAP = { ERROR: 'high', WARNING: 'medium' } as const;
const HUB_RULE = 'agentme-adr-policy-501';
const MODE_RULES: Readonly<Record<CheckMode, string>> = {
  missing: `${HUB_RULE}.03-hub-policy-is-mandatory`,
  multiple: `${HUB_RULE}.03-hub-policy-is-mandatory`,
  invalid: `${HUB_RULE}.04-hub-entry-format`,
  'opted-out': `${HUB_RULE}.05-opt-out-form`,
  applicable: `${HUB_RULE}.06-applicable-form`,
};
const NOT_APPLICABLE_RULE = `${HUB_RULE}.07-not-applicable-entry`;
const NOT_APPLICABLE_MESSAGE =
  /not-applicable|requires (?:Reasoning|Owner|Review-date)|Review-date/u;
// Emails and long digit runs: values the findings must never carry.
const PERSONAL_DATA_LOOKALIKE = /[\w.+-]+@[\w-]+\.[\w.-]+|\d{9,}/u;
const JUDGED_KEYS = new Set(['severity', 'rule', 'file', 'line', 'title', 'description']);

const capitalise = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const location = (file: string, line: number | null | undefined): string =>
  line === null || line === undefined ? file : `${file}:${line}`;

const checkRule = (mode: CheckMode, message: string): string =>
  mode === 'applicable' && NOT_APPLICABLE_MESSAGE.test(message)
    ? NOT_APPLICABLE_RULE
    : MODE_RULES[mode];

type Entry = {
  readonly severity: Severity;
  readonly rule: string;
  readonly file: string;
  readonly line?: number | null;
  readonly title: string;
  readonly description: string;
  readonly type: string;
};

const entriesOf = (input: FindingsInput): Entry[] => [
  ...input.check.findings.map((finding) => ({
    severity: finding.severity,
    rule: checkRule(input.check.mode, finding.message),
    file: finding.file,
    line: finding.line,
    title: capitalise(finding.message),
    description: `Breaks ${checkRule(input.check.mode, finding.message)}.`,
    type: 'hub-check',
  })),
  ...(input.judged ?? []).map((finding) => ({
    ...finding,
    description: finding.description ?? `Breaks ${finding.rule}.`,
    type: 'judgement',
  })),
];

// Key = rule + location; a repeat of the same pair gets #2, #3 in report order so keys stay unique.
const keyed = (entries: readonly Entry[]): StandardFinding[] => {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const place = location(entry.file, entry.line);
    const base = `${entry.rule}@${place}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return {
      key: count === 1 ? base : `${base}#${count}`,
      title: entry.title,
      type: entry.type,
      rule: entry.rule,
      severity: SEVERITY_MAP[entry.severity],
      status: 'open',
      resource: place,
      description: entry.description,
    };
  });
};

export const buildFindings = (input: FindingsInput): FindingsFile => {
  const warnings = [
    ...(input.judged === undefined
      ? [
          'Only the hub check is included: pass --judged to add the findings of the judgement phases.',
        ]
      : []),
    ...(input.check.externalPointers > 0
      ? [`${input.check.externalPointers} external pointer(s) were not verified offline.`]
      : []),
  ];
  return buildStandardFile({
    kind: 'findings',
    generator: GENERATOR,
    generatedAt: input.now.toISOString(),
    scope: { application: input.application, run: input.runId, hub_mode: input.check.mode },
    required: ['key', 'title', 'type', 'rule', 'severity', 'status', 'resource', 'description'],
    warnings,
    records: keyed(entriesOf(input)),
    fieldMeta: {
      rule: {
        meaning: 'Policy rule the finding breaks, as policy-name.NN-rule',
        sensitive: false,
      },
    },
  });
};

const judgedError = (index: number, problem: string): Error =>
  new Error(`judged finding ${index + 1}: ${problem}`);

const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

const isLine = (value: unknown): boolean =>
  value === undefined || value === null || (Number.isInteger(value) && (value as number) > 0);

const problemOf = (record: Record<string, unknown>): string | undefined => {
  const unknown = Object.keys(record).find((name) => !JUDGED_KEYS.has(name));
  if (unknown !== undefined) return `unknown attribute ${unknown}`;
  if (record['severity'] !== 'ERROR' && record['severity'] !== 'WARNING')
    return 'severity must be ERROR or WARNING';
  if (!text(record['rule']) || !text(record['file']) || !text(record['title']))
    return 'rule, file and title must be non-empty text';
  if (!isLine(record['line'])) return 'line must be a positive integer or null';
  if (record['description'] !== undefined && !text(record['description']))
    return 'description must be non-empty text';
  const shown = `${record['title']} ${record['description'] ?? ''}`;
  return PERSONAL_DATA_LOOKALIKE.test(shown)
    ? 'title or description looks like a personal data value; refer to type and location'
    : undefined;
};

const parseJudgedItem = (item: unknown, index: number): JudgedFinding => {
  if (typeof item !== 'object' || item === null || Array.isArray(item))
    throw judgedError(index, 'must be an object');
  const problem = problemOf(item as Record<string, unknown>);
  if (problem !== undefined) throw judgedError(index, problem);
  return item as JudgedFinding;
};

const parseJson = (content: string): unknown => {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`judged file is not valid JSON: ${(error as Error).message}`);
  }
};

export const parseJudged = (content: string): JudgedFinding[] => {
  const parsed = parseJson(content);
  if (!Array.isArray(parsed)) throw new Error('judged file must be a JSON array');
  return parsed.map((item, index) => parseJudgedItem(item, index));
};
