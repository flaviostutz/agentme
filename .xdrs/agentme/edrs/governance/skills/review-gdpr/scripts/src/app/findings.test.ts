import { parseStandardFile } from '../shared/skill-commons';

import { type CheckResult } from './check';
import { type JudgedFinding, buildFindings, parseJudged } from './findings';

const NOW = new Date('2026-11-23T09:08:07.000Z');
const HUB = 'adrs/principles/010-gdpr-applicability.md';

const checkResult = (
  mode: CheckResult['mode'],
  findings: CheckResult['findings'],
  externalPointers = 0,
): CheckResult => ({
  ok: findings.length === 0,
  mode,
  findings,
  items: [],
  validUntil: null,
  externalPointers,
  expired: 0,
});

const build = (result: CheckResult, judged?: readonly JudgedFinding[]) =>
  buildFindings({ check: result, judged, application: 'shop', runId: 'run1', now: NOW });

const validated = (file: unknown) =>
  parseStandardFile(JSON.stringify(file), 'findings.json', 'findings');

describe('buildFindings', () => {
  it('findings.json matches confirmed example (acceptance)', () => {
    const file = build(
      checkResult('applicable', [
        {
          severity: 'ERROR',
          file: HUB,
          line: 12,
          message: 'hub item "retention" has no pointer or reason',
        },
        {
          severity: 'WARNING',
          file: HUB,
          line: null,
          message: 'hub item "dpo" pointer is stale',
        },
      ]),
      [
        {
          severity: 'WARNING',
          rule: 'agentme-edr-policy-161-consent-and-privacy-ux.03-cookies-trackers-and-sdks',
          file: 'src/app.ts',
          line: 7,
          title: 'Analytics SDK loads before consent',
          description: 'The tracker starts on page load.',
        },
      ],
    );
    expect(file).toEqual({
      schema_version: 1,
      kind: 'findings',
      generator: 'review-gdpr',
      generated_at: '2026-11-23T09:08:07.000Z',
      scope: { application: 'shop', run: 'run1', hub_mode: 'applicable' },
      required: ['key', 'title', 'type', 'rule', 'severity', 'status', 'resource', 'description'],
      warnings: [],
      field_meta: {
        rule: {
          meaning: 'Policy rule the finding breaks, as policy-name.NN-rule',
          sensitive: false,
        },
        type: { meaning: 'Kind of finding, defined by the producer', sensitive: false },
        severity: { meaning: 'How serious the finding is, set by the producer', sensitive: false },
        status: {
          meaning: 'Handling status: open, in_progress, resolved or closed',
          sensitive: false,
        },
        resource: {
          meaning: 'Resource, component or file the finding is about',
          sensitive: false,
        },
        description: { meaning: 'Short description of what is wrong', sensitive: false },
      },
      records: [
        {
          key: `agentme-adr-policy-501.06-applicable-form@${HUB}:12`,
          title: 'Hub item "retention" has no pointer or reason',
          type: 'hub-check',
          rule: 'agentme-adr-policy-501.06-applicable-form',
          severity: 'high',
          status: 'open',
          resource: `${HUB}:12`,
          description: 'Breaks agentme-adr-policy-501.06-applicable-form.',
        },
        {
          key: `agentme-adr-policy-501.06-applicable-form@${HUB}`,
          title: 'Hub item "dpo" pointer is stale',
          type: 'hub-check',
          rule: 'agentme-adr-policy-501.06-applicable-form',
          severity: 'medium',
          status: 'open',
          resource: HUB,
          description: 'Breaks agentme-adr-policy-501.06-applicable-form.',
        },
        {
          key: 'agentme-edr-policy-161-consent-and-privacy-ux.03-cookies-trackers-and-sdks@src/app.ts:7',
          title: 'Analytics SDK loads before consent',
          type: 'judgement',
          rule: 'agentme-edr-policy-161-consent-and-privacy-ux.03-cookies-trackers-and-sdks',
          severity: 'medium',
          status: 'open',
          resource: 'src/app.ts:7',
          description: 'The tracker starts on page load.',
        },
      ],
    });
    expect(validated(file).records).toHaveLength(3);
  });

  it.each([
    ['missing', 'hub missing: no hub found', 'agentme-adr-policy-501.03-hub-policy-is-mandatory'],
    ['multiple', 'more than one hub found', 'agentme-adr-policy-501.03-hub-policy-is-mandatory'],
    [
      'invalid',
      'the first hub entry must be "01-applicability"',
      'agentme-adr-policy-501.04-hub-entry-format',
    ],
    ['opted-out', 'hub opt-out requires Reason', 'agentme-adr-policy-501.05-opt-out-form'],
    [
      'applicable',
      'hub item "dpo" cannot be not-applicable',
      'agentme-adr-policy-501.07-not-applicable-entry',
    ],
    [
      'applicable',
      'hub item "ropa" requires Owner',
      'agentme-adr-policy-501.07-not-applicable-entry',
    ],
    [
      'applicable',
      'hub item "dpo" pointer target "x" is empty',
      'agentme-adr-policy-501.06-applicable-form',
    ],
  ] as const)('maps a %s hub finding "%s" to its rule', (mode, message, rule) => {
    const file = build(checkResult(mode, [{ severity: 'ERROR', file: '.', line: null, message }]));
    expect(file.records[0]).toMatchObject({ rule, resource: '.', severity: 'high' });
    validated(file);
  });

  it('keeps keys unique when a rule repeats at one location', () => {
    const repeat = {
      severity: 'ERROR',
      file: HUB,
      line: null,
      message: 'hub item "a" has no pointer or reason',
    } as const;
    const file = build(
      checkResult('applicable', [
        repeat,
        { ...repeat, message: 'hub item "b" has no pointer or reason' },
      ]),
    );
    expect(file.records.map((record) => record.key)).toEqual([
      `agentme-adr-policy-501.06-applicable-form@${HUB}`,
      `agentme-adr-policy-501.06-applicable-form@${HUB}#2`,
    ]);
    validated(file);
  });

  it('gives the same keys in two runs of the same input', () => {
    const result = checkResult('missing', [
      { severity: 'ERROR', file: '.', line: null, message: 'hub missing' },
    ]);
    const later = buildFindings({
      check: result,
      application: 'shop',
      runId: 'run2',
      now: new Date('2027-01-01T00:00:00.000Z'),
    });
    expect(later.records.map((record) => record.key)).toEqual(
      build(result).records.map((record) => record.key),
    );
  });

  it('writes an empty valid file and the warnings', () => {
    const file = build(checkResult('opted-out', [], 2), []);
    expect(file.records).toEqual([]);
    expect(file.warnings).toEqual(['2 external pointer(s) were not verified offline.']);
    validated(file);
    expect(build(checkResult('opted-out', [])).warnings).toEqual([
      'Only the hub check is included: pass --judged to add the findings of the judgement phases.',
    ]);
  });

  it('carries no value from the audited application', () => {
    const file = build(
      checkResult('applicable', [
        {
          severity: 'ERROR',
          file: 'adrs/principles/010-gdpr-applicability.md',
          line: 3,
          message: 'hub item "dpo" has no pointer or reason',
        },
      ]),
      [
        {
          severity: 'ERROR',
          rule: 'r.01-x',
          file: 'db/schema.sql',
          line: 42,
          title: 'Birth date column has no retention',
        },
      ],
    );
    expect(JSON.stringify(file)).not.toMatch(/@[\w-]+\.\w+|\d{9,}/u);
    expect(Object.keys(file.field_meta)).not.toContain('details');
  });
});

describe('parseJudged', () => {
  const valid = { severity: 'ERROR', rule: 'r.01-x', file: 'a.ts', line: 3, title: 'Title' };

  it('parses valid entries with optional line and description', () => {
    expect(
      parseJudged(JSON.stringify([valid, { ...valid, line: null, description: 'Why' }])),
    ).toEqual([
      { ...valid, description: undefined },
      { ...valid, line: null, description: 'Why' },
    ]);
  });

  it.each([
    ['not json', 'judged file is not valid JSON'],
    ['{}', 'judged file must be a JSON array'],
    ['[1]', 'judged finding 1: must be an object'],
    ['[[]]', 'judged finding 1: must be an object'],
    [JSON.stringify([{ ...valid, extra: 1 }]), 'unknown attribute extra'],
    [JSON.stringify([{ ...valid, severity: 'high' }]), 'severity must be ERROR or WARNING'],
    [JSON.stringify([{ ...valid, rule: ' ' }]), 'rule, file and title must be non-empty text'],
    [JSON.stringify([{ ...valid, line: 0 }]), 'line must be a positive integer or null'],
    [JSON.stringify([{ ...valid, line: 1.5 }]), 'line must be a positive integer or null'],
    [
      JSON.stringify([valid, { ...valid, description: '' }]),
      'judged finding 2: description must be non-empty text',
    ],
    [
      JSON.stringify([{ ...valid, title: 'Stores ana@example.org' }]),
      'looks like a personal data value',
    ],
    [
      JSON.stringify([{ ...valid, description: 'Account 123456789012 leaked' }]),
      'looks like a personal data value',
    ],
  ])('rejects %s', (content, message) => {
    expect(() => parseJudged(content)).toThrow(message);
  });

  it('never echoes the suspicious value in the error', () => {
    const attempt = (): string => {
      try {
        return parseJudged(
          JSON.stringify([{ ...valid, title: 'Stores ana@example.org' }]),
        ).length.toString();
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(attempt()).toContain('looks like a personal data value');
    expect(attempt()).not.toContain('ana@');
  });
});
