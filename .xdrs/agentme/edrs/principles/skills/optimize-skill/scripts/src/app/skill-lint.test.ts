import { countWords, lintSkill, parseFrontmatter, type SkillFiles } from './skill-lint';

const skillMd = (over: { fm?: string; body?: string } = {}): string => `---
name: demo
description: >
  Does a demo thing when asked about demos.
metadata:
  author: me
  version: "1.0.0"
  updated: 2026-12-18
${over.fm ?? ''}---

${
  over.body ??
  `## Overview

### Inputs

#### Required
- A thing

#### Optional
- None

### Outputs

#### Contents
- Report (<300 words)

#### Changes
- None

### Halt Conditions
- Missing input

## Instructions

Do it.

## Examples

Example.

## Edge Cases

Edge.

## Anti-Patterns

- **Mistake:** a
  **Instead:** b
- **Mistake:** c
  **Instead:** d
- **Mistake:** e
  **Instead:** f
`
}`;

const testMd = (version = '1.0.0'): string => `---
skill: demo
skill-version: "${version}"
---

## Test Scenarios

### Scenario 1: A

**Assertions**
- [ ] One thing
- [ ] Two things

### Scenario 2: B

**Assertions**
- [ ] One thing
- [ ] Two things
`;

const pkg = (over: Partial<SkillFiles> = {}): SkillFiles => ({
  dirName: 'demo',
  skillMd: skillMd(),
  testMd: testMd(),
  files: ['SKILL.md', 'SKILL.test.md'],
  references: [],
  ...over,
});

const rules = (s: SkillFiles): string[] => lintSkill(s).map((f) => f.rule);

describe('lintSkill', () => {
  it('passes a compliant skill with no findings (happy flow)', () => {
    expect(lintSkill(pkg())).toEqual([]);
  });

  it('reports frontmatter problems (policy compliance)', () => {
    const bad = skillMd()
      .replace('name: demo', 'name: Other')
      .replace('"1.0.0"', '"1.0"')
      .replace('2026-12-18', 'today')
      .replace('author: me', 'author:');
    expect(rules(pkg({ skillMd: bad }))).toEqual(
      expect.arrayContaining(['name', 'metadata.version', 'metadata.updated', 'metadata.author']),
    );
  });

  it('flags long and empty descriptions (edge case)', () => {
    const long = skillMd().replace('Does a demo thing when asked about demos.', 'x'.repeat(300));
    expect(lintSkill(pkg({ skillMd: long })).find((f) => f.rule === 'description')?.severity).toBe(
      'warn',
    );
    const huge = skillMd().replace('Does a demo thing when asked about demos.', 'x'.repeat(1100));
    expect(lintSkill(pkg({ skillMd: huge })).find((f) => f.rule === 'description')?.severity).toBe(
      'error',
    );
    expect(rules(pkg({ skillMd: '# no frontmatter' }))).toContain('description');
  });

  it('reports structure problems: order, sections, anti-patterns, bullets (policy compliance)', () => {
    const body = `## Overview

### Outputs

#### Changes
- None

#### Contents
- ${'word '.repeat(25)}

### Inputs

#### Optional
- a

#### Required
- b

## Instructions
`;
    const r = rules(pkg({ skillMd: skillMd({ body }) }));
    expect(r).toEqual(
      expect.arrayContaining([
        'overview-order',
        'inputs-order',
        'outputs-order',
        'sections',
        'anti-patterns',
        'bullet-length',
      ]),
    );
  });

  it('reports size, emoji, links, caps and extracted-template findings (edge case)', () => {
    const body = `${'word '.repeat(7001)}\n[x](/abs/path) \u{1F600}\n`;
    const r = lintSkill(
      pkg({
        skillMd: skillMd({ body }),
        references: [{ name: 'references/big.md', text: 'w '.repeat(4001) }],
        files: ['SKILL.md', 'references/big.md'],
      }),
    ).map((f) => f.rule);
    expect(r).toEqual(
      expect.arrayContaining(['skill-words', 'reference-words', 'emoji', 'links', 'word-caps']),
    );
  });

  it('warns when a small skill moves blocks out of SKILL.md (policy compliance)', () => {
    expect(rules(pkg({ files: ['SKILL.md', 'references/a.md'] }))).toContain('extract-templates');
  });

  it('reports test-file problems (policy compliance)', () => {
    expect(rules(pkg({ testMd: undefined }))).toContain('test-file');
    const one = testMd().split('### Scenario 2')[0];
    expect(rules(pkg({ testMd: one }))).toContain('test-scenarios');
    const four = `${testMd()}\n### Scenario 3: C\n- [ ] a\n- [ ] b\n\n### Scenario 4: D\n- [ ] a\n`;
    const r = lintSkill(pkg({ testMd: four }));
    expect(r.find((f) => f.rule === 'test-scenarios')?.severity).toBe('warn');
    expect(r.map((f) => f.rule)).toContain('test-assertions');
    expect(rules(pkg({ testMd: testMd('9.9.9') }))).toContain('test-version');
  });

  it('requires both Makefiles when scripts exist (edge case)', () => {
    expect(rules(pkg({ files: ['SKILL.md', 'scripts/a.ts'] }))).toContain('makefile');
    expect(rules(pkg({ files: ['SKILL.md', 'Makefile', 'scripts/Makefile'] }))).not.toContain(
      'makefile',
    );
  });
});

describe('helpers', () => {
  it('counts words and parses folded frontmatter (smoke)', () => {
    expect(countWords(' a  b\nc ')).toBe(3);
    expect(parseFrontmatter(skillMd()).fields.description).toBe(
      'Does a demo thing when asked about demos.',
    );
  });
});
