// Maps the outcomes of the scans to the standard findings file (agentme-edr-policy-021).
import {
  FINDING_DESCRIPTION_MAX_WORDS,
  type FindingsFile,
  buildStandardFile,
  wordCount,
} from '../shared/skill-commons';
import { FIX_MAX_WORDS, GENERATOR, SKILLSPECTOR_VERSION } from '../shared/constants';

import type { Hygiene } from './baseline';
import type { SkillOutcome } from './scan-skill';
import type { IssueSeverity, ScanIssue } from './scan-result';

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export type RunContext = {
  readonly runId: string;
  // Fix text per finding key, written from the context of the skill; it replaces the scanner advice.
  readonly fixes?: Readonly<Record<string, string>>;
  readonly now: Date;
  readonly osvDb?: string;
};

export type Counts = Readonly<Record<FindingSeverity, number>>;

const SEVERITY_MAP: Readonly<Record<IssueSeverity, FindingSeverity>> = {
  CRITICAL: 'critical',
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
  INFO: 'info',
};

export const countBySeverity = (issues: readonly ScanIssue[]): Counts => {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const issue of issues) {
    counts[SEVERITY_MAP[issue.severity]] += 1;
  }
  return counts;
};

export const osvMode = (osvDb: string | undefined): string =>
  osvDb === undefined ? 'network lookups to osv.dev' : 'offline OSV database (--osv-db)';

// A partial scan is never reported as SAFE: the unchecked part may hold the problem.
export const verdictOf = (outcome: SkillOutcome): string => {
  if (outcome.scan === undefined) return 'FAILED';
  const { recommendation, complete } = outcome.scan;
  return !complete && recommendation === 'SAFE' ? 'UNVERIFIED' : recommendation;
};

type Draft = {
  readonly keyParts: readonly string[];
  readonly title: string;
  readonly type: string;
  readonly severity: FindingSeverity;
  readonly rule: string;
  readonly skill: string;
  readonly resource: string;
  readonly description: string;
  readonly remediation: string;
};

// First sentence of the scanner advice, cut at FIX_MAX_WORDS words so that it fits a table cell.
export const shortFix = (text: string): string => {
  const sentence = text.trim().split(/(?<=[.!?])\s/)[0] ?? '';
  const words = sentence.split(/\s+/).filter((word) => word !== '');
  return words.length <= FIX_MAX_WORDS
    ? words.join(' ')
    : `${words.slice(0, FIX_MAX_WORDS).join(' ')}…`;
};

const place = (skill: string, file: string, line: number | null): string =>
  `${skill}/${file === '' ? 'SKILL.md' : file}${line === null ? '' : `:${line}`}`;

const oneLine = (value: string): string => value.replaceAll(/\s+/g, ' ').trim();

// A fence longer than any backtick run in the text, so that the text cannot close it.
export const fenceFor = (text: string): string =>
  '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((run) => run[0].length + 1)));

// Keeps the first `max` words of a text with its line breaks and marks the cut with `…`.
const cutWords = (text: string, max: number): string => {
  const out: string[] = [];
  let left = max;
  for (const line of text.split('\n')) {
    const count = wordCount(line);
    if (count <= left) {
      out.push(line);
      left -= count;
    } else {
      const kept = line.trim().split(/\s+/).slice(0, left).join(' ');
      if (kept === '' && out.length > 0) out[out.length - 1] += '…';
      else out.push(`${kept}…`);
      break;
    }
  }
  return out.join('\n');
};

// The first paragraphs that fit in `max` words; the one that crosses the limit is cut.
const fitParagraphs = (paragraphs: readonly string[], max: number): string[] => {
  const out: string[] = [];
  let left = max;
  for (const paragraph of paragraphs) {
    const count = wordCount(paragraph);
    if (count > left) {
      if (left > 0) out.push(cutWords(paragraph, left));
      break;
    }
    out.push(paragraph);
    left -= count;
  }
  return out;
};

// The label and the two fences of the code block count as words.
const CODE_BLOCK_WORDS = 3;

// The description keeps the explanation and every raw hint of the scanner, one paragraph each, up to
// FINDING_DESCRIPTION_MAX_WORDS words (agentme-edr-policy-021 rule 04). The code snippet comes last,
// fenced, so that the report can show it as code; it is the first part to be cut.
export const bodyOf = (issue: ScanIssue): string => {
  const details = [
    issue.confidence === null ? '' : `confidence ${issue.confidence}`,
    issue.surface === '' ? '' : `surface ${oneLine(issue.surface)}`,
  ].filter((part) => part !== '');
  const matched = [
    issue.matched === '' && details.length === 0 ? '' : `Matched: ${oneLine(issue.matched) || '-'}`,
    details.length === 0 ? '' : `(${details.join(', ')})`,
  ]
    .filter((part) => part !== '')
    .join(' ');
  const head = fitParagraphs(
    [
      oneLine(issue.explanation),
      matched,
      oneLine(issue.remediation) === '' ? '' : `Scanner advice: ${oneLine(issue.remediation)}`,
    ].filter((part) => part !== ''),
    FINDING_DESCRIPTION_MAX_WORDS,
  );
  const room = FINDING_DESCRIPTION_MAX_WORDS - wordCount(head.join(' ')) - CODE_BLOCK_WORDS;
  const snippet = cutWords(issue.snippet.replaceAll(/\s+$/g, ''), Math.max(room, 0));
  const fence = fenceFor(snippet);
  return [
    ...head,
    ...(room < 1 || snippet === '' ? [] : [`Code:\n${fence}\n${snippet}\n${fence}`]),
  ].join('\n\n');
};

const fromIssue = (skill: string, issue: ScanIssue): Draft => ({
  keyParts: [skill, issue.id, issue.file, String(issue.line ?? 0)],
  title: `${issue.id}: ${issue.pattern.slice(0, 120)}`,
  type: 'skill-scan',
  severity: SEVERITY_MAP[issue.severity],
  rule: issue.id,
  skill,
  resource: place(skill, issue.file, issue.line),
  description: bodyOf(issue),
  remediation: shortFix(issue.remediation),
});

const HYGIENE_TITLES: Readonly<Record<Hygiene['kind'], string>> = {
  'placeholder-reason': 'Baseline entry has no specific reason',
  'thin-reason': 'Baseline entry has a thin reason',
  'suppressed-severe': 'High or critical finding suppressed by the baseline',
};

const fromHygiene = (skill: string, item: Hygiene): Draft => ({
  keyParts: [skill, 'baseline', item.kind, item.ruleId, item.file],
  title: `${HYGIENE_TITLES[item.kind]}: ${item.ruleId}`,
  type: 'baseline-hygiene',
  severity: 'medium',
  rule: item.ruleId,
  skill,
  resource: place(skill, item.file, null),
  description: item.detail,
  remediation: 'Give a specific baseline reason, or fix the finding.',
});

const fromFailure = (outcome: SkillOutcome, failure: string): Draft => ({
  keyParts: [outcome.name, 'scan-failed'],
  title: `Scan of ${outcome.name} failed`,
  type: 'scan-failed',
  severity: 'high',
  rule: 'scan-failed',
  skill: outcome.name,
  resource: outcome.name,
  description: failure,
  remediation: 'Fix the cause and rescan; the skill was not checked.',
});

const draftsOf = (outcome: SkillOutcome): Draft[] => {
  if (outcome.failure !== undefined) return [fromFailure(outcome, outcome.failure)];
  return [
    ...(outcome.scan?.issues ?? []).map((issue) => fromIssue(outcome.name, issue)),
    ...(outcome.review?.hygiene ?? []).map((item) => fromHygiene(outcome.name, item)),
  ];
};

export const warningsOf = (outcomes: readonly SkillOutcome[], osvDb?: string): string[] => [
  `OSV lookups: ${osvMode(osvDb)}.`,
  ...outcomes.flatMap((outcome) => [
    ...(outcome.scan !== undefined && !outcome.scan.complete
      ? [
          `${outcome.name}: coverage ${outcome.scan.coveragePercent}% is partial, so the verdict is not a pass.`,
        ]
      : []),
    ...outcome.links.map((link) => `${outcome.name}: symbolic link ${link} was not followed.`),
    ...(outcome.review?.stale ?? []).map(
      (entry) =>
        `${outcome.name}: baseline entry ${entry.ruleId} in ${entry.file} matches no finding (stale).`,
    ),
  ]),
];

const keyed = (drafts: readonly Draft[]): (Draft & { key: string })[] => {
  const seen = new Map<string, number>();
  return drafts.map((draft) => {
    const base = draft.keyParts.join(':');
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { ...draft, key: count === 1 ? base : `${base}:${count}` };
  });
};

export const buildFindings = (
  outcomes: readonly SkillOutcome[],
  context: RunContext,
): FindingsFile => {
  const records = keyed(outcomes.flatMap((outcome) => draftsOf(outcome)));
  const fixes = context.fixes ?? {};
  const known = new Set(records.map((draft) => draft.key));
  const unknown = Object.keys(fixes).filter((key) => !known.has(key));
  return buildStandardFile({
    kind: 'findings',
    generator: GENERATOR,
    generatedAt: context.now.toISOString(),
    scope: {
      run: context.runId,
      scanner: `skillspector ${SKILLSPECTOR_VERSION} (static, --no-llm)`,
      osv: osvMode(context.osvDb),
      skills: outcomes.map((outcome) => ({
        name: outcome.name,
        verdict: verdictOf(outcome),
        score: outcome.scan?.score ?? null,
        coverage_percent: outcome.scan?.coveragePercent ?? null,
        complete: outcome.scan?.complete ?? false,
        active: countBySeverity(outcome.scan?.issues ?? []),
        suppressed: countBySeverity(outcome.scan?.suppressed ?? []),
      })),
    },
    required: ['key', 'title', 'type', 'severity', 'status', 'resource', 'description'],
    warnings: [
      ...warningsOf(outcomes, context.osvDb),
      ...unknown.map((key) => `fixes: no finding has the key ${key}; the fix was ignored.`),
    ],
    records: records.map((draft) => ({
      key: draft.key,
      title: draft.title,
      type: draft.type,
      severity: draft.severity,
      status: 'open',
      resource: draft.resource,
      description: draft.description,
      rule: draft.rule,
      skill: draft.skill,
      remediation: fixes[draft.key] ?? draft.remediation,
    })),
    fieldMeta: {
      rule: {
        meaning: 'Scanner rule id or hygiene check that raised the finding',
        sensitive: false,
      },
      skill: { meaning: 'Name of the scanned skill', sensitive: false },
      remediation: {
        meaning: `How to fix the finding in this skill, up to ${FIX_MAX_WORDS} words`,
        sensitive: false,
      },
    },
  });
};
