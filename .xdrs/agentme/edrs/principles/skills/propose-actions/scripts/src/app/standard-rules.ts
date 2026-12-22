// Rules of agentme-edr-policy-021 used by this skill: pending findings, urgency from the target
// date, assumed values, ordering and the one-file-per-producer check.
import {
  DEFAULT_SEVERITY,
  DEFAULT_STATUS,
  DEFAULT_URGENCY_DAYS,
  PENDING_STATUSES,
} from '../shared/constants';
import { VOCABULARY } from '../shared/skill-commons';
import type {
  Action,
  Finding,
  FindingsFile,
  StandardFile,
  Urgency,
  ValidationIssue,
} from '../shared/skill-commons';

const DAY_MS = 86_400_000;

// `then` is a vocabulary value of the standard (rule 07), not a promise.
/* eslint-disable unicorn/no-thenable */
export const URGENCY_RANK: Record<Urgency, number> = { now: 0, then: 1, later: 2 };
export const URGENCY_ICON: Record<Urgency, string> = { now: '🔴', then: '🟡', later: '🔵' };
/* eslint-enable unicorn/no-thenable */

// A missing status means open (rule 05).
export const isPending = (finding: Finding): boolean =>
  finding.status === undefined || PENDING_STATUSES.includes(finding.status);

const dayOf = (isoDate: string): number => Date.parse(isoDate.slice(0, 10));

// Rule 06: today or past is now; within `urgencyDays` is then; otherwise, or without a date, later.
export const urgencyOfDate = (
  targetDate: string | undefined,
  today: string,
  urgencyDays: number = DEFAULT_URGENCY_DAYS,
): Urgency => {
  if (targetDate === undefined || Number.isNaN(dayOf(targetDate))) return 'later';
  const days = Math.round((dayOf(targetDate) - dayOf(today)) / DAY_MS);
  if (days <= 0) return 'now';
  return days <= urgencyDays ? 'then' : 'later';
};

export const mostUrgent = (urgencies: readonly Urgency[]): Urgency =>
  urgencies.reduce<Urgency>(
    (best, item) => (URGENCY_RANK[item] < URGENCY_RANK[best] ? item : best),
    'later',
  );

export type MissingValues = { key: string; attributes: string[] };

const ASSUMABLE = ['severity', 'status', 'target_date'] as const;

// Findings that lack severity, status or target date: ask once per producer (rule 07).
export const missingValues = (file: FindingsFile): MissingValues[] =>
  file.records
    .map((record) => ({
      key: record.key,
      attributes: ASSUMABLE.filter(
        (name) => record[name] === undefined && !(record.assumed ?? []).includes(name),
      ),
    }))
    .filter((item) => item.attributes.length > 0);

export type AssumedAnswers = { severity?: string; status?: string; target_date?: string };

// Applies the defaults (or the user's answers) to the missing values, marks them in `assumed` and
// adds one warning. Returns the file unchanged when nothing is missing.
export const applyAssumptions = (
  file: FindingsFile,
  answers: AssumedAnswers = {},
): FindingsFile => {
  const missing = missingValues(file);
  if (missing.length === 0) return file;
  const values: Record<string, string | undefined> = {
    severity: answers.severity ?? DEFAULT_SEVERITY,
    status: answers.status ?? DEFAULT_STATUS,
    target_date: answers.target_date,
  };
  const byKey = new Map(missing.map((item) => [item.key, item.attributes]));
  const records = file.records.map((record) => {
    const names = byKey.get(record.key) ?? [];
    if (names.length === 0) return record;
    const filled = Object.fromEntries(
      names.flatMap((name) => (values[name] === undefined ? [] : [[name, values[name]]])),
    );
    return { ...record, ...filled, assumed: [...(record.assumed ?? []), ...names] };
  });
  const attributes = [...new Set(missing.flatMap((item) => item.attributes))];
  const meta = Object.fromEntries(
    [...attributes, 'assumed'].map((name) => {
      const { meaning, sensitive } = VOCABULARY.findings[name];
      return [name, file.field_meta[name] ?? { meaning, sensitive }];
    }),
  );
  return {
    ...file,
    field_meta: { ...file.field_meta, ...meta },
    records,
    warnings: [
      ...file.warnings,
      `${missing.length} finding(s) of ${file.generator} lacked ${attributes.join(', ')}; the values were assumed`,
    ],
  };
};

// Rule 10: two findings files of the same producer in one input halt and ask which one to use.
export const producerConflicts = (
  files: readonly { path: string; file: StandardFile }[],
): ValidationIssue[] => {
  const byProducer = new Map<string, string[]>();
  for (const { path, file } of files) {
    byProducer.set(file.generator, [...(byProducer.get(file.generator) ?? []), path]);
  }
  return [...byProducer.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([producer, paths]) => ({
      file: paths.join(', '),
      message: `two findings files of the producer ${producer}: ask which one to use`,
    }));
};

const dueDay = (action: Action): number => {
  const date = action.target?.date;
  return date === undefined ? Number.POSITIVE_INFINITY : dayOf(date);
};

// Most urgent first, then more findings, then the nearest date; every action stays after the
// actions it depends on.
export const orderActions = (actions: readonly Action[]): Action[] => {
  const sorted = [...actions].sort(
    (a, b) =>
      URGENCY_RANK[a.urgency ?? 'later'] - URGENCY_RANK[b.urgency ?? 'later'] ||
      b.findings.length - a.findings.length ||
      dueDay(a) - dueDay(b) ||
      a.key.localeCompare(b.key),
  );
  const keys = new Set(sorted.map((action) => action.key));
  const place = (done: Action[], rest: Action[]): Action[] => {
    if (rest.length === 0) return done;
    const doneKeys = new Set(done.map((action) => action.key));
    const next =
      rest.find((action) =>
        (action.depends_on ?? []).every((dep) => doneKeys.has(dep) || !keys.has(dep)),
      ) ?? rest[0];
    return place(
      [...done, next],
      rest.filter((action) => action !== next),
    );
  };
  return place([], sorted);
};
