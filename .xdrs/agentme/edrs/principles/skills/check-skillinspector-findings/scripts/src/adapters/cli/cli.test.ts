import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseStandardFile } from '../../shared/skill-commons';
import { fakePorts, fixture } from '../../app/testkit_mock';

import { run } from './cli';

const NOW = new Date(2026, 11, 28, 10, 0, 0);

const capture = (): {
  io: { out: (t: string) => void; err: (t: string) => void };
  out: string[];
  err: string[];
} => {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (t) => void out.push(t), err: (t) => void err.push(t) }, out, err };
};

const workspace = async (names: string[]): Promise<string> => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'csq-cli-'));
  await Promise.all(
    names.map(async (name) => {
      await fs.mkdir(path.join(root, 'skills', name), { recursive: true });
      await fs.writeFile(path.join(root, 'skills', name, 'SKILL.md'), '---\nname: x\n---\n');
    }),
  );
  return root;
};

describe('run', () => {
  it('scans a skill, writes the run folder and prints chat.md unchanged (acceptance)', async () => {
    const root = await workspace(['demo']);
    const { io, out, err } = capture();
    const ports = fakePorts({ demo: await fixture('scan-active.json') });
    const code = await run(['skills/demo'], io, root, NOW, ports);
    const runDir = path.join(root, '.tmp', 'check-skillinspector-findings', '20261228100000');
    const chat = await fs.readFile(path.join(runDir, 'chat.md'), 'utf8');
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out.join('')).toBe(`${chat}\nresults-path: ${runDir}\n`);
    expect(out.join('').trimEnd().split('\n').at(-1)).toBe(`results-path: ${runDir}`);
    const file = parseStandardFile(
      await fs.readFile(path.join(runDir, 'findings.json'), 'utf8'),
      'findings.json',
      'findings',
    );
    expect(file.records).toHaveLength(3);
    expect(await fs.readdir(runDir)).toEqual([
      'chat.md',
      'demo.skillspector.json',
      'findings.json',
      'report.md',
    ]);
  });

  it('renders an earlier run again with contextual fixes and does not scan again (acceptance)', async () => {
    const root = await workspace(['demo']);
    const fixesFile = path.join(root, 'fixes.json');
    const key = 'demo:SC2:scripts/run.sh:2';
    const ports = fakePorts(
      { demo: await fixture('scan-active.json') },
      {
        [fixesFile]: JSON.stringify({
          [key]: 'Replace the curl pipe in run.sh with a pinned copy.',
        }),
      },
    );
    await run(['skills/demo', '--run-name', 'r1'], capture().io, root, NOW, ports);
    const { io, out, err } = capture();
    const code = await run(
      ['skills/demo', '--run-name', 'r1', '--fixes', 'fixes.json', '--fail-on-findings'],
      io,
      root,
      NOW,
      ports,
    );
    const runDir = path.join(root, '.tmp', 'check-skillinspector-findings', 'r1');
    expect(ports.requests).toHaveLength(1);
    expect(code).toBe(1);
    expect(err.join('')).toContain('gate: demo: 0 critical and 2 high findings');
    expect(out.join('')).toContain('| Replace the curl pipe in run.sh with a pinned copy. |');
    expect(await fs.readFile(path.join(runDir, 'chat.md'), 'utf8')).toContain('a pinned copy.');
    expect(await fs.readFile(path.join(runDir, 'findings.json'), 'utf8')).toContain(
      'a pinned copy.',
    );
  });

  it.each([
    [['skills/demo', '--fixes', 'fixes.json'], '--fixes needs --run-name', '{}'],
    [
      ['skills/demo', '--run-name', 'none', '--fixes', 'fixes.json'],
      'folder of an earlier run',
      '{}',
    ],
    [
      ['skills/demo', '--run-name', 'r1', '--fixes', 'missing.json'],
      'missing.json was not found',
      '{}',
    ],
    [
      ['skills/demo', '--run-name', 'r1', '--fixes', 'fixes.json'],
      'Halt: fixes file is not valid JSON',
      'nope',
    ],
  ])('rejects the fixes call %j (adversarial/invalid)', async (argv, message, fixesText) => {
    const root = await workspace(['demo']);
    const answers = { demo: await fixture('scan-active.json') };
    const first = fakePorts(answers, { [path.join(root, 'fixes.json')]: fixesText });
    await run(['skills/demo', '--run-name', 'r1'], capture().io, root, NOW, first);
    const { io, err } = capture();
    expect(await run(argv, io, root, NOW, first)).toBe(2);
    expect(err.join('')).toContain(message);
  });

  it('continues past a failed skill in a root scan and exits 1 (integration)', async () => {
    const root = await workspace(['good', 'bad']);
    const { io, out } = capture();
    const code = await run(
      ['skills', '--run-name', 'r1'],
      io,
      root,
      NOW,
      fakePorts({ good: await fixture('scan-active.json') }),
    );
    expect(code).toBe(1);
    expect(out.join('')).toContain('| bad | FAILED |');
    expect(out.join('')).toContain('| good | DO_NOT_INSTALL |');
  });

  it('is idempotent with the same run name (regression)', async () => {
    const root = await workspace(['demo']);
    const answers = { demo: await fixture('scan-active.json') };
    const first = capture();
    const second = capture();
    await run(['skills/demo', '--run-name', 'same'], first.io, root, NOW, fakePorts(answers));
    await run(['skills/demo', '--run-name', 'same'], second.io, root, NOW, fakePorts(answers));
    expect(second.out.join('')).toBe(first.out.join(''));
  });

  it('applies the opt-in gates (acceptance)', async () => {
    const root = await workspace(['demo']);
    const { io, err } = capture();
    const ports = fakePorts({ demo: await fixture('scan-active.json') });
    expect(
      await run(['skills/demo', '--fail-on-findings', '--osv-db', '/db'], io, root, NOW, ports),
    ).toBe(1);
    expect(err.join('')).toContain('gate: demo: 0 critical and 2 high findings');
    expect(ports.requests[0]?.osvDb).toBe('/db');
  });

  it('halts with exit 2 when the SkillSpector contract changed (adversarial/invalid)', async () => {
    const root = await workspace(['demo']);
    const { io, err } = capture();
    const raw = await fixture('scan-active.json');
    const changed = raw.replace('"2.14.0"', '"9.9.9"');
    expect(await run(['skills/demo'], io, root, NOW, fakePorts({ demo: changed }))).toBe(2);
    expect(err.join('')).toContain('Halt:');
  });

  it.each([
    [[], 'exactly one <path>'],
    [['a', 'b'], 'exactly one <path>'],
    [['skills', '--bogus'], 'unknown option: --bogus'],
    [['skills', '--run-name'], '--run-name needs a value'],
    [['skills', '--run-name', '../x'], '--run-name must match'],
    [['skills', '--min-coverage', '200'], 'from 0 to 100'],
    [['missing-dir'], 'is not a folder'],
  ])('exits 2 for the usage error %j (adversarial/invalid)', async (argv, message) => {
    const root = await workspace([]);
    const { io, err } = capture();
    expect(await run(argv, io, root, NOW, fakePorts({}))).toBe(2);
    expect(err.join('')).toContain(message);
  });

  it('exits 2 when no skill is found and 0 for help (edge case)', async () => {
    const root = await workspace([]);
    await fs.mkdir(path.join(root, 'skills'), { recursive: true });
    const empty = capture();
    expect(await run(['skills'], empty.io, root, NOW, fakePorts({}))).toBe(2);
    expect(empty.err.join('')).toContain('no SKILL.md found');
    const help = capture();
    expect(await run(['--help'], help.io, root, NOW, fakePorts({}))).toBe(0);
    expect(help.out.join('')).toContain('Usage: check-skillinspector-findings');
  });

  it('exits 1 on a runtime failure such as an unwritable run folder (edge case)', async () => {
    const root = await workspace(['demo']);
    await fs.mkdir(path.join(root, '.tmp'));
    await fs.writeFile(
      path.join(root, '.tmp', 'check-skillinspector-findings'),
      'file, not folder',
    );
    const { io, err } = capture();
    expect(
      await run(
        ['skills/demo'],
        io,
        root,
        NOW,
        fakePorts({ demo: await fixture('scan-active.json') }),
      ),
    ).toBe(1);
    expect(err.join('')).toContain('Error:');
  });
});
