// Strict validator of the standard files (agentme-edr-policy-021 rules 02, 03, 04, 05 and 10).
import type { FileKind, StandardFile, ValidationIssue } from '../shared/standard-types';
import {
  FILE_KINDS,
  FIXED_ATTRIBUTES,
  FINDING_DESCRIPTION_MAX_WORDS,
  HINT_CAPS,
  MAX_MEANING_WORDS,
  SCHEMA_VERSION,
  VOCABULARY,
  type Shape,
} from '../shared/standard-vocabulary';

import { wordCount } from './standard-text';

export type ValidationResult =
  | { ok: true; file: StandardFile }
  // `halt` is true for an unsupported schema_version: the caller must stop and tell the user.
  | { ok: false; halt: boolean; issues: ValidationIssue[] };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

const describe = (value: unknown): string => {
  if (Array.isArray(value)) return 'a list';
  if (value === null) return 'null';
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
};

const isDate = (value: unknown): boolean =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value));

// Returns the problem of a value against a shape, or undefined when it fits.
export const shapeProblem = (value: unknown, shape: Shape): string | undefined => {
  if (typeof shape === 'object') {
    return typeof value === 'string' && shape.enum.includes(value)
      ? undefined
      : `must be one of ${shape.enum.join(', ')}, got ${JSON.stringify(value)}`;
  }
  const fits: Record<Exclude<Shape, { enum: readonly string[] }>, () => boolean> = {
    string: () => typeof value === 'string',
    'string-or-number': () => typeof value === 'string' || typeof value === 'number',
    date: () => isDate(value),
    integer: () => Number.isInteger(value),
    number: () => typeof value === 'number' && Number.isFinite(value) && value >= 0,
    boolean: () => typeof value === 'boolean',
    strings: () => Array.isArray(value) && value.every((item) => typeof item === 'string'),
    objects: () => Array.isArray(value) && value.every((item) => isObject(item)),
    object: () => isObject(value),
  };
  const labels: Record<string, string> = {
    string: 'a string',
    'string-or-number': 'a string or a number',
    date: 'an ISO date (YYYY-MM-DD...)',
    integer: 'an integer',
    number: 'a non-negative number',
    boolean: 'true or false',
    strings: 'a list of strings',
    objects: 'a list of objects',
    object: 'an object',
  };
  return fits[shape]() ? undefined : `must be ${labels[shape]}, got ${describe(value)}`;
};

// Every attribute path of a value: objects add `.name`, list items add `[]`.
export const attributePaths = (value: unknown, prefix: string): string[] => {
  if (Array.isArray(value)) return value.flatMap((item) => attributePaths(item, `${prefix}[]`));
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([name, child]) => {
    const path = prefix === '' ? name : `${prefix}.${name}`;
    return [path, ...attributePaths(child, path)];
  });
};

const resolvePath = (record: unknown, path: string): { found: boolean } => {
  const step = (value: unknown, segments: string[]): boolean => {
    const [head, ...rest] = segments;
    if (head === undefined) return value !== undefined && value !== null;
    const isList = head.endsWith('[]');
    const name = isList ? head.slice(0, -2) : head;
    const child = isObject(value) ? value[name] : undefined;
    if (!isList) return step(child, rest);
    return Array.isArray(child) && child.length > 0 && child.every((item) => step(item, rest));
  };
  return { found: step(record, path.split('.')) };
};

const envelopeIssues = (
  raw: Json,
  file: string,
  expected: FileKind | undefined,
): ValidationIssue[] => {
  const issue = (path: string, message: string): ValidationIssue => ({ file, path, message });
  const checks: (ValidationIssue | undefined)[] = [
    typeof raw.kind === 'string' && FILE_KINDS.includes(raw.kind as FileKind)
      ? undefined
      : issue('kind', `must be one of ${FILE_KINDS.join(', ')}`),
    expected !== undefined && raw.kind !== expected
      ? issue('kind', `is ${JSON.stringify(raw.kind)} but ${expected} was expected`)
      : undefined,
    isText(raw.generator) ? undefined : issue('generator', 'must be the name of the writing skill'),
    isDate(raw.generated_at) ? undefined : issue('generated_at', 'must be an ISO 8601 date'),
    isObject(raw.scope) ? undefined : issue('scope', 'must be an object'),
    Array.isArray(raw.required) && raw.required.every((item) => isText(item))
      ? undefined
      : issue('required', 'must be a list of attribute paths'),
    Array.isArray(raw.warnings) && raw.warnings.every((item) => typeof item === 'string')
      ? undefined
      : issue('warnings', 'must be a list of texts'),
    Array.isArray(raw.records) ? undefined : issue('records', 'must be a list'),
  ];
  return checks.filter((item): item is ValidationIssue => item !== undefined);
};

const fieldMetaIssues = (meta: unknown, file: string): ValidationIssue[] => {
  if (!isObject(meta)) return [{ file, path: 'field_meta', message: 'must be an object' }];
  return Object.entries(meta).flatMap(([path, value]) => {
    const where = (message: string): ValidationIssue => ({
      file,
      path: `field_meta.${path}`,
      message,
    });
    if (!isObject(value)) return [where('must be { meaning, sensitive }')];
    const meaning = typeof value.meaning === 'string' ? value.meaning.trim() : '';
    return [
      meaning === '' ? where('meaning is required') : undefined,
      meaning.split(/\s+/).length > MAX_MEANING_WORDS
        ? where(`meaning must have under ${MAX_MEANING_WORDS + 1} words`)
        : undefined,
      typeof value.sensitive === 'boolean' ? undefined : where('sensitive must be true or false'),
    ].filter((item): item is ValidationIssue => item !== undefined);
  });
};

type IssueFor = (path: string, message: string) => ValidationIssue;

const attributeIssues = (
  record: Record<string, unknown>,
  raw: Json,
  kind: FileKind,
  issue: IssueFor,
): ValidationIssue[] => {
  const meta = isObject(raw.field_meta) ? raw.field_meta : {};
  const vocabulary = VOCABULARY[kind];
  return Object.entries(record)
    .filter(([name]) => !FIXED_ATTRIBUTES.includes(name))
    .flatMap(([name, value]) => {
      const shape = vocabulary[name]?.shape;
      const problem = shape === undefined ? undefined : shapeProblem(value, shape);
      const words = typeof value === 'string' ? wordCount(value) : 0;
      return [
        ...(kind === 'findings' && name === 'description' && words > FINDING_DESCRIPTION_MAX_WORDS
          ? [
              issue(
                name,
                `has ${words} words; at most ${FINDING_DESCRIPTION_MAX_WORDS} are allowed (keep the rest in details)`,
              ),
            ]
          : []),
        ...(name in meta
          ? []
          : [issue(name, 'is not explained by field_meta (add meaning and sensitive)')]),
        ...(problem === undefined ? [] : [issue(name, problem)]),
      ];
    });
};

const requiredIssues = (
  record: Record<string, unknown>,
  raw: Json,
  issue: IssueFor,
): ValidationIssue[] =>
  (Array.isArray(raw.required) ? raw.required.filter(isText) : [])
    .filter((path) => !resolvePath(record, path).found)
    .map((path) => issue(path, 'is required by this file but missing'));

const findingRefIssues = (
  record: Record<string, unknown>,
  kind: FileKind,
  issue: IssueFor,
): ValidationIssue[] => {
  if (kind !== 'actions') return [];
  // An empty list is valid: the fix of another team closes no finding itself (rule 09 of agentme-edr-021).
  if (!Array.isArray(record.findings)) {
    return [
      issue(
        'findings',
        'every action must list the findings it closes (an empty list is allowed for the fix of another team)',
      ),
    ];
  }
  return record.findings
    .filter((ref) => !(isObject(ref) && isText(ref.producer) && isText(ref.key)))
    .map(() => issue('findings[]', 'each item must be { producer, key }'));
};

const HINT_TEXT_LISTS = ['facts', 'tips'] as const;
const HINT_LISTS = [...HINT_TEXT_LISTS, 'links', 'files'] as const;

const hintListIssues = (
  record: Record<string, unknown>,
  name: (typeof HINT_LISTS)[number],
  issue: IssueFor,
): ValidationIssue[] => {
  const value = record[name];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return [];
  const cap = HINT_CAPS[name];
  const texts = (HINT_TEXT_LISTS as readonly string[]).includes(name);
  return [
    value.length > cap
      ? issue(name, `has ${value.length} items; at most ${cap} are allowed`)
      : undefined,
    ...value.map((item, index) => {
      if (item.trim() === '') return issue(`${name}[${index}]`, 'must not be empty');
      if (texts && item.length > HINT_CAPS.text)
        return issue(
          `${name}[${index}]`,
          `has ${item.length} characters; at most ${HINT_CAPS.text} are allowed`,
        );
      if (texts && /[\r\n]/u.test(item))
        return issue(`${name}[${index}]`, 'must be plain text on one line');
      if (name === 'links' && !/^https?:\/\/\S+$/u.test(item))
        return issue(`${name}[${index}]`, 'must be an http or https URL');
      return;
    }),
  ].filter((item): item is ValidationIssue => item !== undefined);
};

// Rule 14 of the standard: the key is a finding reference, the lists have caps and a skipped or
// failed hint says why; a skipped hint carries no text, because it is how sensitive findings are marked.
const hintIssues = (
  record: Record<string, unknown>,
  kind: FileKind,
  issue: IssueFor,
): ValidationIssue[] => {
  if (kind !== 'action-hints') return [];
  const { status } = record;
  const needsReason = status === 'failed' || status === 'skipped';
  const carried = HINT_LISTS.filter(
    (name) => Array.isArray(record[name]) && record[name].length > 0,
  );
  return [
    typeof record.key === 'string' && !/^[^:\s]+:\S/u.test(record.key)
      ? issue('key', 'must be <producer>:<finding key>')
      : undefined,
    status === undefined ? issue('status', 'is required') : undefined,
    needsReason && !isText(record.reason)
      ? issue('reason', `is required when status is ${String(status)}`)
      : undefined,
    status === 'skipped' && carried.length > 0
      ? issue(carried[0], 'must be left out when status is skipped (no text of a skipped finding)')
      : undefined,
    ...HINT_LISTS.flatMap((name) => hintListIssues(record, name, issue)),
  ].filter((item): item is ValidationIssue => item !== undefined);
};

const providerIssues = (raw: Json, file: string, kind: unknown): ValidationIssue[] => {
  if (raw.provider === undefined) return [];
  const problem = (message: string): ValidationIssue => ({ file, path: 'provider', message });
  if (kind !== 'action-hints') return [problem('only an action-hints file has a provider')];
  return isObject(raw.provider) && isText(raw.provider.skill) && isText(raw.provider.command)
    ? []
    : [problem('must be { skill, command } with both as text')];
};

const recordIssues = (
  record: unknown,
  index: number,
  kind: FileKind,
  raw: Json,
  file: string,
  seen: Set<string>,
): ValidationIssue[] => {
  if (!isObject(record)) {
    return [{ file, path: `records[${index}]`, message: 'must be an object' }];
  }
  const key = isText(record.key) ? record.key : `records[${index}]`;
  const issue = (path: string, message: string): ValidationIssue => ({ file, key, path, message });
  const out: ValidationIssue[] = [];
  if (!isText(record.key)) out.push(issue('key', 'is required and must be a text'));
  else if (seen.has(record.key)) out.push(issue('key', 'is used by another record of this file'));
  else seen.add(record.key);
  if (!isText(record.title)) out.push(issue('title', 'is required and must be a text'));
  return [
    ...out,
    ...attributeIssues(record, raw, kind, issue),
    ...requiredIssues(record, raw, issue),
    ...findingRefIssues(record, kind, issue),
    ...hintIssues(record, kind, issue),
  ];
};

// Validates a parsed file. `file` names the file in every message.
export const validateStandardFile = (
  raw: unknown,
  file: string,
  expectedKind?: FileKind,
): ValidationResult => {
  if (!isObject(raw)) {
    return {
      ok: false,
      halt: false,
      issues: [{ file, message: 'the file must be a JSON object' }],
    };
  }
  if (raw.schema_version !== SCHEMA_VERSION) {
    const version = JSON.stringify(raw.schema_version);
    return {
      ok: false,
      halt: true,
      issues: [
        {
          file,
          path: 'schema_version',
          message: `${version ?? 'missing'} is not supported: this library reads version ${SCHEMA_VERSION}; upgrade the skill that reads it or the skill that wrote the file`,
        },
      ],
    };
  }
  const envelope = envelopeIssues(raw, file, expectedKind);
  const kind = FILE_KINDS.includes(raw.kind as FileKind) ? (raw.kind as FileKind) : undefined;
  const records = Array.isArray(raw.records) && kind !== undefined ? raw.records : [];
  const seen = new Set<string>();
  const issues = [
    ...envelope,
    ...providerIssues(raw, file, raw.kind),
    ...fieldMetaIssues(raw.field_meta, file),
    ...(kind === undefined
      ? []
      : records.flatMap((record, index) => recordIssues(record, index, kind, raw, file, seen))),
  ];
  return issues.length === 0
    ? { ok: true, file: raw as unknown as StandardFile }
    : { ok: false, halt: false, issues };
};

export const formatIssue = (issue: ValidationIssue): string =>
  [
    issue.file,
    issue.key === undefined ? undefined : `record ${issue.key}`,
    issue.path === undefined ? undefined : `attribute ${issue.path}`,
    issue.message,
  ]
    .filter((part) => part !== undefined)
    .join(': ');
