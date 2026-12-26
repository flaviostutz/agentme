import type { CandidateFinding } from '../shared/types';

import { dependencyErrors, placeholderFor, placeholderParts, teamErrors } from './plan';
import { linkActions, orderPlan, relatedFindings } from './plan-links';
import { action } from './standard-fixtures_mock';

const candidate = (key: string, extra: Partial<CandidateFinding> = {}): CandidateFinding => ({
  producer: 'producer-a',
  key,
  title: `Finding ${key}`,
  source_file: 'f.json',
  severity: 'medium',
  status: 'open',
  urgency: 'later',
  cluster: 'c',
  ...extra,
});

const pendingOf = (items: CandidateFinding[]): Map<string, CandidateFinding> =>
  new Map(items.map((item) => [`${item.producer}:${item.key}`, item]));

describe('linkActions', () => {
  it('raises an action to the urgency of its dependents and records what it unblocks', () => {
    const linked = linkActions(
      [
        action('base', ['f1'], { support_group: 'Platform' }),
        action('top', ['f2'], { urgency: 'now', depends_on: ['base'], support_group: 'Web' }),
      ],
      'none',
    );
    expect(linked[0]).toMatchObject({ urgency: 'now', raised_from: 'top', unblocks: ['top'] });
    expect(linked[1].unblocks).toBeUndefined();
  });

  it('gives an owner action without findings the urgency and date of its dependents', () => {
    const linked = linkActions(
      [
        action('owner', [], { support_group: 'Platform' }),
        action('top', ['f2'], {
          urgency: 'then',
          depends_on: ['owner'],
          target: { date: '2026-05-10' },
        }),
      ],
      'none',
    );
    expect(linked[0]).toMatchObject({ urgency: 'then', target: { date: '2026-05-10' } });
  });
});

describe('orderPlan', () => {
  it('orders a group by most red, then yellow, then blue, keeping dependencies first', () => {
    const pending = pendingOf([
      candidate('r', { urgency: 'now' }),
      candidate('y', { urgency: 'then' }),
      candidate('b', { urgency: 'later' }),
    ]);
    const ordered = orderPlan(
      [
        action('blue', ['b']),
        action('yellow', ['y']),
        action('red', ['r'], { depends_on: ['blue'] }),
      ],
      pending,
      ['none'],
      'none',
    );
    expect(ordered.map((item) => item.key)).toEqual(['yellow', 'blue', 'red']);
  });

  it('follows the order of the groups', () => {
    const ordered = orderPlan(
      [action('a', [], { support_group: 'B' }), action('b', [], { support_group: 'A' })],
      pendingOf([]),
      ['A', 'B'],
      'none',
    );
    expect(ordered.map((item) => item.key)).toEqual(['b', 'a']);
  });
});

describe('relatedFindings', () => {
  it('adds the findings of the monitor actions that depend on the action, most urgent first', () => {
    const pending = pendingOf([
      candidate('own', { urgency: 'later' }),
      candidate('mon', { urgency: 'now' }),
    ]);
    const all = [
      action('fix', ['own']),
      action('watch', ['mon'], { kind: 'monitor', depends_on: ['fix'] }),
    ];
    expect(relatedFindings(all[0], all, pending).map((item) => item.key)).toEqual(['mon', 'own']);
  });
});

describe('dependencyErrors', () => {
  it('requires an action without findings to be needed by another action', () => {
    expect(dependencyErrors([action('owner', [])]).join(' ')).toContain('owner');
    expect(
      dependencyErrors([action('owner', []), action('top', ['f1'], { depends_on: ['owner'] })]),
    ).toEqual([]);
  });
});

describe('teamErrors', () => {
  const pending = pendingOf([candidate('f1', { support_group: 'Web' })]);
  const research = action('find-owner', ['f1'], { kind: 'research', support_group: 'Web' });
  const owner = action('owner', [], {
    support_group: 'Platform KMS Team',
    team_status: 'proposed',
    depends_on: ['find-owner'],
  });
  const check = action('check', ['f1'], {
    kind: 'monitor',
    depends_on: ['owner'],
    support_group: 'Web',
  });

  it('accepts a proposed owner team with a research and a monitor (happy flow)', () => {
    expect(teamErrors([research, owner, check], pending)).toEqual([]);
  });

  it('rejects a proposed action that does not depend on a research action (policy / contract compliance)', () => {
    const bare = { ...owner, depends_on: [] };
    expect(teamErrors([research, bare, check], pending).join(' ')).toContain(
      'must depend on a research action',
    );
  });

  it('rejects a proposed action that no monitor depends on (policy / contract compliance)', () => {
    const other = action('other', ['f1'], {
      depends_on: ['owner'],
      support_group: 'Web',
    });
    expect(teamErrors([research, owner, other], pending).join(' ')).toContain(
      'no monitor action depends on it',
    );
  });

  it('rejects a team that is both known and proposed (edge case)', () => {
    const known = action('known', [], { support_group: 'Platform KMS Team' });
    expect(teamErrors([research, owner, check, known], pending).join(' ')).toContain(
      'both known and proposed',
    );
  });

  it('rejects a proposed team that is the support group of findings (edge case)', () => {
    const clash = action('clash', [], {
      support_group: 'Web',
      team_status: 'proposed',
    });
    expect(teamErrors([clash, check], pending).join(' ')).toContain('so it is known');
  });
});

describe('placeholders', () => {
  const day = (n: number): string => `2026-05-${String(n).padStart(2, '0')}`;

  it('splits by urgency and by target date windows, with undated findings in the last part', () => {
    const parts = placeholderParts(
      [
        candidate('a', { urgency: 'now', target_date: day(1) }),
        candidate('b', { urgency: 'now', target_date: day(2) }),
        candidate('c', { urgency: 'now', target_date: '2026-09-01' }),
        candidate('d', { urgency: 'now' }),
        candidate('e', { urgency: 'later' }),
      ],
      30,
    );
    expect(parts.map((part) => part.map((item) => item.key))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e'],
    ]);
  });

  it('titles a placeholder after the first description and hides it for sensitive types', () => {
    const members = [candidate('a', { description: 'Access review is overdue', type: 'AT' })];
    expect(placeholderFor('sec', 'Security', members).title).toBe('Access review is overdue');
    const sensitive = placeholderFor('sec', 'Security', members, ['AT'], 2);
    expect(sensitive.title).toBe('AT a');
    expect(sensitive.key).toBe('placeholder-sec-p2');
    expect(sensitive.executive_summary).not.toContain('overdue');
  });

  it.each([
    ['medium', 1, 'medium'],
    ['critical', 1, 'high'],
    ['info', 1, 'low'],
    ['low', 6, 'medium'],
    ['medium', 6, 'high'],
  ])(
    'drafts the complexity of a placeholder: %s severity, %i findings, %s',
    (severity, count, rating) => {
      const members = Array.from({ length: count }, (_, index) =>
        candidate(`k${index}`, { severity: severity as CandidateFinding['severity'] }),
      );
      const placeholder = placeholderFor('c', 'Label', members);
      expect(placeholder.complexity).toBe(rating);
      expect(placeholder.complexity_confidence).toBe('low');
    },
  );
});
