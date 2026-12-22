// Sample findings and actions files for the tests of the standard (never imported by production code).
import type { Action, ActionsFile, Finding, FindingsFile } from '../shared/standard-types';

import { buildStandardFile } from './standard-build';

export const finding = (key: string, extra: Partial<Finding> = {}): Finding => ({
  key,
  title: `Finding ${key}`,
  severity: 'medium',
  status: 'open',
  ...extra,
});

export const action = (key: string, findings: string[], extra: Partial<Action> = {}): Action => ({
  key,
  title: `Action ${key}`,
  findings: findings.map((findingKey) => ({ producer: 'producer-a', key: findingKey })),
  urgency: 'later',
  ...extra,
});

export const findingsFile = (
  records: Finding[] = [finding('f1'), finding('f2')],
  generator = 'producer-a',
): FindingsFile =>
  buildStandardFile<Finding>({
    kind: 'findings',
    generator,
    generatedAt: '2026-05-01T10:00:00Z',
    records,
  });

export const actionsFile = (
  records: Action[] = [action('a1', ['f1']), action('a2', ['f2'])],
): ActionsFile =>
  buildStandardFile<Action>({
    kind: 'actions',
    generator: 'propose-actions',
    generatedAt: '2026-05-01T10:00:00Z',
    records,
  });
