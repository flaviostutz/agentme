import fs from 'node:fs';
import path from 'node:path';

import { compileBundle } from './compile';
import { renderPreflight } from './preflight';
import { type Kit, makeKit, skillMd, tsMonorepo } from './testkit_mock';

describe('wording and commands of the sources that the bundle layout changes', () => {
  const kits: Kit[] = [];
  afterAll(() => {
    for (const kit of kits) kit.cleanup();
  });

  const depText = [
    '# Dep',
    '',
    '## Requirements',
    '',
    '- Node.js 22+ with `npx` and `pnpm` 10+',
    '- Script library `commons`, declared in `deps-scripts`',
    '- Commands listed in `deps-bin`; dev dependencies are installed with `pnpm`',
    '- Use `pnpm test` for the scaffold.',
    '',
    '## Instructions',
    '',
    'Run `npx -y tsx@4.23.15 scripts/src/depcli.ts open`.',
    'Entry point [scripts/src/depcli.ts](scripts/src/depcli.ts).',
    '',
  ].join('\n');

  const compileDep = (): string => {
    const files = tsMonorepo();
    files['skills/dep/SKILL.md'] = skillMd('dep', {}, depText);
    const kit = makeKit(files);
    kits.push(kit);
    const result = compileBundle(
      kit.deps,
      path.join(kit.root, 'skills/main'),
      path.join(kit.root, 'out'),
    );
    expect(result.plan.blockers).toEqual([]);
    return fs.readFileSync(path.join(kit.root, 'out/main/dep_SKILL.md'), 'utf8');
  };

  it('rewrites declarations and pnpm wording that no longer exist in a TypeScript bundle', () => {
    const text = compileDep();
    expect(text).toContain('- Node.js 22+ with `npx` and `npm`');
    expect(text).toContain('- Script library `commons`, bundled in this folder');
    expect(text).toContain(
      '- Commands checked by the Pre-flight; dev dependencies are installed with `npm ci`',
    );
    expect(text).toContain('- Use `pnpm test` for the scaffold.');
  });

  it('runs a script given to an interpreter from the bundle folder and renames its link label', () => {
    const text = compileDep();
    expect(text).toContain('`npx -y tsx@4.23.15 <skill-dir>/dep_scripts_src_depcli.ts open`');
    expect(text).toContain('[dep_scripts_src_depcli.ts](dep_scripts_src_depcli.ts)');
  });
});

describe('Pre-flight wording', () => {
  const base = {
    skillName: 's',
    sourcePath: 'skills/s',
    directions: new Map(),
    heading: '##',
  } as const;

  it('names the version command of go and does not repeat the check for later commands', () => {
    const text = renderPreflight({
      ...base,
      binaries: [{ command: 'go' }, { command: 'gh', usedBy: ['dep'] }],
      typescript: false,
      python: false,
      primaryScripts: false,
    });
    expect(text).toContain('(`go version` for `go`)');
    expect(text).toContain('Check each command below as in step 1.');
    expect(text.match(/command -v/g)).toHaveLength(1);
  });

  it('does not mention go for other commands', () => {
    const text = renderPreflight({
      ...base,
      binaries: [{ command: 'gh' }],
      typescript: false,
      python: false,
      primaryScripts: false,
    });
    expect(text).not.toContain('go version');
  });
});
