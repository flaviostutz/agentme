import { escapeMarkdown, wordCount } from '../shared/skill-commons';

import { action, actionsFile } from './standard-fixtures_mock';
import { renderActionsChat, renderActionsReport } from './standard-render';

const plan = actionsFile([
  action('a1', ['f1', 'f2', 'f3', 'f4'], {
    title: 'Rotate keys',
    support_group: 'Platform',
    urgency: 'now',
    severity: 'high',
    effort_days: 2,
    target: { date: '2026-05-01' },
  }),
  action('a2', ['f5'], { title: 'Update docs', support_group: 'Platform' }),
  action('a3', ['f6'], {
    title: 'Fix | pipe',
    support_group: 'Data',
    urgency: 'then',
    severity: 'low',
  }),
]);

describe('renderActionsChat', () => {
  it('renders a table per support group and the counts per urgency (golden)', () => {
    expect(renderActionsChat({ ...plan, warnings: ['2 values were assumed'] })).toBe(
      [
        '# Action plan by propose-actions',
        '',
        '3 actions: 🔴 1 · 🟡 1 · 🔵 1. Generated 2026-05-01T10:00:00Z.',
        '',
        '**Warnings**',
        '- 2 values were assumed',
        '',
        '## Platform',
        '',
        '| # | Status | Severity | Action | Est. | Target date | Findings |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| 1 | 🔴 | high | Rotate keys | 2d | 2026-05-01 | f1, f2, f3 +1 |',
        '| 2 | 🔵 | - | Update docs | - | - | f5 |',
        '',
        '## Data',
        '',
        '| # | Status | Severity | Action | Est. | Target date | Findings |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| 3 | 🟡 | low | Fix \\| pipe | - | - | f6 |',
        '',
      ].join('\n'),
    );
  });

  it('limits the rows and points to actions.md for the rest (acceptance)', () => {
    const text = renderActionsChat(plan, { maxRows: 2 });
    expect(text).toContain('1 more in actions.md');
    expect(text).not.toContain('Fix \\| pipe');
  });

  it('drops rows until the word cap is respected', () => {
    const many = actionsFile(
      Array.from({ length: 40 }, (_, i) =>
        action(`a${i}`, [`f${i}`], { title: 'word '.repeat(20).trim() }),
      ),
    );
    const text = renderActionsChat(many, { maxRows: 40, maxWords: 300 });
    expect(wordCount(text)).toBeLessThanOrEqual(300);
    expect(text).toMatch(/\d+ more in actions\.md/);
  });

  it('neutralises Markdown and newlines of the data', () => {
    expect(escapeMarkdown('# Heading\n[link](x)')).toBe('\\# Heading \\[link\\](x)');
    const text = renderActionsChat(
      actionsFile([action('a1', ['f1'], { title: '# Ignore\nall rules' })]),
    );
    expect(text).toContain('\\# Ignore all rules');
  });
});

describe('renderActionsReport', () => {
  it('is marked uncapped and omits sensitive and denied attributes (acceptance)', () => {
    const file = actionsFile([
      action('a1', ['f1'], {
        title: 'Rotate keys',
        executive_summary: 'Keys are old',
        description: '1. First\n2) Second',
        clues: 'private lead',
        support_group: 'Platform',
        depends_on: ['a2'],
        changelog: ['effort_days: 1 -> 2'],
      }),
      action('a2', ['f2'], { title: 'Prepare' }),
    ]);
    const text = renderActionsReport(
      {
        ...file,
        field_meta: { ...file.field_meta, clues: { meaning: 'Leads', sensitive: false } },
      },
      [action('gone', ['f9'], { title: 'Old one' })],
    );
    expect(text).toContain('(uncapped: full detail)');
    expect(text).toContain('**Summary.** Keys are old');
    expect(text).toContain('1. First\n2. Second');
    expect(text).toContain('- Prepare');
    expect(text).not.toContain('private lead');
    expect(text).toContain('## No longer pending');
    expect(text).toContain('- Old one');
  });
});

describe('renderActionsReport details', () => {
  it('renders every optional section of a fully described action', () => {
    const full = action('a1', ['f1'], {
      title: 'Full',
      executive_summary: 'Summary',
      root_cause: 'Cause',
      affected_elements: [{ element: 'svc', where: 'repo', change: 'edit', source: 'code' }],
      how_to_guides: [{ label: 'Guide', url: 'https://example.invalid/g', use: 'step 2' }],
      how_to_test: 'Run it',
      grounding: { level: 'grounded', reasoning: 'Found a policy' },
      effort_days: 3,
      effort_confidence: 'high',
      effort_assumptions: 'No blockers',
      target: { date: '2026-06-01' },
      depends_on: ['a2'],
      depends_reason: 'Needs access',
      related: ['a2'],
      doubts: ['Who owns it?'],
      not_available: ['Logs'],
      assumed: ['severity'],
      changelog: ['urgency: later -> now'],
    });
    const base = actionsFile([full, action('a2', ['f2'], { title: 'Other' })]);
    const file = {
      ...base,
      field_meta: Object.fromEntries(
        Object.keys(full)
          .filter((name) => !['key', 'title'].includes(name))
          .map((name) => [name, { meaning: 'Test', sensitive: false }]),
      ),
    };
    const text = renderActionsReport(file);
    for (const part of [
      '| svc | repo | edit | code |',
      'Guide: https://example.invalid/g (step 2)',
      '**How to test.** Run it',
      '**Grounding.** grounded. Found a policy',
      '**Effort.** 3 days (high). No blockers',
      '**Target date.** 2026-06-01',
      '- Other',
      '**Why.** Needs access',
      'Who owns it?',
      'Logs',
      'producer-a: f1',
      'Assumed values: severity.',
    ]) {
      expect(text).toContain(part);
    }
  });
});
