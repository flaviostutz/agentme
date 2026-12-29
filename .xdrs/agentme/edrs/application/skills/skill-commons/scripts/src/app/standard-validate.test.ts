import type { ActionHint } from '../shared/standard-types';

import { actionsFile, finding, findingsFile, hint, hintsFile } from './standard-fixtures_mock';
import {
  attributePaths,
  formatIssue,
  shapeProblem,
  validateStandardFile,
} from './standard-validate';

describe('validateStandardFile', () => {
  it('accepts a file built by the library (acceptance)', () => {
    const result = validateStandardFile(findingsFile(), 'findings.json', 'findings');
    expect(result.ok).toBe(true);
  });

  it('names file, record key and attribute path when an attribute is not explained (acceptance)', () => {
    const file = findingsFile();
    const broken = { ...file, field_meta: {} };
    const result = validateStandardFile(broken, 'findings.json');
    expect(result.ok).toBe(false);
    const messages = result.ok ? [] : result.issues.map((issue) => formatIssue(issue));
    expect(messages).toContain(
      'findings.json: record f1: attribute severity: is not explained by field_meta (add meaning and sensitive)',
    );
  });

  it('rejects a finding description of more than 200 words and accepts exactly 200', () => {
    const run = (words: number): string => {
      const result = validateStandardFile(
        findingsFile([
          { ...finding('f1'), description: Array.from({ length: words }, () => 'word').join(' ') },
        ]),
        'f.json',
      );
      return result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    };
    expect(run(200)).toBe('');
    expect(run(201)).toContain(
      'record f1: attribute description: has 201 words; at most 200 are allowed',
    );
  });

  it('halts on another schema_version and names the version', () => {
    const result = validateStandardFile({ ...findingsFile(), schema_version: 2 }, 'f.json');
    expect(result).toMatchObject({ ok: false, halt: true });
    expect(JSON.stringify(result)).toContain('2');
  });

  it('rejects a wrong kind, a duplicate key and a missing title', () => {
    const duplicate = findingsFile([finding('f1'), finding('f1'), { key: 'f3' } as never]);
    const result = validateStandardFile(duplicate, 'f.json', 'actions');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    expect(text).toContain('kind');
    expect(text).toContain('used by another record');
    expect(text).toContain('title');
  });

  it('requires every action to list the findings it closes, an empty list being allowed', () => {
    const file = actionsFile();
    const text = (records: unknown[]): string => {
      const result = validateStandardFile({ ...file, records }, 'a.json', 'actions');
      return result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    };
    expect(text([{ key: 'a', title: 'A' }])).toContain('findings');
    expect(text([{ key: 'a', title: 'A', findings: [] }])).not.toContain('findings');
  });

  it('flags a value outside a fixed enum', () => {
    const file = findingsFile([finding('f1', { severity: 'urgent' as never })]);
    const result = validateStandardFile(file, 'f.json');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    expect(text).toContain('severity');
  });

  it('reports a required attribute that a record lacks', () => {
    const file = { ...findingsFile(), required: ['key', 'title', 'resource'] };
    const result = validateStandardFile(file, 'f.json');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    expect(text).toContain('attribute resource: is required by this file but missing');
  });

  it('checks every part of the envelope and of field_meta', () => {
    const file = findingsFile();
    const broken = {
      ...file,
      generator: '',
      generated_at: 'yesterday',
      scope: [],
      required: [1],
      warnings: [1],
      records: {},
      field_meta: {
        a: 'x',
        b: { meaning: '', sensitive: false },
        c: { meaning: 'word '.repeat(25), sensitive: false },
        d: { meaning: 'Fine', sensitive: 'no' },
      },
    };
    const result = validateStandardFile(broken, 'f.json');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    for (const part of [
      'generator',
      'generated_at',
      'scope',
      'required',
      'warnings',
      'records',
      'field_meta.a',
      'field_meta.b',
      'field_meta.c',
      'field_meta.d',
    ]) {
      expect(text).toContain(part);
    }
    expect(validateStandardFile({ ...file, kind: 'other' }, 'f.json').ok).toBe(false);
    expect(validateStandardFile({ ...file, field_meta: 1 }, 'f.json').ok).toBe(false);
  });

  it('checks the items of the findings of an action and a non-object record', () => {
    const file = actionsFile();
    const broken = {
      ...file,
      records: ['x', { key: 'a', title: 'A', findings: [{ producer: 'p' }] }],
    };
    const result = validateStandardFile(broken, 'a.json');
    const text = result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
    expect(text).toContain('records[0]: must be an object');
    expect(text).toContain('each item must be { producer, key }');
  });

  it('rejects something that is not an object', () => {
    expect(validateStandardFile([], 'f.json')).toMatchObject({ ok: false, halt: false });
  });
});

describe('action-hints files', () => {
  const problems = (file: unknown): string => {
    const result = validateStandardFile(file, 'action-hints.json', 'action-hints');
    return result.ok ? '' : result.issues.map((issue) => formatIssue(issue)).join('\n');
  };
  const withRecord = (extra: Partial<ActionHint>): unknown => hintsFile([hint('f1', extra)]);

  it('accepts a built file with a provider (acceptance)', () => {
    const file = hintsFile(undefined, {
      skill: 'get-example-contents',
      command: 'fetch-hints --out-dir <run-dir> --keys <key,key>',
    });
    expect(validateStandardFile(file, 'h.json', 'action-hints').ok).toBe(true);
    expect(file.required).toEqual(['key', 'title', 'status']);
  });

  it('requires a reason for a failed hint and none of the text for a skipped one', () => {
    expect(problems(withRecord({ status: 'failed' }))).toContain(
      'attribute reason: is required when status is failed',
    );
    expect(problems(withRecord({ status: 'skipped', reason: 'sensitive' }))).toContain(
      'attribute facts: must be left out when status is skipped',
    );
    expect(problems(withRecord({ status: 'skipped', reason: 'sensitive', facts: undefined }))).toBe(
      '',
    );
  });

  it('enforces the caps and the plain text of the lists', () => {
    const text = problems(
      withRecord({
        facts: Array.from({ length: 11 }, () => 'a'),
        tips: ['x'.repeat(201), 'two\nlines'],
        links: ['ftp://x', ...Array.from({ length: 10 }, () => 'https://x.invalid')],
        files: [' '],
      }),
    );
    for (const part of [
      'attribute facts: has 11 items; at most 10',
      'attribute tips[0]: has 201 characters; at most 200',
      'attribute tips[1]: must be plain text on one line',
      'attribute links: has 11 items; at most 10',
      'attribute links[0]: must be an http or https URL',
      'attribute files[0]: must not be empty',
    ]) {
      expect(text).toContain(part);
    }
  });

  it('checks the key, the status, the provider and the kind', () => {
    expect(problems(withRecord({ key: 'no-producer' }))).toContain('<producer>:<finding key>');
    expect(problems(withRecord({ status: 'done' as never }))).toContain('attribute status');
    expect(problems({ ...hintsFile(), provider: { skill: 'x' } })).toContain('attribute provider');
    const findings = { ...findingsFile(), provider: { skill: 'x', command: 'y' } };
    expect(validateStandardFile(findings, 'f.json').ok).toBe(false);
  });

  it('halts on another schema_version', () => {
    expect(validateStandardFile({ ...hintsFile(), schema_version: 2 }, 'h.json')).toMatchObject({
      ok: false,
      halt: true,
    });
  });
});

describe('attributePaths', () => {
  it('lists nested paths with [] for list items', () => {
    expect(attributePaths({ a: [{ b: 1 }], c: 'x' }, '')).toEqual(['a', 'a[].b', 'c']);
  });
});

describe('shapeProblem', () => {
  it('checks the shapes of the vocabulary', () => {
    expect(shapeProblem('a', 'string')).toBeUndefined();
    expect(shapeProblem(1, 'string')).toBeDefined();
    expect(shapeProblem(1.5, 'integer')).toBeDefined();
    expect(shapeProblem(true, 'boolean')).toBeUndefined();
    expect(shapeProblem('x', { enum: ['x', 'y'] })).toBeUndefined();
    expect(shapeProblem('z', { enum: ['x', 'y'] })).toContain('x');
    expect(shapeProblem('2026-05-01', 'date')).toBeUndefined();
    expect(shapeProblem('May', 'date')).toContain('ISO date');
    expect(shapeProblem(3, 'string-or-number')).toBeUndefined();
    expect(shapeProblem(-1, 'number')).toContain('non-negative');
    expect(shapeProblem(['a'], 'strings')).toBeUndefined();
    expect(shapeProblem([1], 'strings')).toContain('list of strings');
    expect(shapeProblem([{}], 'objects')).toBeUndefined();
    expect(shapeProblem(null, 'object')).toContain('null');
    expect(shapeProblem([], 'object')).toContain('a list');
    expect(shapeProblem({}, 'string')).toContain('an object');
  });
});
