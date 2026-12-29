import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fsConnector } from '../adapters/connectors/fs';
import { runConnector } from '../adapters/connectors/run';

import type { Deps, RunPort, RunResult } from './ports';

export type Call = { command: string; args: readonly string[]; cwd: string };

export type Kit = {
  root: string;
  deps: Deps;
  stdout: string[];
  stderr: string[];
  calls: Call[];
  write: (relative: string, content: string) => void;
  read: (relative: string) => string;
  commit: (message: string) => string;
  cleanup: () => void;
};

export type Fakes = Readonly<Record<string, (args: readonly string[], cwd: string) => RunResult>>;

const ok: RunResult = { code: 0, stdout: '', stderr: '' };

// npm and the network are faked; git, zip, unzip, diff and python3 run for real.
export const defaultFakes: Fakes = {
  npm: (args, cwd) => {
    if (args[0] === 'install')
      fs.writeFileSync(path.join(cwd, 'package-lock.json'), '{"lockfileVersion":3}\n');
    return ok;
  },
};

export const makeKit = (
  files: Readonly<Record<string, string>>,
  fakes: Fakes = defaultFakes,
): Kit => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'csb-test-')),
  );
  const calls: Call[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const run: RunPort = {
    run: (command, args, cwd, timeoutMs) => {
      calls.push({ command, args, cwd });
      const fake = fakes[command] ?? fakes[path.basename(command)];
      return fake ? fake(args, cwd) : runConnector.run(command, args, cwd, timeoutMs);
    },
  };
  const write = (relative: string, content: string): void => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  for (const [relative, content] of Object.entries(files)) {
    write(relative, content);
  }
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', 'https://user:secret@example.com/org/repo.git');
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'initial');
  return {
    root,
    stdout,
    stderr,
    calls,
    write,
    read: (relative) => fs.readFileSync(path.join(root, relative), 'utf8'),
    commit: (message): string => {
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', message);
      return git('rev-parse', 'HEAD');
    },
    cleanup: (): void => {
      fs.rmSync(root, { recursive: true, force: true });
    },
    deps: {
      fs: fsConnector,
      run,
      output: {
        out: (text): void => {
          stdout.push(text);
        },
        err: (text): void => {
          stderr.push(text);
        },
      },
      now: () => new Date('2026-01-02T03:04:05.000Z'),
      cwd: root,
    },
  };
};

export const skillMd = (
  name: string,
  metadata: Readonly<Record<string, string>> = {},
  body = `# ${name}\n`,
): string => {
  const entries = { version: '1.0.0', ...metadata };
  const meta = Object.entries(entries)
    .map(([key, value]) => `  ${key}: "${value}"`)
    .join('\n');
  return `---\nname: ${name}\ndescription: test skill ${name}\nmetadata:\n${meta}\n---\n\n${body}`;
};

// A monorepo with a primary skill that uses a dependency skill, a script library, a policy, references and an npm dependency.
export const tsMonorepo = (): Record<string, string> => ({
  '.mise.toml': '[tools]\nnode = "25.1.0"\nuv = "0.12.23"\n',
  '.xdrs/pkg/policy-001.md': '# Policy one\n\nRule text. See [other](policy-002.md).\n',
  '.xdrs/pkg/policy-002.md': '# Policy two\n',
  'skills/main/SKILL.md': skillMd(
    'main',
    {
      'deps-skills': '../dep/SKILL.md',
      'deps-scripts': '../../libs/commons/src/index.ts',
      'deps-res': '../../.xdrs/pkg/policy-001.md',
      'deps-bin': 'gh>=2.40',
    },
    [
      '# Main',
      '',
      '## Instructions',
      '',
      '### Pre-flight',
      '',
      '- `gh>=2.40`: installed as `gh`. Options: `brew install gh`.',
      '',
      '### Steps',
      '',
      'Run `npx -y tsx@4.23.15 <skill-dir>/scripts/src/cli.ts --help`.',
      '',
      'Read references/guide.md first. Follow [the dep skill](../dep/SKILL.md) and the [policy](../../.xdrs/pkg/policy-001.md).',
      'Also see [guide](references/guide.md).',
      '',
      '## References',
      '',
      '- [site](https://example.com/docs)',
      '- [local policy list](../../.xdrs/pkg/policy-002.md)',
      '',
    ].join('\n'),
  ),
  'skills/main/references/guide.md': '# Guide\n\nUse `scripts/src/cli.ts`.\n',
  'skills/main/scripts/package.json':
    '{"name":"main-scripts","version":"1.0.0","dependencies":{"left-pad":"1.3.0"}}\n',
  'skills/main/scripts/src/cli.ts':
    "import { helper } from './util';\nimport { shared } from '../../../../libs/commons/src';\n\nexport const main = (): string => `${helper()}${shared()}`;\n",
  'skills/main/scripts/src/util.ts': "export const helper = (): string => 'h';\n",
  'skills/main/scripts/src/util.test.ts':
    "import { helper } from './util';\n\ntest('h', () => expect(helper()).toBe('h'));\n",
  'skills/main/Makefile': 'build:\n\ttrue\n',
  'skills/dep/SKILL.md': skillMd('dep', {}, '# Dep\n\nUses scripts/src/depcli.ts.\n'),
  'skills/dep/scripts/src/depcli.ts':
    "import { shared } from '../../../../libs/commons/src';\n\nexport const dep = (): string => shared();\n",
  'libs/commons/package.json':
    '{"name":"commons","version":"1.0.0","dependencies":{"left-pad":"1.3.0"}}\n',
  'libs/commons/src/index.ts': "export { shared } from './shared';\n",
  'libs/commons/src/shared.ts': "export const shared = (): string => 's';\n",
});
