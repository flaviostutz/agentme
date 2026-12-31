import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';

import { validateStandardFile } from '../../shared/skill-commons';

import { runCli } from './cli';

const scenario = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `S${String(n).padStart(2, '0')}`,
  title: `Scenario ${n}`,
  interface: 'HTTP',
  p: 1,
  c: 1,
  i: 2,
  a: 1,
  ...extra,
});

const target = {
  stage: 'local',
  addresses: ['http://localhost:8080', 'db:5432'],
  local_names: ['db'],
};

const setup = async (content: unknown): Promise<string> => {
  const root = await fs.mkdtemp(nodePath.join(tmpdir(), 'redteam-'));
  const runDir = nodePath.join(root, '.tmp/run');
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(nodePath.join(runDir, 'scenarios.json'), JSON.stringify(content));
  return root;
};

const run = async (root: string, ...args: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli([...args, '--run-dir', '.tmp/run'], root, {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

const read = async (root: string, name: string) =>
  fs.readFile(nodePath.join(root, '.tmp/run', name), 'utf8');

const result = async (root: string, id: string, value: unknown) =>
  fs.writeFile(
    nodePath.join(root, '.tmp/run/results', `${id}.json`),
    typeof value === 'string' ? value : JSON.stringify(value),
  );

const broke = {
  outcome: 'broke',
  broken: ['I'],
  where: 'POST /webhooks/payment',
  what: 'same event sent 5 times in parallel created 2 credits',
  fix: 'reject event ids already processed, atomically',
  evidence: 'curl ...',
};

const base = {
  target,
  reason_fewer: 'tiny system',
  faked: ['payment provider'],
  scenarios: [
    scenario(4, { title: 'Replayed webhook credits the order twice', p: 4, i: 5, a: 2 }),
    scenario(11, { p: 3, a: 5 }),
    scenario(17, { p: 2, i: 3, a: 3, c: 1 }),
  ],
};

describe('redteam rank', () => {
  it('ranking matches confirmed example', async () => {
    const root = await setup(base);
    const ranked = await run(root, 'rank');
    expect(ranked.code).toBe(0);
    expect(ranked.out).toContain(
      '| S04 | Replayed webhook credits the order twice | 4 | 1/5/2 | 20 | critical | yes |',
    );
    expect(ranked.out.indexOf('S04')).toBeLessThan(ranked.out.indexOf('S11'));
    expect(ranked.out).toContain('| 15 | high |');
    expect(ranked.out).toContain('| 6 | medium |');
  });

  it('keeps 10 of 20, breaking ties by impact then id', async () => {
    const scenarios = Array.from({ length: 20 }, (_, index) => scenario(index + 1));
    scenarios[19] = scenario(20, { i: 1, c: 1, a: 1, p: 2 });
    const root = await setup({ target, scenarios });
    await run(root, 'rank');
    const { selected } = JSON.parse(await read(root, 'selection.json'));
    expect(selected).toEqual([
      'S01',
      'S02',
      'S03',
      'S04',
      'S05',
      'S06',
      'S07',
      'S08',
      'S09',
      'S10',
    ]);
  });

  it('takes the choice of the user and refuses unknown ids', async () => {
    const root = await setup(base);
    const chosen = await run(root, 'rank', '--select', 'S17');
    expect(chosen.code).toBe(0);
    const json1 = JSON.parse(await read(root, 'selection.json'));
    expect(json1.selected).toEqual(['S17']);
    const done2 = await run(root, 'rank', '--select', 'S99');
    expect(done2.code).toBe(2);
  });

  it.each([
    [{ ...base, scenarios: [scenario(1, { p: 6 })] }, 'from 1 to 5'],
    [{ ...base, scenarios: [scenario(1), scenario(1)] }, 'duplicate id'],
    [{ ...base, scenarios: [scenario(1, { id: 'x', title: '' })] }, 'id must look like'],
    [{ ...base, scenarios: ['x'] }, 'must be an object'],
    [{ ...base, scenarios: [] }, 'non-empty'],
    [{ ...base, reason_fewer: undefined }, 'reason_fewer'],
    [{ ...base, target: undefined }, 'target: needs'],
    [{ ...base, target: { stage: 'prd', addresses: [] } }, 'refused'],
    [{ ...base, target: { stage: 'acc', addresses: [] } }, 'confirm'],
    [{ ...base, target: { stage: 'local', addresses: ['https://api.example.com'] } }, 'not local'],
    [{ ...base, target: { stage: 'local', addresses: ['http://['] } }, 'cannot read'],
  ])('stops on unsafe or invalid input %#', async (content, message) => {
    const ranked = await run(await setup(content), 'rank');
    expect(ranked.code).toBe(2);
    expect(ranked.err).toContain(message);
  });

  it('accepts a confirmed non-production target', async () => {
    const acc = { stage: 'acc', addresses: ['https://api.acc.example.com'], confirmed: true };
    const done3 = await run(await setup({ ...base, target: acc }), 'rank');
    expect(done3.code).toBe(0);
  });

  it('explains usage and bad options', async () => {
    const root = await setup(base);
    const done4 = await run(root, 'attack');
    expect(done4.err).toContain('usage:');
    const done5 = await run(root, 'rank', '--nope');
    expect(done5.code).toBe(2);
    const done6 = await run(root, 'rank', '--round', '0');
    expect(done6.code).toBe(2);
    const done7 = await run(root, 'report');
    expect(done7.err).toContain('file not found');
    await fs.writeFile(nodePath.join(root, '.tmp/run/scenarios.json'), '{');
    const done8 = await run(root, 'rank');
    expect(done8.err).toContain('not valid JSON');
    await fs.rm(nodePath.join(root, '.tmp/run/scenarios.json'));
    await fs.mkdir(nodePath.join(root, '.tmp/run/scenarios.json'));
    const done9 = await run(root, 'rank');
    expect(done9.code).toBe(2);
  });
});

describe('redteam report', () => {
  it('summary and finding match confirmed examples, findings.json is valid', async () => {
    const root = await setup(base);
    await run(root, 'rank');
    await result(root, 'S04', broke);
    await result(root, 'S11', {
      ...broke,
      outcome: 'suspected',
      broken: ['A'],
      confirm: 'load it',
    });
    await result(root, 'S17', '{ half written');
    const reported = await run(root, 'report');
    expect(reported.code).toBe(0);
    expect(reported.out).toContain(
      'Red-team round 1: 3 attacked | 1 broke, 1 suspected, 1 blocked, 0 held',
    );
    expect(reported.out).toContain('C: not tested   I: BROKEN (1 critical)   A: suspected');
    expect(reported.out).toContain('[report.md](.tmp/run/report.md)');
    expect(reported.out).toContain('Faked dependency: payment provider');
    expect(reported.out.trimEnd().endsWith('results-path: .tmp/run/')).toBe(true);
    const report = await read(root, 'report.md');
    expect(report).toContain('### 1. critical: Replayed webhook credits the order twice');
    expect(report).toContain('### 2. medium: Scenario 11');
    expect(report).toContain('- Impact: C held, I broken, A held');
    expect(report).toContain('- Confirm by: load it');
    const findings = JSON.parse(await read(root, 'findings.json'));
    expect(validateStandardFile(findings, 'findings.json', 'findings').ok).toBe(true);
    expect(findings.records.map((r: { severity: string }) => r.severity)).toEqual([
      'critical',
      'medium',
    ]);
    const done10 = JSON.parse(await read(root, 'propose-config.json'));
    expect(done10).toEqual({
      sensitive_types: ['redteam'],
      detail_top: 1,
    });
  });

  it('reports everything blocked as not tested', async () => {
    const root = await setup(base);
    await run(root, 'rank');
    const reported = await run(root, 'report');
    expect(reported.out).toContain('3 blocked');
    expect(reported.out).toContain('C: not tested   I: not tested   A: not tested');
    const done11 = await read(root, 'report.md');
    expect(done11).toContain('No findings.');
  });

  it('keeps the key through fixed, reopened and blocked states across rounds', async () => {
    const root = await setup(base);
    await run(root, 'rank');
    await result(root, 'S04', broke);
    await result(root, 'S11', { outcome: 'held' });
    await result(root, 'S17', { outcome: 'blocked' });
    await run(root, 'report');

    // Round 2: the open finding is retested and its old result is removed.
    await run(root, 'rank', '--round', '2');
    const done12 = JSON.parse(await read(root, 'selection.json'));
    expect(done12).toEqual({
      round: 2,
      selected: ['S04'],
      retests: ['S04'],
    });
    await expect(read(root, 'results/S04.json')).rejects.toThrow();
    // Not run again: stays open.
    await run(root, 'report');
    let findings = JSON.parse(await read(root, 'findings.json'));
    expect(findings.records[0]).toMatchObject({ key: 'S04', status: 'open' });

    await result(root, 'S04', { outcome: 'held' });
    const fixed = await run(root, 'report');
    expect(fixed.out).toContain('I: held');
    findings = JSON.parse(await read(root, 'findings.json'));
    expect(findings.records[0]).toMatchObject({ key: 'S04', status: 'resolved' });

    // Ranking the round again keeps the retest, and a scenario with a finding cannot disappear.
    await result(root, 'S04', broke);
    await run(root, 'report');
    await run(root, 'rank', '--round', '2');
    const json13 = JSON.parse(await read(root, 'selection.json'));
    expect(json13.retests).toEqual(['S04']);
    const path = nodePath.join(root, '.tmp/run/scenarios.json');
    await fs.writeFile(path, JSON.stringify({ ...base, scenarios: base.scenarios.slice(1) }));
    const done14 = await run(root, 'report');
    expect(done14.err).toContain('never remove');
    await fs.writeFile(path, JSON.stringify(base));
    await result(root, 'S04', { outcome: 'held' });
    await run(root, 'report');

    // Re-run of one scenario: only its entry changes.
    const json15 = JSON.parse(await read(root, 'report.json'));
    const before = json15.entries;
    await result(root, 'S04', broke);
    await run(root, 'report');
    const json16 = JSON.parse(await read(root, 'report.json'));
    const after = json16.entries;
    expect(after.slice(1)).toEqual(before.slice(1));
    expect(after[0]).toMatchObject({ id: 'S04', status: 'broke', open: true });
  });
});
