import fs from 'node:fs';
import path from 'node:path';

import { compileBundle } from './compile';
import { inlineTarget, parseMakefile } from './makefile';
import { type Kit, makeKit, skillMd } from './testkit_mock';

const MAKEFILE = [
  'SHELL := /bin/bash',
  'MISE := mise exec --',
  'TSX := npx -y tsx@4.23.15',
  '',
  '.PHONY: test setup',
  '',
  'test:',
  '\t$(MAKE) -C scripts test',
  '',
  '# Stores the key.',
  'setup:',
  '\t@echo ">>> demo: $@"',
  '\t@read -r -s -p "Key: " key; echo; \\',
  '\t\tprintf \'%s\' "$$key" | $(MISE) $(TSX) tools/store.ts',
  '',
].join('\n');

describe('inlineTarget', () => {
  const makefile = parseMakefile(MAKEFILE);

  it('resolves variables, drops the mise wrapper and the banner, and runs the recipe in its shell', () => {
    expect(inlineTarget(makefile, 'setup')).toEqual({
      ok: true,
      usedMise: true,
      text: `bash -c 'read -r -s -p "Key: " key; echo; printf '\\''%s'\\'' "$key" | npx -y tsx@4.23.15 tools/store.ts'`,
    });
  });

  it('refuses a recipe that calls make again', () => {
    expect(inlineTarget(makefile, 'test')).toMatchObject({ ok: false });
  });
});

const PREFLIGHT =
  '## Instructions\n\n### Pre-flight\n\n- `make`: Options: `brew install make`.\n- `mise`: Options: `brew install mise`.\n- `git`: Options: `brew install git`.\n\n### Steps\n\n';

describe('compile a skill that tells to run a make target', () => {
  const kits: Kit[] = [];
  afterAll(() => {
    for (const kit of kits) kit.cleanup();
  });

  const compileWith = (body: string, extra: Record<string, string> = {}): string => {
    const kit = makeKit({
      'skills/main/SKILL.md': skillMd(
        'main',
        { 'deps-bin': 'make, mise, git' },
        `# Main\n\n${PREFLIGHT}${body}`,
      ),
      'skills/main/Makefile': MAKEFILE,
      'skills/main/tools/store.ts': 'export {};\n',
      ...extra,
    });
    kits.push(kit);
    const result = compileBundle(
      kit.deps,
      path.join(kit.root, 'skills/main'),
      path.join(kit.root, 'out'),
    );
    expect(result.plan.blockers).toEqual([]);
    return fs.readFileSync(path.join(kit.root, 'out/main/SKILL.md'), 'utf8');
  };

  it('inlines the target as prose, in code spans and in table rows, and drops make and mise', () => {
    const text = compileWith(
      [
        'Store it with `make -C <skill-dir> setup`.',
        '',
        'Or run make setup yourself.',
        '',
        '| a | b |',
        '|---|---|',
        '| key | `make setup` |',
        '',
        'Needs git; `make` and `mise` only for `make setup`.',
      ].join('\n'),
    );
    const command = `bash -c 'read -r -s -p "Key: " key; echo; printf '\\''%s'\\'' "$key" `;
    const tail = 'npx -y tsx@4.23.15 <skill-dir>/tools_store.ts';
    expect(text).toContain(`Store it with \`${command}| ${tail}'\`.`);
    expect(text).toContain(`Or run \`${command}| ${tail}'\` yourself.`);
    expect(text).toContain(`| key | \`${command}\\| ${tail}'\` |`);
    expect(text).toContain('Needs git.');
    expect(text).not.toContain('`make`');
    expect(text).not.toContain('`mise`');
    expect(text).toMatch(/deps-bin: "git, node, npm"/);
  });

  it('keeps make in the commands and warns when a target cannot be inlined', () => {
    const kit = makeKit({
      'skills/main/SKILL.md': skillMd(
        'main',
        { 'deps-bin': 'make, git' },
        `# Main\n\n${PREFLIGHT}Run \`make test\`.\n`,
      ),
      'skills/main/Makefile': MAKEFILE,
    });
    kits.push(kit);
    const { plan } = compileBundle(
      kit.deps,
      path.join(kit.root, 'skills/main'),
      path.join(kit.root, 'out'),
    );
    expect(plan.warnings.join('\n')).toContain('make test stays as written');
    expect(plan.binaryDeps.map((dep) => dep.command)).toContain('make');
  });
});
