import { formatBinaryDep, mergeBinaryDeps, parseBinaryDep } from './binary-deps';
import { applyEdits, revertEdits } from './edits';
import { parseFrontmatter, setMetadataKeys, splitList } from './frontmatter';
import { exclusionReason, flatName, isSecretLike, policyFlatName } from './naming';
import { scanMarkdown } from './md-refs';
import { findPreflight, preflightProblems } from './preflight';

describe('preflight', () => {
  const source = [
    '## Instructions',
    '',
    '### Pre-flight',
    '',
    '1. Commands:',
    '   - `npm`: ships with `node`.',
    '   - `pandoc`: Options: `brew install pandoc`',
    '     or the installer.',
    '3. When an item is missing, halt.',
    '',
    '### Steps',
  ].join('\n');

  it('ends an install direction at the next numbered step and keeps indented continuations', () => {
    const directions = findPreflight(source)?.directions;
    expect(directions?.get('npm')).toBe('ships with `node`.');
    expect(directions?.get('pandoc')).toBe('Options: `brew install pandoc` or the installer.');
  });

  it('reports a missing item and an item that swallowed another step', () => {
    const compiled = '## Pre-flight\n\n1. Check:\n   - `npm`: ships. 3. When it fails, halt.\n';
    expect(preflightProblems(compiled, ['npm', 'gh'])).toEqual([
      'Pre-flight has no item for gh',
      'the Pre-flight item of npm contains another numbered step',
    ]);
    expect(preflightProblems('# S\n', ['npm'])).toEqual([
      'the primary SKILL.md has no Pre-flight step',
    ]);
  });
});

const SKILL = `---
name: demo
description: Demo
metadata:
  version: "1.2.3"
  deps-skills: "../a/SKILL.md, ../b/SKILL.md"
---

# Demo
`;

describe('frontmatter', () => {
  it('reads the name, the metadata map and the end offset', () => {
    const parsed = parseFrontmatter(SKILL);
    expect(parsed?.name).toBe('demo');
    expect(parsed?.metadata).toEqual({
      version: '1.2.3',
      'deps-skills': '../a/SKILL.md, ../b/SKILL.md',
    });
    expect(SKILL.slice(parsed?.end).startsWith('\n# Demo')).toBe(true);
  });

  it('returns undefined without frontmatter', () => {
    expect(parseFrontmatter('# no frontmatter')).toBeUndefined();
    expect(parseFrontmatter('---\nname: x\nno closing')).toBeUndefined();
  });

  it('splits comma separated lists', () => {
    expect(splitList(' a, b ,,c')).toEqual(['a', 'b', 'c']);
    expect(splitList(undefined)).toEqual([]);
  });

  it('inserts and replaces metadata keys keeping every other byte', () => {
    const updated = setMetadataKeys(SKILL, { 'deps-scripts': '../x/index.ts', version: '1.2.4' });
    expect(updated).toContain('  version: "1.2.4"\n');
    expect(updated).toContain('  deps-scripts: "../x/index.ts"\n---');
    expect(updated.endsWith('\n# Demo\n')).toBe(true);
    expect(parseFrontmatter(updated)?.metadata['deps-scripts']).toBe('../x/index.ts');
  });

  it('leaves text without a metadata block unchanged', () => {
    const plain = '---\nname: x\n---\nbody';
    expect(setMetadataKeys(plain, { a: 'b' })).toBe(plain);
    expect(setMetadataKeys('no frontmatter', { a: 'b' })).toBe('no frontmatter');
  });
});

describe('deps-bin', () => {
  it('parses command and minimum version, and formats them back', () => {
    expect(parseBinaryDep('gh')).toEqual({ command: 'gh' });
    expect(parseBinaryDep('az>=2.50')).toEqual({ command: 'az', minVersion: '2.50' });
    expect(formatBinaryDep(parseBinaryDep('az>=2.50'))).toBe('az>=2.50');
  });

  it('rejects invalid entries, including the retired package suffix', () => {
    expect(() => parseBinaryDep('gh >= 2')).toThrow(/invalid deps-bin entry/);
    expect(() => parseBinaryDep('az>=2=azure-cli')).toThrow(/invalid deps-bin entry/);
  });

  it('merges keeping the highest minimum version', () => {
    const merged = mergeBinaryDeps([
      [parseBinaryDep('gh>=2.4'), parseBinaryDep('jq')],
      [parseBinaryDep('gh>=2.10'), parseBinaryDep('jq>=1.6')],
      [parseBinaryDep('gh>=2.9'), parseBinaryDep('node>=18')],
      [parseBinaryDep('node>=25')],
    ]);
    expect(merged).toEqual([
      { command: 'gh', minVersion: '2.10' },
      { command: 'jq', minVersion: '1.6' },
      { command: 'node', minVersion: '25' },
    ]);
  });
});

describe('edits', () => {
  it('applies edits and reverts them exactly', () => {
    const text = 'see a/b.ts and c/d.ts end';
    const { text: out, applied } = applyEdits(text, [
      { start: 15, end: 21, after: 'c_d.ts', kind: 'path-mention', comment: 'c' },
      { start: 4, end: 10, after: 'a_b.ts', kind: 'path-mention', comment: 'a' },
    ]);
    expect(out).toBe('see a_b.ts and c_d.ts end');
    expect(applied.map((edit) => out.slice(edit.targetStart, edit.targetEnd))).toEqual([
      'a_b.ts',
      'c_d.ts',
    ]);
    expect(revertEdits(out, applied)).toBe(text);
  });

  it('rejects overlapping edits', () => {
    expect(() =>
      applyEdits('abcdef', [
        { start: 0, end: 4, after: 'x', kind: 'link', comment: '' },
        { start: 2, end: 5, after: 'y', kind: 'link', comment: '' },
      ]),
    ).toThrow(/overlapping/);
  });
});

describe('naming', () => {
  it('flattens paths with the owner as prefix except for the primary skill', () => {
    expect(flatName('main', 'scripts/src/a.ts', true, false)).toBe('scripts_src_a.ts');
    expect(flatName('dep', 'scripts/src/a.ts', false, false)).toBe('dep_scripts_src_a.ts');
    expect(flatName('my-dep', 'src/my-mod/a.py', false, true)).toBe('my_dep_src_my_mod_a.py');
  });

  it('names policies from the repository path without the leading dot', () => {
    expect(policyFlatName('.xdrs/pkg/edrs/001-x.md')).toBe('xdrs_pkg_edrs_001-x.md');
  });

  it.each([
    ['scripts/src/a.test.ts', 'test file'],
    ['tests/a.py', 'test file'],
    ['scripts/src/world_mock.ts', 'test mock'],
    ['SKILL.test.md', 'skill test scenarios'],
    ['Makefile', 'build file'],
    ['scripts/README.md', 'developer documentation'],
    ['scripts/tsconfig.json', 'lint or compiler configuration'],
    ['scripts/pnpm-lock.yaml', 'lock file replaced by the merged manifest'],
  ])('excludes %s', (file, reason) => {
    expect(exclusionReason(file)).toBe(reason);
  });

  it('keeps shipped files and recognizes secrets', () => {
    expect(exclusionReason('scripts/src/a.ts')).toBeUndefined();
    expect(exclusionReason('references/guide.md')).toBeUndefined();
    expect(isSecretLike('scripts/.env')).toBe(true);
    expect(isSecretLike('keys/id_rsa')).toBe(true);
    expect(isSecretLike('scripts/src/a.ts')).toBe(false);
  });
});

describe('md-refs', () => {
  const text = [
    '# T',
    '',
    'See [a](../a/SKILL.md) and `scripts/src/x.ts`, also ./references/y.md.',
    '',
    '```bash',
    'cat [no](link.md) scripts/src/inside.ts',
    '```',
    '',
    '## References',
    '',
    '- [ext](../ext.md)',
    '',
    '## Other',
    '',
    '![img](assets/pic.png)',
    '',
  ].join('\n');

  it('finds links outside fenced blocks and flags the references section', () => {
    const { links } = scanMarkdown(text);
    expect(links.map((link) => [link.href, link.inReferences, link.image])).toEqual([
      ['../a/SKILL.md', false, false],
      ['../ext.md', true, false],
      ['assets/pic.png', false, true],
    ]);
    expect(text.slice(links[0].hrefStart, links[0].hrefEnd)).toBe('../a/SKILL.md');
  });

  it('finds path mentions with their prefix and ignores URLs and link text', () => {
    const { mentions } = scanMarkdown(`${text}\nVisit https://example.com/a/b.html now.\n`);
    expect(mentions.map((mention) => [mention.prefix, mention.path])).toEqual([
      ['', 'scripts/src/x.ts'],
      ['./', 'references/y.md'],
      ['', 'scripts/src/inside.ts'],
    ]);
  });

  it('finds paths whose file name is a placeholder', () => {
    const { templates } = scanMarkdown(
      'Run `<skill-dir>/scripts/src/adapters/cli/<action>.ts <flags>` or see ./a/<name>.md.\n',
    );
    expect(templates.map((template) => [template.prefix, template.dir, template.ext])).toEqual([
      ['<skill-dir>/', 'scripts/src/adapters/cli/', '.ts'],
      ['./', 'a/', '.md'],
    ]);
  });
});
