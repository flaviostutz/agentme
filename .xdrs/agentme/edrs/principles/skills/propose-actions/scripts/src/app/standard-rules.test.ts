import { action, finding, findingsFile } from './standard-fixtures_mock';
import {
  applyAssumptions,
  isPending,
  missingValues,
  mostUrgent,
  orderActions,
  producerConflicts,
  urgencyOfDate,
} from './standard-rules';

describe('urgencyOfDate', () => {
  it.each([
    ['2026-05-01', 'now'],
    ['2026-04-01', 'now'],
    ['2026-05-02', 'then'],
    ['2026-05-22', 'then'],
    ['2026-05-23', 'later'],
    [undefined, 'later'],
    ['not-a-date', 'later'],
  ])('maps %s to %s with a 21 day window (acceptance)', (date, expected) => {
    expect(urgencyOfDate(date, '2026-05-01')).toBe(expected);
  });

  it('honours a configured window', () => {
    expect(urgencyOfDate('2026-05-10', '2026-05-01', 7)).toBe('later');
    expect(urgencyOfDate('2026-05-08', '2026-05-01', 7)).toBe('then');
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

describe('orderActions', () => {
  it('orders by urgency, then findings, then date, keeping dependencies first', () => {
    const ordered = orderActions([
      action('later-1', ['f1']),
      action('now-1', ['f2'], { urgency: 'now', depends_on: ['later-1'] }),
      action('then-2', ['f3', 'f4'], { urgency: 'then' }),
      action('then-1', ['f5'], { urgency: 'then', target: { date: '2026-05-02' } }),
    ]);
    expect(ordered.map((item) => item.key)).toEqual(['then-2', 'then-1', 'later-1', 'now-1']);
  });
});
