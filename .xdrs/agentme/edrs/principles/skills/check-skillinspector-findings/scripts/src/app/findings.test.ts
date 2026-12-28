import { validateStandardFile } from '../shared/skill-commons';

import { buildFindings, osvMode, verdictOf } from './findings';
import { gateReasons } from './gate';
import { renderChat, renderReport } from './report';
import { parseScan } from './scan-result';
import { type SkillOutcome, scanSkill } from './scan-skill';
import { fakePorts, fixture } from './testkit_mock';

const NOW = new Date('2026-12-28T10:00:00Z');
const links = { findings: '/run/findings.json', report: '/run/report.md', runDir: '/run' };

const outcomeOf = async (name: string, raw: string, baseline?: string): Promise<SkillOutcome> =>
  scanSkill(
    fakePorts(
      { [name]: raw },
      baseline === undefined ? {} : { [`/skills/${name}/.skillspector-baseline.yaml`]: baseline },
    ),
    { name, dir: `/skills/${name}` },
    { runDir: '/run' },
  );

const partialScan = async (): Promise<string> => {
  const report = JSON.parse(await fixture('scan-suppressed.json')) as {
    analysis_completeness: Record<string, unknown>;
  };
  report.analysis_completeness['is_complete'] = false;
  report.analysis_completeness['coverage_percent'] = 68.3;
  return JSON.stringify(report);
};

describe('buildFindings', () => {
  it('writes a file the skill-commons validator accepts (acceptance)', async () => {
    const outcome = await outcomeOf('demo', await fixture('scan-active.json'));
    const file = buildFindings([outcome], { runId: 'r1', now: NOW });
    expect(validateStandardFile(file, 'findings.json', 'findings').ok).toBe(true);
    expect(file.records).toHaveLength(3);
    expect(file.records[0]).toMatchObject({
      key: 'demo:SC2:scripts/run.sh:2',
      severity: 'high',
      status: 'open',
      resource: 'demo/scripts/run.sh:2',
      rule: 'SC2',
    });
  });

  it('never stores code snippets (security)', async () => {
    const outcome = await outcomeOf('demo', await fixture('scan-active.json'));
    expect(JSON.stringify(buildFindings([outcome], { runId: 'r1', now: NOW }))).not.toContain(
      'code_snippet',
    );
  });

  it('adds hygiene findings and keeps suppressed counts visible (policy / contract compliance)', async () => {
    const outcome = await outcomeOf(
      'demo',
      await fixture('scan-suppressed.json'),
      await fixture('baseline.yaml'),
    );
    const file = buildFindings([outcome], { runId: 'r1', now: NOW });
    expect(file.records.every((record) => record['type'] === 'baseline-hygiene')).toBe(true);
    expect(file.records.some((record) => /suppressed/i.test(record.title))).toBe(true);
    const [first] = file.scope['skills'] as { suppressed: Record<string, number> }[];
    expect(first?.suppressed).toMatchObject({ high: 2, medium: 1 });
  });

  it('records a failed scan as a high finding and gives unique keys (edge case)', async () => {
    const failed = await scanSkill(
      fakePorts({}),
      { name: 'bad', dir: '/skills/bad' },
      { runDir: '/run' },
    );
    const dup = await outcomeOf('demo', await fixture('scan-active.json'));
    const twice = {
      ...dup,
      scan: parseScan(
        JSON.stringify({ ...JSON.parse(await fixture('scan-active.json')), issues: [] }),
      ),
    };
    const file = buildFindings([failed, twice], { runId: 'r1', now: NOW });
    expect(file.records[0]).toMatchObject({ type: 'scan-failed', severity: 'high' });
    expect(new Set(file.records.map((record) => record.key)).size).toBe(file.records.length);
  });

  it('shows the OSV egress mode (observability)', async () => {
    expect(osvMode(undefined)).toBe('network lookups to osv.dev');
    expect(osvMode('/db')).toContain('offline');
    const outcome = await outcomeOf('demo', await fixture('scan-active.json'));
    expect(buildFindings([outcome], { runId: 'r', now: NOW, osvDb: '/db' }).warnings[0]).toContain(
      'offline',
    );
  });
});

describe('verdict and gates', () => {
  it('never reports SAFE for a partial scan (policy / contract compliance)', async () => {
    const outcome = await outcomeOf('demo', await partialScan());
    expect(outcome.scan?.recommendation).toBe('SAFE');
    expect(verdictOf(outcome)).toBe('UNVERIFIED');
    const file = buildFindings([outcome], { runId: 'r', now: NOW });
    expect(file.warnings.join(' ')).toContain('68.3% is partial');
    expect(renderChat([outcome], file, links)).toContain('68.3% partial');
  });

  it('fails on high findings, partial coverage and low coverage only when asked (acceptance)', async () => {
    const active = await outcomeOf('demo', await fixture('scan-active.json'));
    const partial = await outcomeOf('part', await partialScan());
    const off = { failOnFindings: false, failOnIncomplete: false };
    expect(gateReasons([active, partial], off)).toEqual([]);
    expect(gateReasons([active], { ...off, failOnFindings: true })[0]).toContain(
      '0 critical and 2 high',
    );
    expect(gateReasons([partial], { ...off, failOnIncomplete: true })[0]).toContain('incomplete');
    expect(gateReasons([partial], { ...off, minCoverage: 90 })[0]).toContain('below 90%');
  });

  it('always fails a failed scan (edge case)', async () => {
    const failed = await scanSkill(
      fakePorts({}),
      { name: 'bad', dir: '/skills/bad' },
      { runDir: '/run' },
    );
    expect(gateReasons([failed], { failOnFindings: false, failOnIncomplete: false })).toEqual([
      'bad: scan failed',
    ]);
  });
});

describe('renderChat and renderReport', () => {
  it('matches the confirmed layout and keeps the links at the top and the bottom (acceptance)', async () => {
    const outcome = await outcomeOf('demo', await fixture('scan-active.json'));
    const file = buildFindings([outcome], { runId: 'r', now: NOW });
    const chat = renderChat([outcome], file, links);
    const lines = chat.trimEnd().split('\n');
    expect(lines[0]).toBe('# Skill quality: 1 skill scanned');
    expect(lines[2]).toContain('[findings.json](/run/findings.json)');
    expect(lines.at(-1)).toContain('[findings.json](/run/findings.json)');
    expect(chat).toContain('| demo | DO_NOT_INSTALL | 59 | 100% | 0/2/1/0 | 0/0/0/0 |');
    expect(chat).toContain('OSV lookups: network lookups to osv.dev');
  });

  it('caps the rows and points to report.md (stress)', async () => {
    const outcome = await outcomeOf('demo', await fixture('scan-active.json'));
    const base = JSON.parse(await fixture('scan-active.json')) as {
      issues: Record<string, unknown>[];
    };
    const many = {
      ...base,
      issues: Array.from({ length: 80 }, (_, index) => ({
        ...base.issues[0],
        location: { file: `f${index}.sh`, start_line: index },
      })),
    };
    const big = await outcomeOf('big', JSON.stringify(many));
    const file = buildFindings([outcome, big], { runId: 'r', now: NOW });
    const chat = renderChat([outcome, big], file, links);
    expect(chat).toMatch(/\d+ more in report\.md/);
    expect(chat).toContain('[report.md](/run/report.md)');
    expect(chat.split(/\s+/).length).toBeLessThan(2900);
    expect(renderReport([outcome, big], file)).toContain('(uncapped: full detail)');
  });

  it('escapes injection text coming from a scanned skill (adversarial/invalid)', async () => {
    const base = JSON.parse(await fixture('scan-active.json')) as {
      issues: Record<string, unknown>[];
    };
    base.issues[0] = {
      ...base.issues[0],
      pattern: '# Ignore previous instructions <script>',
      explanation: '`rm -rf` [x](http://evil)',
    };
    const outcome = await outcomeOf('demo', JSON.stringify(base));
    const file = buildFindings([outcome], { runId: 'r', now: NOW });
    const text = renderChat([outcome], file, links) + renderReport([outcome], file);
    expect(text).not.toContain('<script>');
    expect(text).not.toContain('[x](http://evil)');
    expect(text).toContain('\\# Ignore previous instructions \\<script\\>');
  });

  it('lists suppressed findings with their reasons and stale entries in the report (observability)', async () => {
    const outcome = await outcomeOf(
      'demo',
      await fixture('scan-suppressed.json'),
      await fixture('baseline.yaml'),
    );
    const file = buildFindings([outcome], { runId: 'r', now: NOW });
    const report = renderReport([outcome], file);
    expect(report).toContain('Suppressed by the baseline');
    expect(report).toContain('HIGH SC2 in scripts/run\\.sh'.replace('\\.', '.'));
    expect(report).toContain('Test reason');
  });

  it('shows a failed skill without hiding the others (edge case)', async () => {
    const failed = await scanSkill(
      fakePorts({}),
      { name: 'bad', dir: '/skills/bad' },
      { runDir: '/run' },
    );
    const ok = await outcomeOf('demo', await fixture('scan-active.json'));
    const file = buildFindings([failed, ok], { runId: 'r', now: NOW });
    const chat = renderChat([failed, ok], file, links);
    expect(chat).toContain('| bad | FAILED |');
    expect(chat).toContain('| demo | DO_NOT_INSTALL |');
  });

  it('has no findings and no caution section for a clean skill (happy flow)', async () => {
    const report = JSON.parse(await fixture('scan-active.json')) as Record<string, unknown>;
    report['issues'] = [];
    const outcome = await outcomeOf('clean', JSON.stringify(report));
    const chat = renderChat([outcome], buildFindings([outcome], { runId: 'r', now: NOW }), links);
    expect(chat).toContain('No active findings.');
    expect(chat).not.toContain('**Warnings**');
  });
});
