import { wordCount } from '../shared/skill-commons';
import type { Action } from '../shared/skill-commons';
import type { CandidateFinding } from '../shared/types';

import { action, actionsFile } from './standard-fixtures_mock';
import { renderActionsChat, renderActionsReport } from './standard-render';
import type { PlanContext } from './standard-render';

const candidate = (key: string, extra: Partial<CandidateFinding> = {}): CandidateFinding => ({
  producer: 'producer-a',
  key,
  title: `Finding ${key}`,
  source_file: '/f.json',
  severity: 'medium',
  status: 'open',
  urgency: 'later',
  cluster: 'c1',
  ...extra,
});

const findings = new Map(
  [
    candidate('f1', {
      urgency: 'now',
      number: 'INC1',
      url: 'https://x.invalid/1',
      type: 'incident',
    }),
    candidate('f2', { urgency: 'then', number: 'INC2', url: 'https://x.invalid/2' }),
    candidate('f3', { urgency: 'later', number: 'INC3' }),
    candidate('f5'),
    candidate('f6', {
      urgency: 'then',
      type: 'secret',
      description: 'private text',
      resource: 'r',
    }),
  ].map((item) => [`${item.producer}:${item.key}`, item]),
);

const records: Action[] = [
  action('a1', ['f1', 'f2', 'f3'], {
    title: 'Rotate keys',
    support_group: 'Platform',
    urgency: 'now',
    details: 'Rotate and redeploy',
    effort_days: 2,
    effort_confidence: 'high',
    complexity: 'high',
    complexity_confidence: 'high',
    target: {
      date: '2026-05-01',
      days: 7,
      source: 'policy',
      policy_link: 'https://p.invalid/policy',
    },
  }),
  action('a2', ['f5'], {
    title: 'docs',
    support_group: 'Platform',
    doubts: ['not detailed'],
    details: 'Listed only',
    effort_days: 1,
    effort_confidence: 'low',
    complexity: 'medium',
    complexity_confidence: 'low',
  }),
  action('a3', ['f6'], { title: 'Fix | pipe', support_group: 'Data', urgency: 'then' }),
];

const context = (extra: Partial<PlanContext> = {}): PlanContext => ({
  file: actionsFile(records),
  findings,
  dir: '/w/.tmp/run',
  root: '/w',
  summary: 'Keys are old',
  ...extra,
});

describe('renderActionsChat', () => {
  const report = renderActionsReport(context());
  const chat = renderActionsChat(context());

  it('starts and ends with the links, then the header, executive summary and summary table', () => {
    const lines = chat.trimEnd().split('\n');
    const files =
      'Full results: [chat.md](.tmp/run/chat.md) · [actions.md](.tmp/run/actions.md) · [actions.json](.tmp/run/actions.json)';
    expect(lines[0]).toBe(files);
    expect(lines.at(-1)).toBe(files);
    expect(chat).toContain('# Plan of actions');
    expect(chat).toContain('No previous plan to compare with.');
    expect(chat).toContain('## Executive summary\n\nKeys are old');
    expect(chat).toContain('| Group | Actions | now | then | later | 🔴 | 🟡 | 🔵 |');
    expect(chat).toContain('| Platform | 2 | 1 | 0 | 1 | 1 | 1 | 2 |');
  });

  it('renders one table per group with the findings as numbered links to the record', () => {
    expect(chat).toContain('## Platform\n\n2 actions · 🔴 1 · 🟡 1 · 🔵 2');
    expect(chat).toContain(
      '| # | Status | Action | Details | Est. | Complexity | Target date | Findings |',
    );
    expect(chat).toMatch(
      /\| 1 \| 🔴 \| \*\*\[Rotate keys\]\(\.tmp\/run\/actions\.md:\d+\)\*\* \|/u,
    );
    expect(chat).toContain('[🔴1](https://x.invalid/1)[🟡2](https://x.invalid/2)🔵3');
    expect(chat).toContain('| 2d | high | 2026-05-01 (7d) [policy](https://p.invalid/policy) |');
  });

  it('marks the group of a proposed team in the heading (confirmed example, acceptance)', () => {
    const proposed = action('a9', [], {
      title: 'Rotate the key policy',
      support_group: 'Platform KMS Team',
      team_status: 'proposed',
    });
    const text = renderActionsChat(context({ file: actionsFile([...records, proposed]) }));
    expect(text).toContain('## Platform KMS Team (proposed team)');
    expect(text).toContain('## Platform\n\n');
  });

  it('links every listed action to the line of its heading in actions.md, also one that needs refining (rule 08 of policy 020)', () => {
    const rows = [
      ...chat.matchAll(
        /^\| (\d+) \| \S+ \| \*\*(?:\[NEEDS REFINING\] )?\[[^\]]+\]\(\.tmp\/run\/actions\.md:(\d+)\)/gmu,
      ),
    ];
    expect(rows.map((row) => row[1])).toEqual(['1', '2', '3']);
    const reportLines = report.split('\n');
    for (const [, number, line] of rows) {
      expect(reportLines[Number(line) - 1]).toMatch(
        new RegExp(`^### <a id="action-${number}"></a>\\S+ ${number} - `, 'u'),
      );
    }
  });

  it('shows an action that needs refining with a link and a mark', () => {
    expect(chat).toMatch(
      /\| 2 \| 🔵 \| \*\*\[NEEDS REFINING\] \[docs\]\(\.tmp\/run\/actions\.md:\d+\)\*\* \| Listed only \|/u,
    );
    expect(chat).toMatch(/\| Listed only \| 1d\? \| medium\? \| n\/a/);
  });

  it('puts the NOT REFINED YET notice first under the heading of a listed-only action', () => {
    const lines = report.split('\n');
    const heading = lines.findIndex((line) => line.startsWith('### ') && line.includes('docs'));
    expect(lines[heading + 2]).toMatch(/^> \*\*NOT REFINED YET:\*\* misses information/u);
    expect(report.match(/NOT REFINED YET/gu)).toHaveLength(1);
  });

  it('escapes the Markdown of the data', () => {
    expect(chat).toContain('Fix \\| pipe');
  });

  describe('plans with dependencies across teams', () => {
    const fix = action('fix-kms', [], {
      title: 'Change the key policy',
      support_group: 'Platform',
      kind: 'fix',
      details: 'Change it',
    });
    const watch = action('watch-kms', ['f1'], {
      title: 'Check the key policy',
      support_group: 'Data',
      kind: 'monitor',
      depends_on: ['fix-kms'],
      depends_reason: 'The change is theirs',
      details: 'Confirm it',
      team_request: [{ team: 'Platform', found: false, sources: [] }],
    });
    const linked = context({ file: actionsFile([fix, watch]), findings });
    const linkedReport = renderActionsReport(linked);
    const linkedChat = renderActionsChat(linked);

    it('shows what each action waits for and the execution order in chat and actions.md', () => {
      expect(linkedChat).toContain('Confirm it<br>_Waits for #1_');
      expect(linkedReport).toContain('Confirm it<br>_Waits for #1_');
      expect(linkedChat).toContain('**Execution order:** 1) #1 · 2) #2.');
      expect(linkedReport).toContain('**Execution order:** 1) #1 · 2) #2.');
      expect(chat).not.toContain('Execution order');
    });

    it('marks the fix of another team as requested by the monitor, and lists the findings once', () => {
      const start = linkedReport.indexOf('"></a>🔵 1 - ');
      const section = linkedReport.slice(start, linkedReport.indexOf('\n### ', start));
      expect(section).toContain('- **Requested by:** [Check the key policy]');
      expect(section).toContain('Closed together with [Check the key policy]');
      expect(section).not.toContain('| Finding | Type |');
      expect(linkedReport.split('| Finding | Type |')).toHaveLength(2);
    });

    it('puts the steps and the request before the context map', () => {
      const text = renderActionsReport(
        context({
          file: actionsFile([
            fix,
            {
              ...watch,
              description: '1. Ask',
              context_map: {
                component: 'c',
                architecture: 'a',
                references: [],
                processes: 'not_available',
                teams: [],
                work_split: [],
                verified_against: [],
              },
            },
          ]),
        }),
      );
      const order = ['1. Ask', '#### Request to team', '#### Context map'].map((title) =>
        text.indexOf(title),
      );
      expect(order.every((index) => index > 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });
  });

  it('does not show a findings screen: no per-finding table', () => {
    expect(chat).not.toContain('# Findings');
  });

  it('degrades to the finding keys without the findings', () => {
    const plain = renderActionsChat(context({ findings: undefined }));
    expect(plain).toContain('| f1, f2, f3 |');
  });

  it('lists only the first actions and counts the rest per colour and group', () => {
    const text = renderActionsChat(context({ maxActions: 1 }));
    expect(text).toContain('## Not shown (chat.md lists the first 1 actions)');
    expect(text).toContain('2 more actions · 🟡 1 · 🔵 1');
    expect(text).toContain('- Data: 1 action · 🟡 1');
    expect(text).toContain('All of them are in `actions.md` and `actions.json`.');
    expect(text).not.toContain('Fix \\| pipe');
  });

  it('drops rows until the word cap is respected', () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      action(`m${i}`, [], { title: 'word '.repeat(20).trim(), support_group: 'G' }),
    );
    const ctx = context({
      file: actionsFile(many),
      findings: undefined,
      maxActions: 40,
      maxWords: 400,
    });
    const text = renderActionsChat(ctx);
    expect(wordCount(text)).toBeLessThanOrEqual(400);
    expect(text).toMatch(/## Not shown/);
  });
});

describe('delta view', () => {
  const compared: Action[] = [
    { ...records[0], change: 'changed', changelog: ['2026-05-02 (r2): title changed'] },
    { ...records[1], change: undefined },
    { ...records[2], change: 'unchanged' },
  ];
  const ctx = context({
    file: actionsFile(compared),
    view: 'delta',
    comparedWith: 'run-1',
    resolved: [action('old', ['f9'], { title: 'Old one', support_group: 'Data' })],
  });
  const report = renderActionsReport(ctx);
  const chat = renderActionsChat(ctx);

  it('lists only the new and changed actions, keeping their position', () => {
    expect(chat).toContain('Compared with: run-1. Only new and changed actions are shown.');
    expect(chat).toContain('| 1 | 🔴 | **[UPDATED] [Rotate keys]');
    expect(chat).toContain('<br>_Changed (renamed)_');
    expect(chat).not.toContain('| 3 |');
  });

  it('adds the unchanged titles and the no longer pending actions per group', () => {
    expect(chat).toContain('Unchanged: Fix \\| pipe');
    expect(chat).toContain(
      'No longer pending (closed, deferred or reassigned; not necessarily fixed): Old one',
    );
    expect(report).toContain('- Old one (1 finding)');
  });
});

describe('renderActionsReport', () => {
  const full = action('a1', ['f1', 'f6'], {
    title: 'Full',
    support_group: 'Platform',
    urgency: 'now',
    executive_summary: 'Summary',
    description: '1. First\n2) Second `x|y`\n```sh\nls\n```',
    root_cause: 'Cause',
    affected_elements: [
      { element: 'svc', where: 'repo', findings: ['INC1', 'zzz'], change: 'edit', source: 'code' },
    ],
    how_to_guides: [{ label: 'Guide', url: 'docs/guide.md', use: 'step 2' }],
    how_to_test: 'Run it',
    grounding: { level: 'partial', reasoning: 'Found a policy' },
    resources: ['https://example.invalid/r', 'plain note'],
    effort_days: 3,
    effort_confidence: 'high',
    effort_assumptions: 'No blockers',
    complexity: 'high',
    complexity_confidence: 'high',
    complexity_reasoning: 'Touches the payments path',
    target: { date: '2026-06-01', days: 3 },
    depends_on: ['a2'],
    depends_reason: 'Needs access',
    unblocks: ['a2'],
    raised_from: 'a2',
    related: ['a2'],
    doubts: ['Who owns it?'],
    not_available: ['Logs'],
    changelog: ['d4 (r4): e', 'd3 (r3): d', 'd2 (r2): c', 'd1 (r1): b'],
  });
  const other = action('a2', [], { title: 'Other', support_group: 'Platform' });
  const text = renderActionsReport(
    context({
      file: actionsFile([full, other]),
      root: '/repo',
      dir: '/repo/.tmp/run',
      sensitiveTypes: ['secret'],
    }),
  );

  it('renders the header, the group table with anchors and the heading of every action', () => {
    expect(text).toContain('[Full](#action-1)');
    expect(text).toContain('### <a id="action-1"></a>🔴 1 - Full');
    expect(text).toContain('### <a id="action-2"></a>🔵 2 - Other');
  });

  it('renders the bullets, summary and steps with nested code', () => {
    for (const part of [
      '- **Estimate:** 3d — No blockers',
      '- **Complexity:** high — Touches the payments path',
      '- **Depends on:** [Other](#action-2): Needs access · **Unblocks:** [Other](#action-2) · **Status raised** because [Other](#action-2) depends on this action · **Related actions:** [Other](#action-2)',
      '1. First\n2) Second `x\\|y`\n   ```sh\n   ls\n   ```',
    ]) {
      expect(text).toContain(part);
    }
    expect(text).toContain(
      '### <a id="action-1"></a>🔴 1 - Full\n\n**Executive summary:** Summary',
    );
  });

  it('renders the elements with linked findings, the guides relative to the file and the analysis', () => {
    expect(text).toContain('| svc | repo | INC1, zzz | edit |');
    expect(text).not.toContain('| Proposed change | Source |');
    expect(text).toContain('- [Guide](../../docs/guide.md): step 2');
    expect(text).toContain(
      '**Grounding:** Partially grounded (some steps or values are inferred or unknown). Found a policy',
    );
    expect(text).not.toContain('**Resources**');
    expect(text).toContain('#### Doubts, not available and blockers\n\n- Doubt: Who owns it?');
    expect(text).toContain('- Not available: Logs');
  });

  it('orders the action as summary, description, elements, test, doubts and the rest', () => {
    const start = text.indexOf('<a id="action-1"></a>🔴 1 - Full');
    const section = text.slice(start, text.indexOf('\n### ', start + 1));
    const order = [
      '**Executive summary:**',
      '**Description**',
      '**Affected Elements**',
      '**How to Test**',
      '#### Doubts, not available and blockers',
      '#### Related Findings',
      '#### Analysis',
    ].map((part) => section.indexOf(part));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('has no top-level blockers, no hints section and no ASCII graph', () => {
    expect(text).not.toContain('## Blockers');
    expect(text).not.toContain('Prepared data and tips');
    expect(text).not.toContain('```text');
  });

  it('lists the related findings and hides the text of a sensitive type', () => {
    expect(text).toContain(
      '| Finding | Type | System | Severity | State | Target | Resource | Description |',
    );
    expect(text).toContain('| [INC1](https://x.invalid/1) | incident |');
    expect(text).toMatch(
      /\| f6 \(link unavailable\) \| secret \| producer-a \| medium \| open \| - \| - \| - \|/,
    );
    expect(text).not.toContain('private text');
  });

  it('keeps the last 3 entries of the changelog', () => {
    expect(text).toContain('- d4 (r4): e\n- d3 (r3): d\n- d2 (r2): c');
    expect(text).not.toContain('d1 (r1)');
  });

  it('leaves out what the table row already shows', () => {
    expect(text).not.toContain('**Target date:**');
    expect(text).not.toContain('**Findings closed:**');
  });

  it('does not end with a table of template limits', () => {
    expect(text).not.toContain('## Template limits');
  });

  it('renders an owner action without findings', () => {
    expect(text).toContain('_No findings in this report._');
  });
});
