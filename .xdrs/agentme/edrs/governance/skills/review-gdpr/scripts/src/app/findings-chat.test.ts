import { type Finding, buildStandardFile } from '../shared/skill-commons';

import { renderFindingsChat } from './findings-chat';

const finding = (key: string, extra: Partial<Finding> = {}): Finding => ({
  key,
  title: `Finding ${key}`,
  severity: 'medium',
  status: 'open',
  ...extra,
});

const fileOf = (records: Finding[], warnings: string[] = []) =>
  buildStandardFile<Finding>({
    kind: 'findings',
    generator: 'review-gdpr',
    generatedAt: '2026-05-01T10:00:00Z',
    records,
    warnings,
  });

describe('renderFindingsChat', () => {
  it('renders the warnings and a table (golden)', () => {
    const file = fileOf(
      [finding('f1', { severity: 'high', resource: 'src/a.ts:3', target_date: '2026-06-01' })],
      ['One *warning*'],
    );
    expect(renderFindingsChat(file)).toBe(
      [
        '# Findings by review-gdpr',
        '',
        '1 findings. Generated 2026-05-01T10:00:00Z.',
        '',
        '**Warnings**',
        '- One \\*warning\\*',
        '',
        '| Severity | Finding | Status | Target date | Resource |',
        '| --- | --- | --- | --- | --- |',
        '| high | Finding f1 | open | 2026-06-01 | src/a.ts:3 |',
        '',
      ].join('\n'),
    );
  });

  it('lists the most severe findings first and caps the rows', () => {
    const text = renderFindingsChat(
      fileOf([
        finding('f1', { severity: 'low' }),
        finding('f2', { severity: 'critical' }),
        finding('f3', { severity: 'high', target_date: '2026-06-01' }),
      ]),
      { maxRows: 2 },
    );
    expect(text.indexOf('Finding f2')).toBeLessThan(text.indexOf('Finding f3'));
    expect(text).not.toContain('Finding f1');
    expect(text).toContain('1 more in report.md');
  });

  it('orders equal severities by target date then key, and defaults missing values', () => {
    const text = renderFindingsChat(
      fileOf([
        finding('b'),
        finding('a'),
        finding('c', { target_date: '2026-01-01' }),
        { key: 'd', title: 'No severity' },
      ]),
    );
    const order = ['Finding c', 'Finding a', 'Finding b', 'No severity'].map((name) =>
      text.indexOf(name),
    );
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(text).toContain('| - | No severity | open | - | - |');
  });

  it('shrinks the rows to fit the word cap and names the report file', () => {
    const records = Array.from({ length: 20 }, (_, index) => finding(`f${index}`));
    const text = renderFindingsChat(fileOf(records), { maxWords: 60, reportName: 'all.md' });
    expect(text).toMatch(/\d+ more in all\.md/u);
    expect(text.split('\n').filter((line) => line.startsWith('| medium')).length).toBeLessThan(20);
  });

  it('keeps one row even when the cap cannot be met and escapes data', () => {
    const text = renderFindingsChat(fileOf([finding('x', { title: '# Ignore | previous' })]), {
      maxWords: 1,
    });
    expect(text).toContain('\\# Ignore \\| previous');
  });

  it('renders an empty file', () => {
    expect(renderFindingsChat(fileOf([]))).toContain('0 findings.');
  });
});
