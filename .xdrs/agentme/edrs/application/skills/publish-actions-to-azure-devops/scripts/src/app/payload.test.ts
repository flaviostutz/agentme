import { parseStandardFile } from '../shared/skill-commons';
import type { Action, ActionsFile } from '../shared/skill-commons';

import { buildPayload } from './payload';
import { fixture } from './world_mock';

const destination = {
  backlogUrl: 'https://dev.example.invalid/example-org/Platform',
  areaPath: 'P\\R',
};

type Edit = (
  file: Record<string, unknown> & {
    records: Record<string, unknown>[];
    field_meta: Record<string, unknown>;
  },
) => void;

const actionsFile = (edit?: Edit): ActionsFile => {
  const raw = JSON.parse(fixture('actions.json')) as Parameters<Edit>[0];
  edit?.(raw);
  return parseStandardFile(JSON.stringify(raw), 'actions.json', 'actions') as ActionsFile;
};

const build = (edit?: Edit, index = 0): ReturnType<typeof buildPayload> => {
  const file = actionsFile(edit);
  return buildPayload(file, file.records[index] as Action, destination, 'Task', '2026-05-01');
};

describe('buildPayload', () => {
  it('publishes only redacted attributes with a footer and tags', () => {
    const { payload } = build();
    expect(payload?.tags).toEqual(['A-1', 'propose-actions']);
    expect(payload?.areaPath).toBe('P\\R');
    expect(payload?.description).toContain('- Action key: A-1');
    expect(payload?.description).toContain('- Findings: example-producer:F-1');
    expect(payload?.description).toContain('- Plan date: 2026-05-01');
    for (const secret of ['private-hint', 'private-note', 'internal-inventory'])
      expect(payload?.description).not.toContain(secret);
  });

  it('shows the severity with the urgency and publishes the priority', () => {
    const file = actionsFile();
    const { payload } = buildPayload(
      file,
      file.records[0] as Action,
      destination,
      'Task',
      '2026-05-01',
      2,
    );
    expect(payload?.description).toContain('Severity: high. Urgency: then.');
    expect(payload?.description).not.toContain('- severity:');
    expect(payload?.priority).toBe(2);
    expect(payload?.hash).not.toBe(build().payload?.hash);
  });

  it('changes the hash when the content changes and keeps it otherwise', () => {
    const first = build().payload?.hash;
    expect(build().payload?.hash).toBe(first);
    expect(
      build((file) => {
        file.records[0].how_to_test = 'Another check.';
      }).payload?.hash,
    ).not.toBe(first);
  });

  it('blocks an action whose published text copies an omitted attribute', () => {
    const result = build((file) => {
      file.records[0].description = '1. Use private-hint-do-not-publish-1234 here';
    });
    expect(result.payload).toBeUndefined();
    expect(result.blocked).toContain('clues');
  });

  it('ignores short omitted values and non-text values', () => {
    const result = build((file) => {
      file.records[0].clues = 'short';
      file.records[0].notes = 'tiny';
      file.records[0].description = 'short is fine';
    });
    expect(result.payload).toBeDefined();
  });

  it('renders extra attributes as details and non-http links as plain text', () => {
    const { payload } = build((file) => {
      file.field_meta.effort_days = { meaning: 'Effort in days', sensitive: false };
      file.field_meta.assumed = { meaning: 'Values that were assumed', sensitive: false };
      file.records[0].effort_days = 2;
      file.records[0].assumed = ['target.date'];
      file.records[0].affected_elements = [
        { element: 'gateway', source: 'inventory-sheet' },
        { element: ['a', 'b'] },
      ];
      file.records[0].how_to_guides = [
        { label: 'Local', url: 'file:///etc/passwd' },
        { url: 'javascript:alert(1)' },
        { label: 'No url' },
      ];
    });
    expect(payload?.description).toContain('- effort_days: 2');
    expect(payload?.description).toContain(
      'assumed values (not read from the source): target.date',
    );
    expect(payload?.description).toContain('Local (file:///etc/passwd)');
    expect(payload?.description).toContain('- No url');
    expect(payload?.description).not.toContain('](file:');
  });

  it('publishes the context map and the team request, and omits them for a sensitive action', () => {
    const { payload } = build((file) => {
      file.records[0].team_request = [
        {
          team: 'Platform',
          found: true,
          how_to_ask: 'Open a ticket in the platform queue.',
          channel: 'platform-queue',
          sources: ['docs/gateway.md'],
        },
        { team: 'Security', found: false, sources: [] },
      ];
    });
    expect(payload?.description).toContain('## Context map');
    expect(payload?.description).toContain('- Platform (owner) [source: docs/gateway.md]');
    expect(payload?.description).toContain('## Request to team');
    expect(payload?.description).toContain('- Platform: Open a ticket in the platform queue.');
    expect(payload?.description).toContain('- Security: How to contact the team was not found.');
    expect(payload?.description).not.toContain('- context_map:');

    const sensitive = build(undefined, 1).payload;
    expect(sensitive?.description).not.toContain('token service');
    expect(sensitive?.description).not.toContain('## Context map');
  });

  it('removes the context blocks from the report section of a sensitive action only', () => {
    const section = [
      '### 2. Rotate',
      '',
      '#### Context map',
      '',
      'Component: token service',
      '',
      '#### Request to team',
      '',
      '- Platform: ask.',
      '',
      '#### Analysis',
      '',
      'Kept.',
      '',
    ].join('\n');
    const file = actionsFile();
    const publish = (index: number) =>
      buildPayload(
        file,
        file.records[index] as Action,
        destination,
        'Task',
        '2026-05-01',
        undefined,
        [],
        {
          reportSection: section,
        },
      ).payload?.description;
    expect(publish(1)).toContain('Kept.');
    expect(publish(1)).not.toContain('token service');
    expect(publish(1)).not.toContain('Request to team');
    expect(publish(0)).toContain('token service');
  });

  it('tags with the skill name and the marker only when a marker tag is given', () => {
    const file = actionsFile();
    const result = buildPayload(
      file,
      file.records[0] as Action,
      destination,
      'Task',
      '2026-05-01',
      undefined,
      [],
      { tagging: { skillName: 'my-skill', markerTag: 'my marker' } },
    );
    expect(result.payload?.tags).toEqual(['my-skill', 'my marker']);
  });

  it('uses the report section as the body, followed by the footer', () => {
    const file = actionsFile();
    const result = buildPayload(
      file,
      file.records[0] as Action,
      destination,
      'Task',
      '2026-05-01',
      undefined,
      [],
      { reportSection: 'Section of the report' },
    );
    expect(result.payload?.description).toContain('Section of the report\n\n');
    expect(result.payload?.description).toContain('- Action key: A-1');
  });

  it('cuts a long title with a warning and sanitizes tags', () => {
    const result = build((file) => {
      file.records[0].title = `${'t'.repeat(300)}`;
      file.records[0].key = 'K;1,2';
    });
    expect(result.payload?.title).toHaveLength(255);
    expect(result.warnings[0]).toContain('cut to 255');
    expect(result.payload?.tags[0]).toBe('K-1-2');
  });

  it('works without area, iteration, findings or optional sections', () => {
    const file = actionsFile((raw) => {
      raw.records = [{ key: 'B-1', title: 'Bare', findings: [{ producer: 'p', key: 'F-9' }] }];
    });
    const result = buildPayload(
      file,
      file.records[0] as Action,
      { backlogUrl: destination.backlogUrl },
      'Task',
      '2026-05-01',
    );
    expect(result.payload?.areaPath).toBeUndefined();
    expect(result.payload?.description).toContain('Findings: p:F-9');
    expect(result.payload?.description).not.toContain('## ');
  });

  it('keeps one tag when the key equals the generator', () => {
    const result = build((file) => {
      file.records[0].key = 'PROPOSE-ACTIONS';
    });
    expect(result.payload?.tags).toEqual(['PROPOSE-ACTIONS']);
  });
});
