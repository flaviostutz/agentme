import { finding, findingsFile } from './standard-fixtures_mock';
import { defaultUrgencyRules } from './config';
import {
  applyAssumptions,
  highestSeverity,
  isPending,
  missingValues,
  mostUrgent,
  producerConflicts,
  urgencyOf,
} from './standard-rules';

const RULES = defaultUrgencyRules();

describe('urgencyOf', () => {
  it.each([
    ['critical', 28, 'now'],
    ['critical', 29, 'then'],
    ['critical', 42, 'then'],
    ['critical', 43, 'later'],
    ['high', 28, 'now'],
    ['high', 42, 'then'],
    ['high', 43, 'later'],
    ['medium', -3, 'now'],
    ['medium', 21, 'now'],
    ['medium', 22, 'then'],
    ['medium', 35, 'then'],
    ['medium', 36, 'later'],
    ['low', 7, 'now'],
    ['low', 8, 'then'],
    ['low', 21, 'then'],
    ['low', 22, 'later'],
    ['info', 7, 'now'],
    ['info', 21, 'then'],
    ['info', 22, 'later'],
    [undefined, 21, 'now'],
    [undefined, 22, 'then'],
  ])(
    'maps %s due in %s days to %s by the default rules (acceptance)',
    (severity, days, expected) => {
      const date = new Date(Date.parse('2026-05-01') + days * 86_400_000).toISOString();
      expect(urgencyOf(severity, date, '2026-05-01', RULES)).toBe(expected);
    },
  );

  it.each([
    ['medium', undefined, 'later'],
    ['medium', 'not-a-date', 'later'],
    ['high', undefined, 'now'],
    ['info', undefined, 'later'],
  ])('maps %s with target %s to %s', (severity, date, expected) => {
    expect(urgencyOf(severity, date, '2026-05-01', RULES)).toBe(expected);
  });

  it('honours configured rules per severity', () => {
    const rules = { ...RULES, low: { now_days: 3, then_days: 7, no_date: 'then' as const } };
    expect(urgencyOf('low', '2026-05-04', '2026-05-01', rules)).toBe('now');
    expect(urgencyOf('low', '2026-05-09', '2026-05-01', rules)).toBe('later');
    expect(urgencyOf('low', undefined, '2026-05-01', rules)).toBe('then');
  });
});

describe('severity', () => {
  it('takes the highest severity and treats unknown or missing values as medium', () => {
    expect(highestSeverity(['low', 'high', 'info'])).toBe('high');
    expect(highestSeverity(['info', 'low'])).toBe('low');
    expect(highestSeverity([undefined, 'info'])).toBe('medium');
    expect(highestSeverity(['bogus'])).toBe('medium');
    expect(highestSeverity([])).toBe('info');
  });
});

describe('mostUrgent and isPending', () => {
  it('takes the most urgent of several findings', () => {
    expect(mostUrgent(['later', 'now', 'then'])).toBe('now');
    expect(mostUrgent([])).toBe('later');
  });

  it('treats a missing status as open and a resolved one as not pending', () => {
    expect(isPending({ key: 'a', title: 'A' })).toBe(true);
    expect(isPending(finding('a', { status: 'in_progress' }))).toBe(true);
    expect(isPending(finding('a', { status: 'resolved' }))).toBe(false);
    expect(isPending(finding('a', { status: 'closed' }))).toBe(false);
  });
});

describe('assumptions', () => {
  it('lists the missing values and marks the assumed ones with a warning (acceptance)', () => {
    const file = findingsFile([
      { key: 'f1', title: 'F1' },
      finding('f2', { target_date: '2026-06-01' }),
    ]);
    expect(missingValues(file)).toEqual([
      { key: 'f1', attributes: ['severity', 'status', 'target_date'] },
    ]);
    const filled = applyAssumptions(file);
    expect(filled.records[0]).toMatchObject({
      severity: 'medium',
      status: 'open',
      assumed: ['severity', 'status', 'target_date'],
    });
    expect(filled.records[0].target_date).toBeUndefined();
    expect(filled.warnings).toHaveLength(1);
    expect(filled.field_meta.assumed).toBeDefined();
    expect(missingValues(filled)).toEqual([]);
  });

  it('uses the answers of the user and leaves a complete file untouched', () => {
    const file = findingsFile([{ key: 'f1', title: 'F1' }]);
    const filled = applyAssumptions(file, { severity: 'high', target_date: '2026-07-01' });
    expect(filled.records[0]).toMatchObject({ severity: 'high', target_date: '2026-07-01' });
    const complete = findingsFile([finding('f1', { target_date: '2026-06-01' })]);
    expect(applyAssumptions(complete, {})).toBe(complete);
  });
});

describe('producerConflicts', () => {
  it('reports two files of one producer', () => {
    const issues = producerConflicts([
      { path: 'a/findings.json', file: findingsFile() },
      { path: 'b/findings.json', file: findingsFile() },
      { path: 'c/findings.json', file: findingsFile(undefined, 'other') },
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('producer-a');
  });
});
