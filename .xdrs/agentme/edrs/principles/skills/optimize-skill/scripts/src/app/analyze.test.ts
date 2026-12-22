import { claudeProjectDir, copilotSessionsDir, runAnalyze } from './analyze';
import { resolveDir, runLintSkill } from './lint-skill-cmd';
import { parseArgs } from './args';
import { call, trace, turn, world } from './world_mock';

const jsonl = [
  JSON.stringify({
    type: 'assistant',
    message: {
      id: 'm1',
      usage: {},
      content: [{ type: 'tool_use', id: 'a', name: 'Skill', input: { skill: 'demo' } }],
    },
  }),
].join('\n');

const projectDir = claudeProjectDir('/home/u', '/work/my.proj');

describe('runAnalyze', () => {
  it('names the Claude Code project folder after the cwd (smoke)', () => {
    expect(projectDir).toBe('/home/u/.claude/projects/-work-my-proj');
  });

  it('analyses the newest session log of the project and prints JSON (acceptance)', async () => {
    const w = world({ [`${projectDir}/s1.jsonl`]: jsonl });
    expect(await runAnalyze([], w.deps)).toBe(0);
    expect(JSON.parse(w.stdout.join(''))).toMatchObject({
      target: 'demo',
      harness: 'claude-code',
      skill: null,
    });
  });

  it('analyses the newest Copilot session of the user home (acceptance)', async () => {
    const dir = copilotSessionsDir('/home/u');
    const events = JSON.stringify({
      type: 'assistant.message',
      timestamp: '2026-12-19T10:00:00.000Z',
      data: { toolRequests: [{ toolCallId: 'a', name: 'skill', arguments: { skill: 'demo' } }] },
    });
    const w = world({ [`${dir}/s1/events.jsonl`]: events });
    expect(await runAnalyze(['--harness', 'copilot'], w.deps)).toBe(0);
    expect(JSON.parse(w.stdout.join(''))).toMatchObject({ target: 'demo', harness: 'copilot' });
    await expect(runAnalyze(['--harness', 'copilot'], world({}).deps)).rejects.toMatchObject({
      code: 3,
      message: expect.stringContaining(dir),
    });
  });

  it('analyses an explicit file and reads skill usage from --skill-dir (integration)', async () => {
    const w = world({
      '/tmp/s.jsonl': jsonl,
      '/sk/demo/SKILL.md': 'one two three',
      '/sk/demo/scripts/src/adapters/cli/run.ts': '',
      '/sk/demo/scripts/src/app/inner.ts': '',
      '/sk/demo/scripts/src/app/inner.test.ts': '',
      '/sk/demo/references/ref.md': '',
    });
    await runAnalyze(['--file', '/tmp/s.jsonl', '--skill-dir', '/sk/demo'], w.deps);
    const d = JSON.parse(w.stdout.join('')) as {
      skill: { words: number; scriptsUnused: string[]; referencesUnread: string[] };
    };
    expect(d.skill).toMatchObject({
      words: 3,
      scriptsUnused: ['run.ts'],
      referencesUnread: ['ref.md'],
    });
  });

  it('reports scripts and references of a flat compiled bundle (integration)', async () => {
    const reads = ['scripts_src_main.py', 'dep_references_extra.md'].map((f, i) =>
      JSON.stringify({
        type: 'assistant',
        message: {
          id: `r${i}`,
          usage: {},
          content: [
            { type: 'tool_use', id: `r${i}`, name: 'Read', input: { file_path: `/sk/flat/${f}` } },
          ],
        },
      }),
    );
    const w = world({
      '/tmp/s.jsonl': [jsonl, ...reads].join('\n'),
      '/sk/flat/SKILL.md': 'one two',
      '/sk/flat/scripts_src_adapters_cli_run.ts': '',
      '/sk/flat/scripts_src_main.py': '',
      '/sk/flat/scripts_src_app_inner.ts': '',
      '/sk/flat/scripts_src_shared_util.py': '',
      '/sk/flat/dep_scripts_src_adapters_cli_fetch.ts': '',
      '/sk/flat/dep_scripts_src_app_core.ts': '',
      '/sk/flat/references_ref.md': '',
      '/sk/flat/dep_references_extra.md': '',
      '/sk/flat/assets_logo.png': '',
      '/sk/flat/package.json': '',
      '/sk/flat/bundling.json': '',
      '/sk/flat/dep_SKILL.md': '',
    });
    await runAnalyze(['--file', '/tmp/s.jsonl', '--skill-dir', '/sk/flat'], w.deps);
    const d = JSON.parse(w.stdout.join('')) as {
      skill: {
        scriptsUsed: string[];
        scriptsUnused: string[];
        referencesRead: string[];
        referencesUnread: string[];
      };
    };
    expect(d.skill.scriptsUsed).toEqual(['scripts_src_main.py']);
    expect(d.skill.scriptsUnused).toEqual([
      'scripts_src_adapters_cli_run.ts',
      'dep_scripts_src_adapters_cli_fetch.ts',
    ]);
    expect(d.skill.referencesRead).toEqual(['dep_references_extra.md']);
    expect(d.skill.referencesUnread).toEqual(['references_ref.md', 'assets_logo.png']);
  });

  it('reads a neutral trace written by a throwaway adapter (integration)', async () => {
    const t = trace([turn(0, [call('Read')])], [{ name: 'x', turn: 0, via: 'skill-tool' }]);
    const w = world({ '/tmp/t.json': JSON.stringify(t) });
    await runAnalyze(['--trace', '/tmp/t.json', '--target', 'x'], w.deps);
    expect(JSON.parse(w.stdout.join('')).target).toBe('x');
  });

  it('exits through a not-found error when no log exists (edge case)', async () => {
    await expect(runAnalyze([], world({}).deps)).rejects.toMatchObject({ code: 3 });
    await expect(runAnalyze(['--file', '/nope.jsonl'], world({}).deps)).rejects.toMatchObject({
      code: 3,
    });
  });

  it('rejects unsupported harnesses and unknown arguments with exit 2 (adversarial/invalid)', async () => {
    await expect(runAnalyze(['--harness', 'cursor'], world({}).deps)).rejects.toMatchObject({
      code: 2,
      message: expect.stringContaining('claude-code, copilot'),
    });
    await expect(runAnalyze(['--nope'], world({}).deps)).rejects.toMatchObject({ code: 2 });
    await expect(runAnalyze(['positional'], world({}).deps)).rejects.toMatchObject({ code: 2 });
  });
});

describe('parseArgs', () => {
  it('treats a flag without value as true (edge case)', () => {
    expect(parseArgs(['--a', '--b', 'v'], ['a', 'b'], 'u')).toEqual({ a: 'true', b: 'v' });
  });
});

describe('resolveDir', () => {
  it('resolves dot segments, relative paths and trailing slashes (edge case)', () => {
    expect(resolveDir('.', '/a/b')).toBe('/a/b');
    expect(resolveDir('../c/', '/a/b')).toBe('/a/c');
    expect(resolveDir('/x/./y/../z', '/a')).toBe('/x/z');
  });
});

describe('runLintSkill', () => {
  const files = {
    '/sk/demo/SKILL.md': '---\nname: demo\n---\n',
    '/sk/demo/references/r.md': 'text',
  };

  it('prints findings and exits 1 when a rule fails (acceptance)', async () => {
    const w = world(files);
    expect(await runLintSkill(['--skill-dir', '/sk/demo/'], w.deps)).toBe(1);
    expect(JSON.parse(w.stdout.join('')).errors).toBeGreaterThan(0);
  });

  it('rejects a folder without SKILL.md (adversarial/invalid)', async () => {
    await expect(runLintSkill(['--skill-dir', '/none'], world({}).deps)).rejects.toMatchObject({
      code: 2,
    });
    await expect(runLintSkill([], world({}).deps)).rejects.toMatchObject({ code: 2 });
  });

  it('exits 0 when only warnings remain (edge case)', async () => {
    const ok = `---\nname: demo\ndescription: d\nmetadata:\n  author: a\n  version: "1.0.0"\n  updated: 2026-01-01\n---\n\n## Overview\n\n### Inputs\n\n#### Required\n- a\n\n#### Optional\n- b\n\n### Outputs\n\n#### Contents\n- c\n\n#### Changes\n- d\n\n### Halt Conditions\n- e\n\n## Instructions\n\n## Examples\n\n## Edge Cases\n\n## Anti-Patterns\n\n- **Mistake:** a\n- **Mistake:** b\n- **Mistake:** c\n`;
    const test =
      '---\nskill: demo\nskill-version: "1.0.0"\n---\n### Scenario 1\n- [ ] a\n- [ ] b\n### Scenario 2\n- [ ] a\n- [ ] b\n';
    const w = world({ '/sk/demo/SKILL.md': ok, '/sk/demo/SKILL.test.md': test });
    expect(await runLintSkill(['--skill-dir', '/sk/demo'], w.deps)).toBe(0);
  });
});

describe('--help (agentme-edr-104)', () => {
  it.each([
    ['analyze', runAnalyze, '--help'],
    ['lint-skill', runLintSkill, '-h'],
  ])(
    '%s prints usage and examples to stdout and exits 0 without reading files',
    async (name, run, flag) => {
      const w = world({});
      expect(await run([flag], w.deps)).toBe(0);
      expect(w.stdout.join('')).toContain(`Usage: ${name} `);
      expect(w.stdout.join('')).toContain(`Examples:\n  ${name} `);
      expect(w.stderr).toEqual([]);
    },
  );
});
