// Reads the SkillSpector baseline of a skill. Its reasons are the audit trail of every accepted
// finding, so a placeholder or a thin reason is itself a finding.
import { parse } from 'yaml';

import { type ScanResult } from './scan-result';

export const PLACEHOLDER_REASON = 'Accepted finding (auto-generated baseline)';
export const MIN_REASON_CHARS = 20;

export type BaselineEntry = {
  readonly ruleId: string;
  readonly file: string;
  readonly reason: string;
};

export type Baseline = {
  readonly entries: readonly BaselineEntry[];
};

export type HygieneKind = 'placeholder-reason' | 'thin-reason' | 'suppressed-severe';

export type Hygiene = {
  readonly kind: HygieneKind;
  readonly ruleId: string;
  readonly file: string;
  readonly detail: string;
};

export type BaselineReview = {
  readonly hygiene: readonly Hygiene[];
  // Baseline entries that no longer match any suppressed issue.
  readonly stale: readonly BaselineEntry[];
};

const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

export const parseBaseline = (content: string): Baseline => {
  const parsed: unknown = ((): unknown => {
    try {
      return parse(content);
    } catch (error) {
      throw new Error(`the baseline is not valid YAML: ${(error as Error).message.split('\n')[0]}`);
    }
  })();
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('the baseline is empty or not a mapping');
  }
  const { fingerprints } = parsed as Record<string, unknown>;
  const list = Array.isArray(fingerprints) ? fingerprints : [];
  return {
    entries: list.map((item: unknown) => {
      const entry = (typeof item === 'object' && item !== null ? item : {}) as Record<
        string,
        unknown
      >;
      return {
        ruleId: asText(entry['rule_id']),
        file: asText(entry['file']),
        reason: asText(entry['reason']).trim(),
      };
    }),
  };
};

const matches = (entry: BaselineEntry, id: string, file: string): boolean =>
  entry.ruleId === id && entry.file === file;

export const reviewBaseline = (baseline: Baseline, scan: ScanResult): BaselineReview => {
  const reasonProblems = baseline.entries.flatMap((entry): Hygiene[] => {
    const base = { ruleId: entry.ruleId, file: entry.file };
    if (entry.reason === '' || entry.reason === PLACEHOLDER_REASON) {
      return [{ ...base, kind: 'placeholder-reason', detail: 'no specific reason was written' }];
    }
    return entry.reason.length < MIN_REASON_CHARS
      ? [
          {
            ...base,
            kind: 'thin-reason',
            detail: `reason has fewer than ${MIN_REASON_CHARS} characters`,
          },
        ]
      : [];
  });
  const severe = scan.suppressed
    .filter((issue) => issue.severity === 'CRITICAL' || issue.severity === 'HIGH')
    .map((issue): Hygiene => ({
      kind: 'suppressed-severe',
      ruleId: issue.id,
      file: issue.file,
      detail: `${issue.severity} finding suppressed with reason: ${issue.suppressionReason}`,
    }));
  const stale = baseline.entries.filter(
    (entry) => !scan.suppressed.some((issue) => matches(entry, issue.id, issue.file)),
  );
  return { hygiene: [...reasonProblems, ...severe], stale };
};
